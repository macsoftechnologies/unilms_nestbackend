import { Injectable, NotFoundException, BadRequestException, ForbiddenException, InternalServerErrorException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getStudentAttendance, getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { getTenantExemptionsMap, parseExemptionIds } from '../../common/helpers/student-subjects.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';

@Injectable()
export class ExaminationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  private async ensureAcademicYearBelongsToTenant(tenantId: string, academicYear: string) {
    const year = await this.prisma.academicYear.findFirst({
      where: { tenantId, name: academicYear },
      select: { id: true },
    });
    if (!year) {
      throw new BadRequestException('Select an academic year configured for this institution.');
    }
  }

  // --- EXAM CYCLES ---
  async findAllExams(tenantId: string) {
    return this.prisma.exam.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { schedules: true } },
      },
    });
  }

  async createExam(tenantId: string, dto: {
    title?: string;
    name?: string;
    examType?: string;
    type?: string;
    academicYear?: string;
    semester?: number;
    startDate?: string;
    endDate?: string;
    description?: string;
  }) {
    const title = dto.title || dto.name;
    if (!title) {
      throw new BadRequestException('Exam title is required.');
    }
    if (dto.academicYear !== undefined && typeof dto.academicYear !== 'string') {
      throw new BadRequestException('Academic year must be a configured year name.');
    }
    let academicYear = dto.academicYear?.trim();
    if (!academicYear) {
      const activeYear = await getActiveAcademicYear(this.prisma, tenantId);
      if (!activeYear) {
        throw new BadRequestException('Set an active academic year first.');
      }
      academicYear = activeYear.name;
    }
    await this.ensureAcademicYearBelongsToTenant(tenantId, academicYear);

    const parseSemester = (semVal: any, termVal?: any): number => {
      if (semVal !== undefined && semVal !== null && String(semVal).trim() !== '') {
        const parsed = parseInt(String(semVal).replace(/\D/g, ''), 10);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
      if (typeof termVal === 'string' && termVal.trim()) {
        const parsed = parseInt(termVal.replace(/\D/g, ''), 10);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
      return 1;
    };

    const created = await this.prisma.exam.create({
      data: {
        tenantId,
        title,
        examType: dto.examType || dto.type || 'REGULAR',
        academicYear,
        semester: parseSemester(dto.semester, (dto as any).term),
        startDate: dto.startDate ? new Date(dto.startDate) : null,
        endDate: dto.endDate ? new Date(dto.endDate) : null,
        status: 'PUBLISHED',
        resultsPublished: false,
      },
      include: {
        _count: { select: { schedules: true } },
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Cycles',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Exam: ${created.title} (${created.examType}, Sem ${created.semester})`,
    });
    return created;
  }

  async updateExam(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.exam.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam cycle not found.');

    if (dto.academicYear !== undefined && typeof dto.academicYear !== 'string') {
      throw new BadRequestException('Academic year must be a configured year name.');
    }
    const academicYear = typeof dto.academicYear === 'string' ? dto.academicYear.trim() : '';
    if (academicYear && academicYear !== existing.academicYear) {
      await this.ensureAcademicYearBelongsToTenant(tenantId, academicYear);
    }

    const parsedTermSem =
      dto.semester !== undefined && dto.semester !== null && String(dto.semester).trim() !== ''
        ? parseInt(String(dto.semester).replace(/\D/g, ''), 10) || existing.semester
        : typeof dto.term === 'string' && dto.term.trim()
        ? parseInt(dto.term.replace(/\D/g, ''), 10) || existing.semester
        : existing.semester;

    const updated = await this.prisma.exam.update({
      where: { id },
      data: {
        title: dto.title || dto.name || existing.title,
        examType: dto.examType || dto.type || existing.examType,
        academicYear: academicYear || existing.academicYear,
        semester: parsedTermSem,
        startDate: dto.startDate ? new Date(dto.startDate) : existing.startDate,
        endDate: dto.endDate ? new Date(dto.endDate) : existing.endDate,
        status: dto.status || existing.status,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Cycles',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Exam: ${updated.title}`,
      before: existing,
      after: updated,
      fields: ['title', 'examType', 'academicYear', 'semester', 'status'],
    });
    return updated;
  }

  async deleteExam(tenantId: string, id: string) {
    const existing = await this.prisma.exam.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam cycle not found.');

    await this.prisma.exam.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Cycles',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Exam deleted: ${existing.title}`,
      oldValue: existing.title,
    });
    return { success: true, message: `Exam cycle "${existing.title}" deleted.` };
  }

  async publishExamResults(tenantId: string, examId: string, published: boolean, publishDate?: string) {
    const existing = await this.prisma.exam.findFirst({ where: { id: examId, tenantId } });
    if (!existing) throw new NotFoundException('Exam cycle not found.');

    const pubDate = published ? (publishDate ? new Date(publishDate) : new Date()) : null;
    const updated = await this.prisma.exam.update({
      where: { id: examId },
      data: {
        resultsPublished: published,
        resultsPublishedAt: pubDate,
      },
      include: { _count: { select: { schedules: true } } },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Cycles',
      action: 'UPDATE',
      recordId: examId,
      recordLabel: `${published ? 'Published' : 'Unpublished'} results for ${existing.title}`,
      fieldChanged: 'resultsPublished',
      oldValue: String(existing.resultsPublished),
      newValue: String(published),
    });

    return updated;
  }

  // --- EXAM SCHEDULES & TIMETABLE ---
  async findSchedules(tenantId: string, examId?: string) {
    const where: any = { tenantId };
    if (examId && examId !== 'undefined' && examId !== 'null' && examId !== 'ALL') where.examId = examId;

    const schedules = await this.prisma.examSchedule.findMany({
      where,
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      include: {
        exam: { select: { id: true, title: true, examType: true, academicYear: true, startDate: true, endDate: true, resultsPublished: true } },
        subject: { select: { id: true, name: true, code: true, credits: true, departmentId: true } },
        evaluator: { select: { id: true, firstName: true, lastName: true, email: true } },
        _count: { select: { marks: true } },
      },
    });

    return schedules.map(s => ({
      ...s,
      hallRoomNo: s.venue,
      passingMarks: s.passMarks,
      evaluatorName: s.evaluator ? `${s.evaluator.firstName} ${s.evaluator.lastName || ''}`.trim() : null,
      subject_name: s.subject ? `${s.subject.name} (${s.subject.code})` : 'Subject',
      exam_name: s.exam?.title || 'Exam',
    }));
  }

  private assertDateInExamWindow(dateStr: string | Date, exam: { title?: string; startDate?: Date | null; endDate?: Date | null }) {
    const toIsoDay = (d: string | Date) => new Date(d).toISOString().slice(0, 10);
    const slotDay = toIsoDay(dateStr);
    if (exam.startDate) {
      const startDay = toIsoDay(exam.startDate);
      if (slotDay < startDay) {
        throw new BadRequestException(
          `Exam slot date (${slotDay}) cannot be before the exam cycle start date (${startDay}) for "${exam.title || 'this cycle'}".`,
        );
      }
    }
    if (exam.endDate) {
      const endDay = toIsoDay(exam.endDate);
      if (slotDay > endDay) {
        throw new BadRequestException(
          `Exam slot date (${slotDay}) cannot be after the exam cycle end date (${endDay}) for "${exam.title || 'this cycle'}".`,
        );
      }
    }
  }

  async createSchedule(tenantId: string, dto: {
    examId: string;
    subjectId: string;
    date: string;
    startTime: string;
    endTime: string;
    venue?: string;
    hallRoomNo?: string;
    maxMarks?: number;
    passMarks?: number;
    passingMarks?: number;
    evaluatorStaffId?: string;
  }) {
    if (!dto.examId || !dto.subjectId || !dto.date || !dto.startTime || !dto.endTime) {
      throw new BadRequestException('Exam, subject, date, startTime, and endTime are required.');
    }
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [
      ['exam', dto.examId, 'Exam'],
      ['subject', dto.subjectId, 'Subject'],
      ...(dto.evaluatorStaffId ? ([['staffProfile', dto.evaluatorStaffId, 'Evaluator']] as any) : []),
    ]);

    const parentExam = await this.prisma.exam.findFirst({ where: { id: dto.examId, tenantId } });
    if (parentExam) {
      this.assertDateInExamWindow(dto.date, parentExam);
    }

    const created = await this.prisma.examSchedule.create({
      data: {
        tenantId,
        examId: dto.examId,
        subjectId: dto.subjectId,
        date: new Date(dto.date),
        startTime: dto.startTime,
        endTime: dto.endTime,
        venue: dto.venue || dto.hallRoomNo || 'Main Examination Hall A-101',
        maxMarks: dto.maxMarks ? parseInt(String(dto.maxMarks), 10) : 100,
        passMarks: dto.passMarks || dto.passingMarks ? parseInt(String(dto.passMarks || dto.passingMarks), 10) : 40,
        evaluatorStaffId: dto.evaluatorStaffId || null,
      },
      include: {
        exam: true,
        subject: true,
        evaluator: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Schedules',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Schedule: ${created.subject?.code || dto.subjectId} (${created.exam?.title || ''}) on ${dto.date}`,
    });

    return {
      ...created,
      hallRoomNo: created.venue,
      passingMarks: created.passMarks,
      evaluatorName: created.evaluator ? `${created.evaluator.firstName} ${created.evaluator.lastName || ''}`.trim() : null,
    };
  }

  async updateSchedule(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examSchedule.findFirst({
      where: { id, tenantId },
      include: { exam: true },
    });
    if (!existing) throw new NotFoundException('Exam schedule slot not found.');
    if (dto.date && existing.exam) {
      this.assertDateInExamWindow(dto.date, existing.exam);
    }
    if (dto.evaluatorStaffId) {
      await assertSameTenant(this.prisma, tenantId, [['staffProfile', dto.evaluatorStaffId, 'Evaluator']]);
    }

    const updated = await this.prisma.examSchedule.update({
      where: { id },
      data: {
        date: dto.date ? new Date(dto.date) : existing.date,
        startTime: dto.startTime || existing.startTime,
        endTime: dto.endTime || existing.endTime,
        venue: dto.venue || dto.hallRoomNo || existing.venue,
        maxMarks: dto.maxMarks ? parseInt(String(dto.maxMarks), 10) : existing.maxMarks,
        passMarks: dto.passMarks || dto.passingMarks ? parseInt(String(dto.passMarks || dto.passingMarks), 10) : existing.passMarks,
        evaluatorStaffId: dto.evaluatorStaffId !== undefined ? (dto.evaluatorStaffId || null) : existing.evaluatorStaffId,
      },
      include: {
        exam: true,
        subject: true,
        evaluator: { select: { id: true, firstName: true, lastName: true, email: true } },
      },
    });

    await this.auditService?.logDiff({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Schedules',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Schedule: ${updated.subject?.code || id} (${updated.exam?.title || ''})`,
      before: existing,
      after: updated,
      fields: ['date', 'startTime', 'endTime', 'venue', 'maxMarks', 'passMarks'],
    });

    return {
      ...updated,
      hallRoomNo: updated.venue,
      passingMarks: updated.passMarks,
    };
  }

  async deleteSchedule(tenantId: string, id: string) {
    const existing = await this.prisma.examSchedule.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam schedule slot not found.');

    await this.prisma.examSchedule.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Schedules',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Schedule slot deleted (${existing.venue})`,
    });
    return { success: true, message: 'Exam schedule slot deleted.' };
  }

  // --- MARKS ENTRY (CIE / SEE) ---
  async findMarks(tenantId: string, scheduleId: string) {
    const [schedule, marks, exemptMap] = await Promise.all([
      this.prisma.examSchedule.findFirst({ where: { tenantId, id: scheduleId }, select: { subjectId: true } }),
      this.prisma.examMark.findMany({
        where: { tenantId, scheduleId },
        include: {
          student: {
            select: {
              id: true,
              rollNumber: true,
              firstName: true,
              lastName: true,
              program: { select: { code: true, name: true } },
            },
          },
        },
        orderBy: { student: { rollNumber: 'asc' } },
      }),
      getTenantExemptionsMap(this.prisma, tenantId),
    ]);
    if (!schedule?.subjectId) return marks;
    return marks.filter((m) => !exemptMap.get(m.studentId)?.has(schedule.subjectId));
  }

  async recordMarksBatch(tenantId: string, scheduleId: string, marks: Array<{
    studentId: string;
    marksObtained: number;
    maxMarks?: number;
    isAbsent?: boolean;
    grade?: string;
    remarks?: string;
  }>) {
    if (!Array.isArray(marks)) {
      throw new BadRequestException('Marks array is required.');
    }

    const schedule = await this.prisma.examSchedule.findFirst({
      where: { id: scheduleId, tenantId },
      include: { exam: true, subject: true },
    });
    if (!schedule) {
      throw new NotFoundException('Exam schedule slot not found.');
    }

    const exemptMap = await getTenantExemptionsMap(this.prisma, tenantId);
    const exemptedSubmitted = schedule.subjectId
      ? marks.filter((m) => exemptMap.get(m.studentId)?.has(schedule.subjectId))
      : [];
    if (exemptedSubmitted.length > 0) {
      throw new BadRequestException(
        `${exemptedSubmitted.length} student(s) are exempted from "${schedule.subject?.name || schedule.subject?.code || 'this subject'}" (already passed) and cannot be graded here.`,
      );
    }

    const existingMarks = await this.prisma.examMark.findMany({
      where: { tenantId, scheduleId },
      include: { student: { select: { rollNumber: true, firstName: true, lastName: true } } },
    });
    const prevMap = new Map(existingMarks.map((em) => [em.studentId, em]));

    const scheduleMax = Number(schedule.maxMarks || 100);
    const schedulePass = Number(schedule.passMarks || 40);

    const operations = marks.map((m) => {
      const marksVal = Number(m.marksObtained) || 0;
      const maxVal = Number(m.maxMarks || scheduleMax) || 100;
      let grade = m.grade;
      if (!grade && !m.isAbsent) {
        const pct = (marksVal / maxVal) * 100;
        if (marksVal < schedulePass) grade = 'F';
        else if (pct >= 90) grade = 'O';
        else if (pct >= 80) grade = 'A+';
        else if (pct >= 70) grade = 'A';
        else if (pct >= 60) grade = 'B+';
        else if (pct >= 50) grade = 'B';
        else if (pct >= 40) grade = 'C';
        else grade = 'F';
      }

      return this.prisma.examMark.upsert({
        where: {
          scheduleId_studentId: { scheduleId, studentId: m.studentId },
        },
        update: {
          marksObtained: marksVal,
          maxMarks: maxVal,
          isAbsent: Boolean(m.isAbsent),
          grade: m.isAbsent ? 'AB' : grade,
          remarks: m.remarks || null,
        },
        create: {
          tenantId,
          scheduleId,
          studentId: m.studentId,
          marksObtained: marksVal,
          maxMarks: maxVal,
          isAbsent: Boolean(m.isAbsent),
          grade: m.isAbsent ? 'AB' : grade,
          remarks: m.remarks || null,
        },
      });
    });

    await this.prisma.$transaction(operations);

    // P4-02: Auto-create Pending backlog on fail/absent, or clear existing Pending backlog on pass
    for (const m of marks) {
      const marksVal = Number(m.marksObtained) || 0;
      const isFail = Boolean(m.isAbsent) || marksVal < schedulePass;
      if (isFail) {
        const existingBacklog = await this.prisma.examBacklog.findFirst({
          where: {
            tenantId,
            studentId: m.studentId,
            subjectId: schedule.subjectId,
            status: { notIn: ['Cleared', 'CLEARED', 'cleared'] },
          },
        });
        if (!existingBacklog) {
          await this.prisma.examBacklog.create({
            data: {
              tenantId,
              studentId: m.studentId,
              subjectId: schedule.subjectId,
              examId: schedule.examId,
              semester: schedule.exam?.semester || 1,
              attempt: 1,
              status: 'Pending',
              remarks: m.isAbsent
                ? `Absent in ${schedule.exam?.title || 'Exam'}`
                : `Scored ${marksVal}/${scheduleMax} (Pass marks: ${schedulePass})`,
            },
          });
        }
      } else {
        await this.prisma.examBacklog.updateMany({
          where: {
            tenantId,
            studentId: m.studentId,
            subjectId: schedule.subjectId,
            status: { notIn: ['Cleared', 'CLEARED', 'cleared'] },
          },
          data: {
            status: 'Cleared',
            remarks: `Cleared in ${schedule.exam?.title || 'Exam'} (${marksVal}/${scheduleMax})`,
          },
        });
      }
    }

    let modifiedCount = 0;
    for (const m of marks) {
      const prev = prevMap.get(m.studentId);
      const nextScore = m.isAbsent ? 'AB' : String(Number(m.marksObtained) || 0);
      if (prev) {
        const prevScore = prev.isAbsent ? 'AB' : String(Number(prev.marksObtained));
        if (prevScore !== nextScore) {
          modifiedCount++;
          await this.auditService?.log({
            tenantId,
            module: 'Examinations & Marks',
            subModule: 'Marks Entry',
            action: 'UPDATE',
            recordId: m.studentId,
            recordLabel: `Marks changed: ${prev.student?.rollNumber || m.studentId} (${prev.student?.firstName || ''})`.trim(),
            fieldChanged: 'marksObtained',
            oldValue: prevScore,
            newValue: nextScore,
          });
        }
      }
    }
    if (modifiedCount === 0 && marks.length > 0) {
      await this.auditService?.log({
        tenantId,
        module: 'Examinations & Marks',
        subModule: 'Marks Entry',
        action: 'CREATE',
        recordId: scheduleId,
        recordLabel: `Marks batch recorded for ${marks.length} student(s)`,
        newValue: `${marks.length} records`,
      });
    }

    return { success: true, count: marks.length };
  }

  // --- HALL TICKET GENERATION WITH MODULE 03 FEE CLEARANCE GATE ---
  async generateHallTicket(tenantId: string, studentId: string, examId: string) {
    const student = await this.prisma.studentProfile.findFirst({
      where: { tenantId, id: studentId },
      include: {
        user: { select: { name: true, email: true } },
        program: true,
        cohort: true,
        section: true,
      },
    });

    if (!student) throw new NotFoundException('Student profile not found.');

    const exam = await this.prisma.exam.findFirst({
      where: { tenantId, id: examId },
    });

    if (!exam) throw new NotFoundException('Exam cycle not found.');

    const [rawSchedules, exemptionSetting] = await Promise.all([
      this.prisma.examSchedule.findMany({
        where: { tenantId, examId },
        include: { subject: true },
        orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      }),
      this.prisma.platformSetting.findUnique({
        where: { key: `student_exemptions_${tenantId}_${studentId}` },
      }),
    ]);
    const exemptSet = new Set(parseExemptionIds(exemptionSetting?.value));
    const schedules = exemptSet.size > 0
      ? rawSchedules.filter((s) => !exemptSet.has(s.subjectId))
      : rawSchedules;

    // Check Module 03 Fee Clearance Gate & Attendance Eligibility Gate (same source as faculty/monitor/defaulters)
    const [invoices, att] = await Promise.all([
      this.prisma.studentInvoice.findMany({ where: { tenantId, studentId } }),
      getStudentAttendance(this.prisma, tenantId, studentId, { allowNoActiveYear: true }),
    ]);

    const totalBilled = invoices.reduce((sum, inv) => sum + Number(inv.totalAmount || 0), 0);
    const totalPaid = invoices.reduce((sum, inv) => sum + Number(inv.paidAmount || 0), 0);
    const balanceDue = invoices.reduce((sum, inv) => sum + Number(inv.balanceAmount || 0), 0);

    const isFeeCleared = balanceDue <= 0;
    const feeStatus = isFeeCleared ? 'CLEARED' : (totalPaid > 0 ? 'PARTIAL' : 'PENDING');

    const totalSessions = att.overall.classesHeld;
    const presentSessions = att.overall.present;
    const requiredAttendancePct = att.rules.attendanceThresholdPct || 75;
    const hasAttendanceData = totalSessions > 0;
    const attendancePct = hasAttendanceData ? att.overall.percentage : null;
    const isAttendanceEligible = hasAttendanceData ? (!att.overall.shortage && att.overall.percentage >= requiredAttendancePct) : true;

    const isEligible = isFeeCleared && isAttendanceEligible;
    const withheldReasons: string[] = [];
    if (!isFeeCleared) {
      withheldReasons.push(`Outstanding Fee Dues: ₹${balanceDue.toLocaleString()}`);
    }
    if (hasAttendanceData && !isAttendanceEligible) {
      withheldReasons.push(`DETAINED: Attendance ${attendancePct}% is below required ${requiredAttendancePct}%`);
    }

    const studentFullName = student.user?.name || `${student.firstName} ${student.lastName || ''}`.trim();
    const rollNo = student.rollNumber || student.id.slice(0, 8).toUpperCase();

    return {
      ticketNumber: `HT-${exam.academicYear?.slice(0, 4) || '2026'}-${rollNo.replace(/[^a-zA-Z0-9]/g, '')}`,
      qrToken: `QR-AUTH-${exam.id.slice(0, 6)}-${student.id.slice(0, 6)}`.toUpperCase(),
      issuedAt: new Date(),
      status: !isAttendanceEligible ? 'DETAINED_WITHHELD' : (isEligible ? 'VERIFIED_ELIGIBLE' : 'CONDITIONAL_WITHHELD'),
      isEligible,
      attendance: {
        percentage: attendancePct,
        hasData: hasAttendanceData,
        totalSessions,
        presentSessions,
        requiredPct: requiredAttendancePct,
        isEligible: isAttendanceEligible,
      },
      feeClearance: {
        status: feeStatus,
        isCleared: isFeeCleared,
        totalBilled,
        totalPaid,
        balanceDue,
        withholdingNotice: withheldReasons.length > 0
          ? withheldReasons.join(' | ')
          : 'Fee & Attendance Clearance Verified.',
      },
      student: {
        id: student.id,
        name: studentFullName,
        firstName: student.firstName,
        lastName: student.lastName,
        rollNumber: rollNo,
        programName: student.program?.name || 'Degree Program',
        programCode: student.program?.code || 'DEGREE',
        cohortName: student.cohort?.name || 'Class of 2026',
        sectionName: student.section?.name || 'Section A',
      },
      exam: {
        id: exam.id,
        name: exam.title,
        title: exam.title,
        examType: exam.examType,
        academicYear: exam.academicYear,
        semester: exam.semester,
      },
      schedules: schedules.map((s) => ({
        ...s,
        hallRoomNo: s.venue || 'Exam Hall A-101',
      })),
    };
  }

  async getHallTicketAttendanceSummary(tenantId: string) {
    const students = await this.prisma.studentProfile.findMany({
      where: { tenantId, status: { in: ['ACTIVE', 'active', 'Active'] } },
      select: { id: true },
    });
    const entries = await Promise.all(
      students.map(async (st) => {
        const att = await getStudentAttendance(this.prisma, tenantId, st.id, { allowNoActiveYear: true });
        const totalSessions = att.overall.classesHeld;
        const hasData = totalSessions > 0;
        const requiredPct = att.rules.attendanceThresholdPct || 75;
        const isEligible = hasData ? (!att.overall.shortage && att.overall.percentage >= requiredPct) : true;
        return [
          st.id,
          {
            percentage: hasData ? att.overall.percentage : null,
            hasData,
            totalSessions,
            requiredPct,
            isEligible,
          },
        ] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  // --- EXAMINATION REPORTS & GAZETTE ---
  async getReports(tenantId: string, examId?: string) {
    const where: any = { tenantId };
    if (examId && examId !== 'undefined' && examId !== 'null' && examId !== 'ALL') where.id = examId;

    const exams = await this.prisma.exam.findMany({
      where,
      include: {
        schedules: {
          include: {
            subject: true,
            marks: {
              include: { student: { include: { user: true, program: true } } },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const defaulterInvoices = await this.prisma.studentInvoice.findMany({
      where: {
        tenantId,
        balanceAmount: { gt: 0 },
        OR: [
          { title: { contains: 'Exam', mode: 'insensitive' } },
          { title: { contains: 'Arrear', mode: 'insensitive' } },
          { title: { contains: 'Backlog', mode: 'insensitive' } },
          { title: { contains: 'Hall Ticket', mode: 'insensitive' } },
        ],
      },
      include: {
        student: { include: { user: true, program: true } },
      },
    });

    const selectedExamTitle = exams.length === 1 ? exams[0].title : (exams[0]?.title || 'Institutional Examination');

    const defaulters = defaulterInvoices.map((inv) => ({
      id: inv.id,
      exam_name: selectedExamTitle,
      invoice_title: inv.title || 'Exam Fee',
      first_name: inv.student?.firstName || 'Student',
      last_name: inv.student?.lastName || '',
      roll_number: inv.student?.rollNumber || '—',
      program: inv.student?.program?.name || 'Degree Program',
      due_amount: `₹${Number(inv.balanceAmount).toLocaleString()}`,
    }));

    return {
      exams,
      defaulters,
    };
  }

  // --- ACADEMIC BACKLOGS & ARREARS REMEDIATION ---
  async findAllBacklogs(tenantId: string, studentId?: string) {
    return this.prisma.examBacklog.findMany({
      where: {
        tenantId,
        ...(studentId ? { studentId } : {}),
      },
      include: {
        student: { include: { program: true } },
        subject: true,
        exam: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createBacklog(tenantId: string, dto: any) {
    if (!dto.studentId || !dto.subjectId) {
      throw new BadRequestException('Student ID and Subject ID are required');
    }
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['subject', dto.subjectId, 'Subject'], ['exam', dto.examId || null, 'Exam'], ['studentProfile', dto.studentId, 'Student']]);

    const created = await this.prisma.examBacklog.create({
      data: {
        tenantId,
        studentId: dto.studentId,
        subjectId: dto.subjectId,
        examId: dto.examId || null,
        semester: dto.semester ? parseInt(String(dto.semester), 10) : 1,
        attempt: dto.attempt ? parseInt(String(dto.attempt), 10) : 2,
        status: dto.status || 'Pending',
        remarks: dto.remarks || null,
      },
      include: {
        student: { include: { program: true } },
        subject: true,
        exam: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Backlogs',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Backlog: ${created.subject?.code || dto.subjectId} for ${created.student?.rollNumber || dto.studentId}`,
    });
    return created;
  }

  async updateBacklog(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examBacklog.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Backlog record not found.');

    const updated = await this.prisma.examBacklog.update({
      where: { id },
      data: {
        status: dto.status || existing.status,
        attempt: dto.attempt !== undefined ? parseInt(String(dto.attempt), 10) : existing.attempt,
        remarks: dto.remarks !== undefined ? dto.remarks : existing.remarks,
        examId: dto.examId !== undefined ? dto.examId : existing.examId,
      },
      include: {
        student: { include: { program: true } },
        subject: true,
        exam: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Backlogs',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Backlog: ${updated.subject?.code || id} (${updated.student?.rollNumber || ''})`,
      before: existing,
      after: updated,
      fields: ['status', 'attempt', 'remarks'],
    });
    return updated;
  }

  async deleteBacklog(tenantId: string, id: string) {
    const existing = await this.prisma.examBacklog.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Backlog record not found.');

    const deleted = await this.prisma.examBacklog.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Backlogs',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Backlog record deleted (#${id})`,
    });
    return deleted;
  }

  // --- EXAM APPLICATIONS DESK (Approve / Reject + Hall Ticket Sequence + Fee Invoice) ---
  private async migrateLegacyExamApplicationsOnce(tenantId: string) {
    const setting = await this.prisma.platformSetting.findFirst({
      where: { key: 'exam_applications_live' },
    });
    if (!setting?.value) return;
    let parsed: any[] = [];
    try {
      const val = typeof setting.value === 'string' ? JSON.parse(setting.value) : setting.value;
      if (Array.isArray(val)) parsed = val;
    } catch {
      return;
    }
    if (parsed.length === 0) return;

    for (const row of parsed) {
      const studentId = row?.studentId;
      if (!studentId) continue;
      const examName = String(row?.examName || row?.examTitle || 'Semester Examination').trim();
      const exists = await this.prisma.studentExamRegistration.findFirst({
        where: { tenantId, studentId, examName },
        select: { id: true },
      });
      if (!exists) {
        await this.prisma.studentExamRegistration
          .create({
            data: {
              tenantId,
              studentId,
              examId: row?.examId || null,
              examName,
              examType: row?.examType || 'Regular',
              hallTicketNumber: row?.hallTicketNumber || null,
              feeStatus: row?.feeStatus || 'Pending',
              status: row?.status === 'Approved' || row?.status === 'Rejected' ? row.status : 'Pending',
            },
          })
          .catch(() => null);
      }
    }
    await this.prisma.platformSetting.update({
      where: { id: setting.id },
      data: { value: [] },
    });
  }

  async getApplications(
    tenantId: string,
    query?: { programId?: string; cohortId?: string; sectionId?: string; examId?: string; status?: string },
  ) {
    await this.migrateLegacyExamApplicationsOnce(tenantId).catch(() => null);

    const studentWhere: any = {};
    if (query?.sectionId) studentWhere.sectionId = query.sectionId;
    if (query?.cohortId) studentWhere.cohortId = query.cohortId;
    if (query?.programId) studentWhere.programId = query.programId;

    const where: any = { tenantId };
    if (Object.keys(studentWhere).length > 0) where.student = studentWhere;
    if (query?.examId) where.examId = query.examId;
    if (query?.status && query.status !== 'All') where.status = query.status;

    const rows = await this.prisma.studentExamRegistration.findMany({
      where,
      include: {
        student: {
          select: {
            id: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            email: true,
            programId: true,
            cohortId: true,
            sectionId: true,
            program: { select: { id: true, name: true, code: true } },
            cohort: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return rows.sort((a, b) => {
      const aPend = a.status === 'Pending' ? 0 : 1;
      const bPend = b.status === 'Pending' ? 0 : 1;
      if (aPend !== bPend) return aPend - bPend;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }

  async decideApplication(
    tenantId: string,
    user: any,
    id: string,
    dto: { decision: string; rejectReason?: string },
  ) {
    const decision = String(dto?.decision || '').trim();
    if (decision !== 'Approved' && decision !== 'Rejected') {
      throw new BadRequestException('Decision must be Approved or Rejected.');
    }
    const rejectReason = String(dto?.rejectReason || '').trim();
    if (decision === 'Rejected' && !rejectReason) {
      throw new BadRequestException('Rejection reason is required.');
    }

    const app = await this.prisma.studentExamRegistration.findFirst({
      where: { id, tenantId },
      include: {
        student: { select: { id: true, userId: true, rollNumber: true, firstName: true, lastName: true } },
      },
    });
    if (!app) {
      throw new NotFoundException('Exam application not found.');
    }
    if (app.status !== 'Pending') {
      throw new BadRequestException(`This exam application is already ${app.status}.`);
    }

    const exam = app.examId
      ? await this.prisma.exam.findFirst({
          where: { id: app.examId, tenantId },
          select: { id: true, title: true, academicYear: true, semester: true, examFee: true },
        })
      : null;

    const userId = user?.id || user?.userId || user?.sub;
    const staff = userId
      ? await this.prisma.staffProfile.findFirst({
          where: { tenantId, userId },
          select: { id: true, firstName: true, lastName: true },
        })
      : null;
    const staffName = staff
      ? `${staff.firstName} ${staff.lastName || ''}`.trim()
      : user?.name || user?.email || 'Examinations Desk';

    let hallTicketNumber: string | null = null;
    let isProvisional = false;
    if (decision === 'Approved') {
      if (app.studentId) {
        const examSchedules = exam?.id
          ? await this.prisma.examSchedule.findMany({
              where: { tenantId, examId: exam.id },
              select: { subjectId: true },
            })
          : [];
        const examSubjectIds = examSchedules.map((s) => s.subjectId).filter(Boolean);
        const att = await getStudentAttendance(this.prisma, tenantId, app.studentId);

        let uncondonedShortSubjects = att.subjects.filter(
          (s) =>
            s.shortage &&
            (examSubjectIds.length === 0 || examSubjectIds.includes(s.subjectId)),
        );
        if (att.rules.attendanceBasis === 'OVERALL') {
          uncondonedShortSubjects = att.overall.shortage ? att.subjects.filter((s) => s.shortage) : [];
        }

        const hasShortage =
          att.rules.attendanceBasis === 'OVERALL'
            ? att.overall.shortage
            : uncondonedShortSubjects.length > 0;

        if (hasShortage) {
          const summaryStr =
            uncondonedShortSubjects.length > 0
              ? uncondonedShortSubjects.map((s) => `${s.subjectCode || s.subjectName} (${s.percentage}%)`).join(', ')
              : `Overall (${att.overall.percentage}%)`;

          if (att.rules.hallTicketOnShortage === 'BLOCK') {
            throw new BadRequestException(
              `Hall ticket blocked due to attendance shortage below ${att.rules.attendanceThresholdPct}%: ${summaryStr}.`,
            );
          }
          isProvisional = true;
        }
      }

      const seqRows = await this.prisma.$queryRaw<Array<{ seq: bigint }>>`
        SELECT nextval('hall_ticket_number_seq')::bigint AS seq
      `;
      const rawSeq = seqRows?.[0]?.seq;
      if (!rawSeq) {
        throw new InternalServerErrorException('Failed to generate hall ticket number from sequence.');
      }
      const seqVal = Number(rawSeq);
      const year = new Date().getUTCFullYear();
      hallTicketNumber = `HT-${year}-${String(seqVal).padStart(6, '0')}${isProvisional ? ' (Provisional)' : ''}`;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      let invoiceId: string | null = null;
      const examFee = Number(exam?.examFee || 0);
      if (decision === 'Approved' && examFee > 0) {
        const resolvedExamYear = exam?.academicYear || (await getActiveAcademicYear(this.prisma, tenantId))!.name;
        const invNum = await generateTenantInvoiceNumber(tx, tenantId);
        const inv = await tx.studentInvoice.create({
          data: {
            tenantId,
            studentId: app.studentId!,
            invoiceNumber: invNum,
            title: `Exam Fee: ${app.examName}`,
            academicYear: resolvedExamYear,
            semester: String(exam?.semester || '1'),
            totalAmount: examFee,
            paidAmount: 0,
            balanceAmount: examFee,
            dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
            status: 'PENDING',
          },
        });
        invoiceId = inv.id;
      }

      const claim = await tx.studentExamRegistration.updateMany({
        where: { id, tenantId, status: 'Pending' },
        data: {
          status: decision,
          hallTicketNumber,
          approvedByStaffId: staff?.id || null,
          approvedAt: new Date(),
          rejectReason: decision === 'Rejected' ? rejectReason : null,
          invoiceId,
          feeStatus: decision === 'Approved' ? (examFee > 0 ? 'Invoiced' : 'Free') : app.feeStatus,
        },
      });
      if (claim.count !== 1) {
        throw new BadRequestException('This exam application has already been decided or cancelled.');
      }

      if (app.student?.userId) {
        await tx.notification.create({
          data: {
            tenantId,
            userId: app.student.userId,
            title:
              decision === 'Approved'
                ? `Exam Application Approved (${hallTicketNumber})`
                : 'Exam Application Rejected',
            message:
              decision === 'Approved'
                ? `Your application for ${app.examName} is approved. Hall Ticket: ${hallTicketNumber}.`
                : `Your application for ${app.examName} was rejected: ${rejectReason}`,
            type: 'examination',
          },
        });
      }

      return tx.studentExamRegistration.findFirst({
        where: { id, tenantId },
        include: {
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Applications',
      action: decision === 'Approved' ? 'APPROVE' : 'REJECT',
      recordId: id,
      recordLabel: `${app.student?.rollNumber || app.studentId} ${app.examName}: ${decision}${hallTicketNumber ? ` (${hallTicketNumber})` : ''}`,
      oldValue: 'Pending',
      newValue: decision,
      performedBy: staffName,
    });

    return updated;
  }

  // ========================================================
  // PHASE 2: INVIGILATION, PAPERS, EXTERNAL REG, FINANCE, GRADING SCALES
  // ========================================================
  async getInvigilationDuties(tenantId: string) {
    return this.prisma.examInvigilationDuty.findMany({
      where: { tenantId },
      orderBy: [{ examDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createInvigilationDuty(tenantId: string, dto: any) {
    if (!dto?.examName || !dto?.hallRoom || !dto?.facultyName) {
      throw new BadRequestException('Exam name, hall/room, and faculty name are required.');
    }
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['staffProfile', dto.staffId || null, 'Staff member']]);
    const created = await this.prisma.examInvigilationDuty.create({
      data: {
        tenantId,
        examName: String(dto.examName).trim(),
        examDate: dto.examDate ? new Date(dto.examDate) : new Date(),
        sessionSlot: dto.sessionSlot || 'FN',
        hallRoom: String(dto.hallRoom).trim(),
        staffId: dto.staffId || null,
        facultyName: String(dto.facultyName).trim(),
        role: dto.role || 'Invigilator',
        status: dto.status || 'Assigned',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Invigilation',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.facultyName} -> ${created.hallRoom} (${created.examName})`,
    });
    return created;
  }

  async updateInvigilationDuty(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examInvigilationDuty.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Invigilation duty not found.');
    const updated = await this.prisma.examInvigilationDuty.update({
      where: { id },
      data: {
        status: dto?.status ?? existing.status,
        hallRoom: dto?.hallRoom ?? existing.hallRoom,
        role: dto?.role ?? existing.role,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Invigilation',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.facultyName} -> ${updated.hallRoom} (${updated.examName})`,
      oldValue: existing.status,
      newValue: updated.status,
    });
    return updated;
  }

  async deleteInvigilationDuty(tenantId: string, id: string) {
    const existing = await this.prisma.examInvigilationDuty.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Invigilation duty not found.');
    await this.prisma.examInvigilationDuty.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Invigilation',
      action: 'DELETE',
      recordId: id,
      recordLabel: `${existing.facultyName} -> ${existing.hallRoom} (${existing.examName})`,
    });
    return { deleted: true, id };
  }

  private async getFacultyFullName(tenantId: string, userId?: string): Promise<string | null> {
    if (!userId) return null;
    const staff = await this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { firstName: true, lastName: true },
    });
    const fullName = `${staff?.firstName || ''} ${staff?.lastName || ''}`.trim();
    return fullName || null;
  }

  async getQuestionPapers(tenantId: string, user?: any) {
    const isFaculty = user?.role === 'FACULTY';
    let where: any = { tenantId };
    if (isFaculty) {
      const fullName = await this.getFacultyFullName(tenantId, user?.id);
      where = {
        tenantId,
        OR: [
          { setterUserId: user.id },
          ...(fullName ? [{ facultyName: { equals: fullName, mode: 'insensitive' } }] : []),
        ],
      };
    }
    const rows = await this.prisma.examQuestionPaper.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((p) => {
      if (String(p.status || '').toLowerCase() === 'locked') {
        return { ...p, questionsJson: null, questionsHidden: true };
      }
      return p;
    });
  }

  async createQuestionPaper(tenantId: string, dto: any, user?: any) {
    if (!dto?.examName || !dto?.subjectCode || !dto?.subjectName) {
      throw new BadRequestException('Exam name, subject code, and subject name are required.');
    }
    const isFaculty = user?.role === 'FACULTY';
    const setterUserId = isFaculty ? user.id : (dto.setterUserId || null);
    const created = await this.prisma.examQuestionPaper.create({
      data: {
        tenantId,
        examName: String(dto.examName).trim(),
        subjectCode: String(dto.subjectCode).trim(),
        subjectName: String(dto.subjectName).trim(),
        setLabel: dto.setLabel || 'Set A',
        setterUserId,
        facultyName: dto.facultyName || null,
        maxMarks: Number(dto.maxMarks || 100),
        durationMinutes: Number(dto.durationMinutes || 180),
        instructions: dto.instructions || null,
        questionsJson: dto.questionsJson ?? dto.questions ?? null,
        status: isFaculty && String(dto.status || '').toLowerCase() === 'locked' ? 'Draft' : (dto.status || 'Draft'),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Question Papers',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.subjectCode} ${created.setLabel} (${created.examName})`,
    });
    return created;
  }

  async updateQuestionPaper(tenantId: string, id: string, dto: any, user?: any) {
    const existing = await this.prisma.examQuestionPaper.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Question paper not found.');

    const isFaculty = user?.role === 'FACULTY';
    if (isFaculty) {
      const fullName = await this.getFacultyFullName(tenantId, user?.id);
      const isOwner =
        existing.setterUserId === user?.id ||
        (fullName && existing.facultyName && existing.facultyName.trim().toLowerCase() === fullName.toLowerCase());
      if (!isOwner) {
        throw new ForbiddenException('You can only modify question papers assigned to you.');
      }
      if (String(existing.status || '').toLowerCase() === 'locked') {
        throw new ForbiddenException('This question paper is locked and cannot be modified by faculty.');
      }
      if (dto?.status !== undefined && String(dto.status).toLowerCase() === 'locked') {
        throw new ForbiddenException('Only examination cell staff can lock a question paper.');
      }
    } else if (
      String(existing.status || '').toLowerCase() === 'locked' &&
      (dto.questionsJson !== undefined || dto.questions !== undefined || dto.instructions !== undefined) &&
      (dto.status === undefined || String(dto.status).toLowerCase() === 'locked')
    ) {
      throw new BadRequestException('Unlock the question paper before modifying its questions or instructions.');
    }

    const updated = await this.prisma.examQuestionPaper.update({
      where: { id },
      data: {
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.instructions !== undefined ? { instructions: dto.instructions } : {}),
        ...(dto.questionsJson !== undefined || dto.questions !== undefined
          ? { questionsJson: dto.questionsJson ?? dto.questions }
          : {}),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Question Papers',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.subjectCode} ${updated.setLabel} (${updated.examName})`,
      oldValue: existing.status,
      newValue: updated.status,
    });
    return String(updated.status || '').toLowerCase() === 'locked'
      ? { ...updated, questionsJson: null, questionsHidden: true }
      : updated;
  }

  async deleteQuestionPaper(tenantId: string, id: string) {
    const existing = await this.prisma.examQuestionPaper.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Question paper not found.');
    await this.prisma.examQuestionPaper.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Question Papers',
      action: 'DELETE',
      recordId: id,
      recordLabel: `${existing.subjectCode} ${existing.setLabel} (${existing.examName})`,
    });
    return { deleted: true, id };
  }

  async getExternalRegistrations(tenantId: string) {
    return this.prisma.examExternalRegistration.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createExternalRegistration(tenantId: string, dto: any) {
    if (!dto?.studentName || !dto?.examName) {
      throw new BadRequestException('Student name and exam name are required.');
    }
    const seqRows = await this.prisma.$queryRaw<Array<{ seq: bigint }>>`SELECT nextval('exam_ext_reg_seq')::bigint AS seq`;
    const regNumber = `EXT-REG-${String(Number(seqRows?.[0]?.seq || 1)).padStart(6, '0')}`;
    const created = await this.prisma.examExternalRegistration.create({
      data: {
        tenantId,
        regNumber,
        studentName: String(dto.studentName).trim(),
        rollNumber: dto.rollNumber || null,
        universityName: dto.universityName || null,
        examName: String(dto.examName).trim(),
        subjectCodes: dto.subjectCodes || null,
        feeAmount: Number(dto.feeAmount || 0),
        paymentStatus: dto.paymentStatus || 'Pending',
        status: dto.status || 'Registered',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'External Registrations',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.regNumber}: ${created.studentName}`,
    });
    return created;
  }

  async updateExternalRegistration(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examExternalRegistration.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('External registration not found.');
    const updated = await this.prisma.examExternalRegistration.update({
      where: { id },
      data: {
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.paymentStatus !== undefined ? { paymentStatus: dto.paymentStatus } : {}),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'External Registrations',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.regNumber}: ${updated.studentName}`,
      oldValue: `${existing.status} / ${existing.paymentStatus}`,
      newValue: `${updated.status} / ${updated.paymentStatus}`,
    });
    return updated;
  }

  async deleteExternalRegistration(tenantId: string, id: string) {
    const existing = await this.prisma.examExternalRegistration.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('External registration not found.');
    await this.prisma.examExternalRegistration.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'External Registrations',
      action: 'DELETE',
      recordId: id,
      recordLabel: `${existing.regNumber}: ${existing.studentName}`,
    });
    return { deleted: true, id };
  }

  async getExamFinanceRecords(tenantId: string) {
    return this.prisma.examFinanceRecord.findMany({
      where: { tenantId },
      orderBy: [{ recordDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createExamFinanceRecord(tenantId: string, dto: any) {
    if (!dto?.examName || !dto?.category || !dto?.payeeName) {
      throw new BadRequestException('Exam name, category, and payee name are required.');
    }
    if (dto?.amount === undefined || dto?.amount === null || dto?.amount === '') {
      throw new BadRequestException('Amount is required.');
    }
    const parsedAmount = Number(dto.amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      throw new BadRequestException('Amount must be a valid non-negative number.');
    }
    const created = await this.prisma.examFinanceRecord.create({
      data: {
        tenantId,
        examName: String(dto.examName).trim(),
        category: String(dto.category).trim(),
        payeeName: String(dto.payeeName).trim(),
        amount: parsedAmount,
        status: dto.status || 'Pending',
        remarks: dto.remarks || null,
        recordDate: dto.recordDate ? new Date(dto.recordDate) : new Date(),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Finance',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.category}: ${created.payeeName} (${created.amount})`,
    });
    return created;
  }

  async updateExamFinanceRecord(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.examFinanceRecord.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam finance record not found.');
    let parsedAmount: number | undefined;
    if (dto?.amount !== undefined) {
      if (dto.amount === null || dto.amount === '') {
        throw new BadRequestException('Amount must be a valid non-negative number.');
      }
      parsedAmount = Number(dto.amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
        throw new BadRequestException('Amount must be a valid non-negative number.');
      }
    }
    const updated = await this.prisma.examFinanceRecord.update({
      where: { id },
      data: {
        ...(dto.examName !== undefined ? { examName: String(dto.examName).trim() } : {}),
        ...(dto.category !== undefined ? { category: String(dto.category).trim() } : {}),
        ...(dto.payeeName !== undefined ? { payeeName: String(dto.payeeName).trim() } : {}),
        ...(parsedAmount !== undefined ? { amount: parsedAmount } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.remarks !== undefined ? { remarks: dto.remarks } : {}),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Finance',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.category}: ${updated.payeeName} (${updated.amount})`,
      oldValue: existing.status,
      newValue: updated.status,
    });
    return updated;
  }

  async deleteExamFinanceRecord(tenantId: string, id: string) {
    const existing = await this.prisma.examFinanceRecord.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Exam finance record not found.');
    await this.prisma.examFinanceRecord.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Exam Finance',
      action: 'DELETE',
      recordId: id,
      recordLabel: `${existing.category}: ${existing.payeeName} (${existing.amount})`,
    });
    return { deleted: true, id };
  }

  async getGradingScales(tenantId: string, scheduleId?: string) {
    return this.prisma.gradingScale.findMany({
      where: {
        tenantId,
        ...(scheduleId ? { scheduleId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async saveGradingScale(tenantId: string, dto: any) {
    const rawBands = dto?.bandsJson || dto?.bands;
    if (!Array.isArray(rawBands) || rawBands.length === 0) {
      throw new BadRequestException('Grading scale bands array is required.');
    }

    const normalized = rawBands.map((b: any, idx: number) => {
      const grade = String(b?.grade ?? '').trim();
      const minPct = Number(b?.minPct);
      if (!grade) {
        throw new BadRequestException(`Grading band #${idx + 1} is missing a grade label.`);
      }
      if (!Number.isFinite(minPct) || minPct < 0 || minPct > 100) {
        throw new BadRequestException(`Grading band "${grade}" has invalid minPct (${b?.minPct}); must be between 0 and 100.`);
      }
      return {
        ...b,
        grade,
        minPct,
        ...(b?.gradePoint !== undefined ? { gradePoint: Number(b.gradePoint) } : {}),
      };
    });

    normalized.sort((a, b) => b.minPct - a.minPct);
    for (let i = 1; i < normalized.length; i++) {
      if (normalized[i].minPct === normalized[i - 1].minPct) {
        throw new BadRequestException(`Duplicate or overlapping minPct (${normalized[i].minPct}%) between "${normalized[i - 1].grade}" and "${normalized[i].grade}".`);
      }
    }
    if (normalized[normalized.length - 1].minPct !== 0) {
      throw new BadRequestException('Grading scale bands must cover down to 0% (lowest band must have minPct = 0).');
    }

    const scaleName = String(dto?.name || 'Institutional Grading Scale').trim();
    const scheduleId = dto?.scheduleId || null;
    const regulationCode = dto?.regulationCode || null;
    const existing = scheduleId
      ? await this.prisma.gradingScale.findFirst({ where: { tenantId, scheduleId } })
      : await this.prisma.gradingScale.findFirst({ where: { tenantId, scheduleId: null, name: scaleName } });

    if (existing) {
      return this.prisma.gradingScale.update({
        where: { id: existing.id },
        data: {
          name: scaleName,
          regulationCode,
          bandsJson: normalized,
          isDefault: Boolean(dto?.isDefault),
        },
      });
    }
    return this.prisma.gradingScale.create({
      data: {
        tenantId,
        name: scaleName,
        regulationCode,
        scheduleId,
        bandsJson: normalized,
        isDefault: Boolean(dto?.isDefault),
      },
    });
  }
}
