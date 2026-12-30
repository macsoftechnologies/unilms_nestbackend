import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { eligibilityFromAttendance, getStudentAttendance } from '../../common/helpers/attendance-calc.helper';
import { getStudentCurrentSubjects } from '../../common/helpers/student-subjects.helper';
import { formatDateDDMMYYYY, sendTabularExport } from '../../common/helpers/export.helper';

function parseDateOnly(dateStr: string): Date {
  const s = String(dateStr || '').trim().slice(0, 10);
  const dt = new Date(`${s}T00:00:00.000Z`);
  if (Number.isNaN(dt.getTime())) throw new BadRequestException(`Invalid exam date "${dateStr}". Expected YYYY-MM-DD.`);
  return dt;
}

function matchesSession(startTime: string, session: string): boolean {
  const sess = String(session || '').trim().toUpperCase();
  const st = String(startTime || '').trim();
  if (st.toUpperCase() === sess) return true;
  const hour = parseInt(st.split(':')[0] || '9', 10);
  if (sess === 'FN') return hour < 13;
  if (sess === 'AN') return hour >= 13;
  return true;
}

@Injectable()
export class SeatingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  // ================= ROOMS =================
  async listRooms(tenantId: string) {
    return this.prisma.examRoom.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
    });
  }

  async createRoom(tenantId: string, dto: any) {
    if (!dto?.name || !dto?.rows || !dto?.benchesPerRow) {
      throw new BadRequestException('Room name, rows, and benchesPerRow are required.');
    }
    return this.prisma.examRoom.create({
      data: {
        tenantId,
        name: String(dto.name).trim(),
        rows: Math.max(1, Number(dto.rows)),
        benchesPerRow: Math.max(1, Number(dto.benchesPerRow)),
        seatsPerBench: Math.max(1, Number(dto.seatsPerBench ?? 2)),
        blockedSeats: Array.isArray(dto.blockedSeats) ? dto.blockedSeats.map(String) : [],
        isActive: dto.isActive !== false,
      },
    });
  }

  async updateRoom(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examRoom.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam room not found.');
    return this.prisma.examRoom.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: String(dto.name).trim() } : {}),
        ...(dto.rows !== undefined ? { rows: Math.max(1, Number(dto.rows)) } : {}),
        ...(dto.benchesPerRow !== undefined ? { benchesPerRow: Math.max(1, Number(dto.benchesPerRow)) } : {}),
        ...(dto.seatsPerBench !== undefined ? { seatsPerBench: Math.max(1, Number(dto.seatsPerBench)) } : {}),
        ...(Array.isArray(dto.blockedSeats) ? { blockedSeats: dto.blockedSeats.map(String) } : {}),
        ...(dto.isActive !== undefined ? { isActive: Boolean(dto.isActive) } : {}),
      },
    });
  }

  async deleteRoom(tenantId: string, id: string) {
    const existing = await this.prisma.examRoom.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam room not found.');
    await this.prisma.examRoom.delete({ where: { id } });
    return { deleted: true };
  }

  async importFromLectureHalls(tenantId: string) {
    const rec = await this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:org_lecture_halls` } });
    const halls = Array.isArray(rec?.value) ? (rec!.value as any[]) : [];
    if (halls.length === 0) return { imported: 0, message: 'No lecture halls found in settings.' };

    const existing = await this.prisma.examRoom.findMany({ where: { tenantId }, select: { name: true } });
    const existingNames = new Set(existing.map((e) => e.name.toLowerCase()));

    let imported = 0;
    for (const h of halls) {
      const name = String(h?.name || h?.roomName || h?.code || '').trim();
      if (!name || existingNames.has(name.toLowerCase())) continue;
      const cap = Math.max(20, Number(h?.capacity || 60));
      const benches = Math.ceil(cap / 2);
      const rows = Math.max(1, Math.min(10, Math.ceil(benches / 6)));
      const benchesPerRow = Math.max(1, Math.ceil(benches / rows));
      await this.prisma.examRoom.create({
        data: { tenantId, name, rows, benchesPerRow, seatsPerBench: 2, isActive: true },
      });
      existingNames.add(name.toLowerCase());
      imported++;
    }
    return { imported };
  }

  // ================= GENERATE SEATING =================
  async generateSeating(
    tenantId: string,
    dto: { date: string; session: string; roomIds: string[]; strategy?: 'ALTERNATE_SUBJECT' | 'ROLL_ORDER' },
  ) {
    const examDate = parseDateOnly(dto.date);
    const session = String(dto.session || 'FN').trim().toUpperCase();
    const strategy = dto.strategy === 'ROLL_ORDER' ? 'ROLL_ORDER' : 'ALTERNATE_SUBJECT';
    const roomIds = Array.isArray(dto.roomIds) ? dto.roomIds : [];
    if (roomIds.length === 0) throw new BadRequestException('Select at least one exam room.');

    const publishedCount = await this.prisma.examSeat.count({
      where: { tenantId, examDate, session, isPublished: true },
    });
    if (publishedCount > 0) {
      throw new BadRequestException('Seating plan for this date and session is already published. Unpublish it first before regenerating.');
    }

    const [rooms, allSchedules] = await Promise.all([
      this.prisma.examRoom.findMany({
        where: { tenantId, id: { in: roomIds }, isActive: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.examSchedule.findMany({
        where: { tenantId, date: examDate },
        include: { exam: true, subject: true },
        orderBy: { startTime: 'asc' },
      }),
    ]);

    const schedules = allSchedules.filter((s) => matchesSession(s.startTime, session));
    if (schedules.length === 0) {
      throw new BadRequestException(`No exam schedules found on ${formatDateDDMMYYYY(examDate)} (${session}).`);
    }

    const schedProgramIds = Array.from(new Set(schedules.map((s) => s.subject?.programId).filter(Boolean) as string[]));
    const schedSemesters = Array.from(new Set(schedules.map((s) => s.exam?.semester).filter((v) => v !== null && v !== undefined) as number[]));
    const schedSubjectIds = Array.from(new Set(schedules.map((s) => s.subjectId)));
    const schedExamIds = Array.from(new Set(schedules.map((s) => s.examId).filter(Boolean)));

    const approvedRegs = schedExamIds.length > 0
      ? await this.prisma.studentExamRegistration.findMany({
          where: { tenantId, examId: { in: schedExamIds }, status: 'Approved' },
          select: { studentId: true, examId: true },
        })
      : [];
    const approvedByExam = new Map<string, Set<string>>();
    for (const r of approvedRegs) {
      if (!r.examId) continue;
      if (!approvedByExam.has(r.examId)) approvedByExam.set(r.examId, new Set());
      approvedByExam.get(r.examId)!.add(r.studentId);
    }

    const backlogs = await this.prisma.examBacklog.findMany({
      where: { tenantId, status: { not: 'Cleared' }, subjectId: { in: schedSubjectIds } },
      select: { studentId: true, subjectId: true, examId: true },
    });
    const backlogStudentIds = Array.from(new Set(backlogs.map((b) => b.studentId)));

    const studentWhere: any = {
      tenantId,
      status: { equals: 'active', mode: 'insensitive' },
    };
    if (schedProgramIds.length > 0 || schedSemesters.length > 0 || backlogStudentIds.length > 0) {
      studentWhere.OR = [
        {
          ...(schedProgramIds.length > 0 ? { programId: { in: schedProgramIds } } : {}),
          ...(schedSemesters.length > 0 ? { currentSemester: { in: schedSemesters } } : {}),
        },
        ...(backlogStudentIds.length > 0 ? [{ id: { in: backlogStudentIds } }] : []),
      ];
    }

    const students = await this.prisma.studentProfile.findMany({
      where: studentWhere,
      orderBy: { rollNumber: 'asc' },
      select: { id: true, rollNumber: true, firstName: true, lastName: true, programId: true, currentSemester: true },
    });

    const invoices = await this.prisma.studentInvoice.findMany({
      where: { tenantId, studentId: { in: students.map((s) => s.id) } },
      select: { studentId: true, balanceAmount: true },
    });

    const balanceByStudent = new Map<string, number>();
    for (const inv of invoices) {
      balanceByStudent.set(inv.studentId, (balanceByStudent.get(inv.studentId) || 0) + Number(inv.balanceAmount || 0));
    }

    const backlogsByStudent = new Map<string, { subjectId: string; examId: string | null }[]>();
    for (const b of backlogs) {
      const arr = backlogsByStudent.get(b.studentId) || [];
      arr.push({ subjectId: b.subjectId, examId: b.examId });
      backlogsByStudent.set(b.studentId, arr);
    }

    const studentSubjectsCache = new Map<string, Set<string>>();
    for (const st of students) {
      const res = await getStudentCurrentSubjects(this.prisma as any, tenantId, st.id);
      studentSubjectsCache.set(st.id, new Set(res.subjects.map((sb) => sb.id)));
    }

    type Candidate = {
      studentId: string;
      rollNumber: string;
      name: string;
      examScheduleId: string;
      subjectId: string;
      subjectCode: string;
    };
    const candidates: Candidate[] = [];
    const withheldStudents: { id: string; rollNumber: string; name: string; reason: string }[] = [];
    const skippedSchedules: string[] = [];
    const seenStudents = new Set<string>();
    const withheldSeen = new Set<string>();

    for (const sched of schedules) {
      let matchedAnyForSchedule = false;

      for (const st of students) {
        const ownSubjectIds = studentSubjectsCache.get(st.id) || new Set<string>();
        const stBacklogs = backlogsByStudent.get(st.id) || [];
        const hasBacklog = stBacklogs.some((b) => b.subjectId === sched.subjectId && (!b.examId || b.examId === sched.examId));
        const takesSubject = ownSubjectIds.has(sched.subjectId) || hasBacklog;
        if (!takesSubject) continue;

        matchedAnyForSchedule = true;
        if (seenStudents.has(st.id)) continue;
        seenStudents.add(st.id);

        const approvedForExam = approvedByExam.get(sched.examId);
        const isExplicitlyApproved = Boolean(approvedForExam && approvedForExam.has(st.id));
        if (approvedForExam && approvedForExam.size > 0 && !isExplicitlyApproved) {
          continue;
        }

        const att = await getStudentAttendance(this.prisma, tenantId, st.id);
        const elig = eligibilityFromAttendance(att);
        const balanceDue = balanceByStudent.get(st.id) || 0;
        const isAttOk = elig.status === 'ELIGIBLE' || elig.status === 'NO_DATA';
        const isFeeOk = balanceDue <= 0 || isExplicitlyApproved;

        if (!isAttOk || !isFeeOk) {
          if (!withheldSeen.has(st.id)) {
            withheldSeen.add(st.id);
            const reasons: string[] = [];
            if (!isFeeOk) reasons.push(`Outstanding Fee Dues: ₹${balanceDue.toLocaleString()}`);
            if (!isAttOk) reasons.push(elig.reason);
            withheldStudents.push({
              id: st.id,
              rollNumber: st.rollNumber,
              name: `${st.firstName} ${st.lastName || ''}`.trim(),
              reason: reasons.join(' | '),
            });
          }
          continue;
        }

        candidates.push({
          studentId: st.id,
          rollNumber: st.rollNumber,
          name: `${st.firstName} ${st.lastName || ''}`.trim(),
          examScheduleId: sched.id,
          subjectId: sched.subjectId,
          subjectCode: sched.subject?.code || sched.subject?.name || sched.subjectId,
        });
      }

      if (!matchedAnyForSchedule) {
        skippedSchedules.push(`${sched.subject?.code || ''} ${sched.subject?.name || sched.id}`.trim());
      }
    }

    if (candidates.length === 0) {
      throw new BadRequestException('No eligible candidates found for this exam slot.');
    }

    type SeatSlot = {
      roomId: string;
      roomName: string;
      row: number;
      bench: number;
      seat: number;
      seatLabel: string;
    };
    const freeSlots: SeatSlot[] = [];
    for (const rm of rooms) {
      const blocked = new Set((rm.blockedSeats || []).map((b) => String(b).toUpperCase().replace(/-/g, '')));
      for (let r = 1; r <= rm.rows; r++) {
        for (let b = 1; b <= rm.benchesPerRow; b++) {
          for (let s = 1; s <= rm.seatsPerBench; s++) {
            const norm = `R${r}B${b}S${s}`;
            if (blocked.has(norm)) continue;
            freeSlots.push({
              roomId: rm.id,
              roomName: rm.name,
              row: r,
              bench: b,
              seat: s,
              seatLabel: `R${r}-B${b}-S${s}`,
            });
          }
        }
      }
    }

    if (candidates.length > freeSlots.length) {
      const short = candidates.length - freeSlots.length;
      throw new BadRequestException(`Not enough seats: ${short} seat(s) short (${candidates.length} candidates, ${freeSlots.length} free seats).`);
    }

    const assignments: { slot: SeatSlot; cand: Candidate }[] = [];
    const sameSubjectBenchWarnings: string[] = [];

    if (strategy === 'ROLL_ORDER') {
      const sorted = [...candidates].sort((a, b) => a.rollNumber.localeCompare(b.rollNumber));
      for (let i = 0; i < sorted.length; i++) {
        assignments.push({ slot: freeSlots[i], cand: sorted[i] });
      }
    } else {
      // Group by subjectId, each sorted by rollNumber
      const queues = new Map<string, Candidate[]>();
      for (const c of candidates) {
        const arr = queues.get(c.subjectId) || [];
        arr.push(c);
        queues.set(c.subjectId, arr);
      }
      for (const arr of queues.values()) {
        arr.sort((a, b) => a.rollNumber.localeCompare(b.rollNumber));
      }

      const benchSubjects = new Map<string, Set<string>>();
      const frontSubject = new Map<string, string>();
      const activeSlots = freeSlots.slice(0, candidates.length);

      for (const slot of activeSlots) {
        const benchKey = `${slot.roomId}:${slot.row}:${slot.bench}`;
        const usedOnBench = benchSubjects.get(benchKey) || new Set<string>();
        const inFront = frontSubject.get(`${slot.roomId}:${slot.row - 1}:${slot.bench}:${slot.seat}`);

        // Pick subject with largest remaining queue that avoids bench & front collisions
        const available = Array.from(queues.entries())
          .filter(([, q]) => q.length > 0)
          .sort((a, b) => b[1].length - a[1].length);

        let chosen = available.find(([subId]) => !usedOnBench.has(subId) && subId !== inFront)
          || available.find(([subId]) => !usedOnBench.has(subId))
          || available[0];

        const [subId, queue] = chosen;
        const cand = queue.shift()!;
        if (usedOnBench.has(subId)) {
          sameSubjectBenchWarnings.push(`${slot.roomName} R${slot.row}-B${slot.bench} (${cand.subjectCode})`);
        }
        usedOnBench.add(subId);
        benchSubjects.set(benchKey, usedOnBench);
        frontSubject.set(`${slot.roomId}:${slot.row}:${slot.bench}:${slot.seat}`, subId);
        assignments.push({ slot, cand });
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.examSeat.deleteMany({
        where: { tenantId, examDate, session, isPublished: false },
      });
      await tx.examSeat.createMany({
        data: assignments.map((a) => ({
          tenantId,
          examDate,
          session,
          examScheduleId: a.cand.examScheduleId,
          studentId: a.cand.studentId,
          roomId: a.slot.roomId,
          seatLabel: a.slot.seatLabel,
          isPublished: false,
        })),
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations',
      subModule: 'Seating Plan',
      action: 'CREATE',
      recordLabel: `Generated seating for ${formatDateDDMMYYYY(examDate)} (${session}): ${assignments.length} seated`,
    });

    return {
      date: formatDateDDMMYYYY(examDate),
      session,
      seatedCount: assignments.length,
      withheldCount: withheldStudents.length,
      withheldStudents,
      skippedSchedules,
      sameSubjectBenchWarnings,
    };
  }

  async setPublished(tenantId: string, dto: { date: string; session: string }, publish: boolean) {
    const examDate = parseDateOnly(dto.date);
    const session = String(dto.session || 'FN').trim().toUpperCase();
    const count = await this.prisma.examSeat.count({ where: { tenantId, examDate, session } });
    if (count === 0) throw new NotFoundException('No seating plan found for this date and session.');

    await this.prisma.examSeat.updateMany({
      where: { tenantId, examDate, session },
      data: { isPublished: publish },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations',
      subModule: 'Seating Plan',
      action: publish ? 'APPROVE' : 'UPDATE',
      recordLabel: `${publish ? 'Published' : 'Unpublished'} seating plan for ${formatDateDDMMYYYY(examDate)} (${session})`,
    });

    return { date: formatDateDDMMYYYY(examDate), session, isPublished: publish, count };
  }

  async getPlan(tenantId: string, query: { date: string; session: string }) {
    const examDate = parseDateOnly(query.date);
    const session = String(query.session || 'FN').trim().toUpperCase();
    const seats = await this.prisma.examSeat.findMany({
      where: { tenantId, examDate, session },
      include: {
        room: true,
        student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
        examSchedule: { include: { subject: { select: { code: true, name: true } } } },
      },
      orderBy: [{ room: { name: 'asc' } }, { seatLabel: 'asc' }],
    });
    const duties = await this.prisma.examInvigilationDuty.findMany({
      where: { tenantId, examDate, sessionSlot: session },
    });
    return {
      date: formatDateDDMMYYYY(examDate),
      session,
      isPublished: seats.some((s) => s.isPublished),
      totalSeated: seats.length,
      seats: seats.map((s) => ({
        id: s.id,
        roomId: s.roomId,
        roomName: s.room.name,
        seatLabel: s.seatLabel,
        rollNumber: s.student.rollNumber,
        studentName: `${s.student.firstName} ${s.student.lastName || ''}`.trim(),
        subjectCode: s.examSchedule.subject?.code || '',
        subjectName: s.examSchedule.subject?.name || '',
        isPublished: s.isPublished,
      })),
      invigilators: duties,
    };
  }

  async exportPlan(tenantId: string, query: { date: string; session: string; type?: string; format?: string }, res: any) {
    const plan = await this.getPlan(tenantId, query);
    const type = String(query.type || 'room-sheet').toLowerCase();
    const fmt = query.format === 'csv' ? 'csv' : 'xlsx';

    if (type === 'door-list') {
      const byRoom = new Map<string, { rolls: string[]; count: number }>();
      for (const s of plan.seats) {
        const entry = byRoom.get(s.roomName) || { rolls: [], count: 0 };
        entry.rolls.push(s.rollNumber);
        entry.count++;
        byRoom.set(s.roomName, entry);
      }
      const rows = Array.from(byRoom.entries()).map(([room, info]) => {
        const sorted = [...info.rolls].sort();
        return {
          date: plan.date,
          session: plan.session,
          room,
          fromRoll: sorted[0] || '-',
          toRoll: sorted[sorted.length - 1] || '-',
          count: info.count,
        };
      });
      return sendTabularExport(res, {
        format: fmt,
        filename: `door-list-${query.date}-${plan.session}`,
        sheetName: 'Door List',
        columns: [
          { header: 'Exam Date', value: (r) => r.date },
          { header: 'Session', value: (r) => r.session },
          { header: 'Room', value: (r) => r.room },
          { header: 'From Roll No', value: (r) => r.fromRoll },
          { header: 'To Roll No', value: (r) => r.toRoll },
          { header: 'Total Candidates', value: (r) => r.count },
        ],
        rows,
      });
    }

    if (type === 'invigilator-summary') {
      const countByRoom = new Map<string, number>();
      for (const s of plan.seats) countByRoom.set(s.roomName, (countByRoom.get(s.roomName) || 0) + 1);
      const rows = Array.from(countByRoom.entries()).map(([room, count]) => {
        const inv = plan.invigilators.filter((d) => d.hallRoom.toLowerCase() === room.toLowerCase()).map((d) => d.facultyName).join(', ');
        return { date: plan.date, session: plan.session, room, count, invigilators: inv || 'Not Assigned' };
      });
      return sendTabularExport(res, {
        format: fmt,
        filename: `invigilator-summary-${query.date}-${plan.session}`,
        sheetName: 'Invigilators',
        columns: [
          { header: 'Exam Date', value: (r) => r.date },
          { header: 'Session', value: (r) => r.session },
          { header: 'Room', value: (r) => r.room },
          { header: 'Candidates', value: (r) => r.count },
          { header: 'Assigned Invigilators', value: (r) => r.invigilators },
        ],
        rows,
      });
    }

    // room-sheet or attendance-sheet
    return sendTabularExport(res, {
      format: fmt,
      filename: `${type}-${query.date}-${plan.session}`,
      sheetName: type === 'attendance-sheet' ? 'Attendance Sheet' : 'Room Sheet',
      columns: [
        { header: 'Exam Date', value: () => plan.date },
        { header: 'Session', value: () => plan.session },
        { header: 'Room', value: (r) => r.roomName },
        { header: 'Seat', value: (r) => r.seatLabel },
        { header: 'Roll Number', value: (r) => r.rollNumber },
        { header: 'Student Name', value: (r) => r.studentName },
        { header: 'Subject', value: (r) => `${r.subjectCode} ${r.subjectName}`.trim() },
        ...(type === 'attendance-sheet' ? [{ header: 'Signature', value: () => '' }] : []),
      ],
      rows: plan.seats,
    });
  }
}
