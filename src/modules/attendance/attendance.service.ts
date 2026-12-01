import { ForbiddenException, Injectable, BadRequestException, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getAttendanceRules, getStudentAttendance, getAttendanceForStudents } from '../../common/helpers/attendance-calc.helper';

import { getStaffSectionScope } from '../../common/helpers/staff-section-scope.helper';

const VALID_PERIOD_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'ON_LEAVE', 'ON_DUTY'];

@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  async findAll(
    tenantId: string,
    query?: { date?: string; entityType?: string; sectionId?: string; studentId?: string; staffId?: string },
  ) {
    const where: any = { tenantId };

    if (query?.date) {
      const d = new Date(query.date);
      d.setHours(0, 0, 0, 0);
      where.date = d;
    }
    if (query?.entityType && query.entityType !== 'ALL') {
      where.entityType = { equals: query.entityType, mode: 'insensitive' };
    }
    if (query?.sectionId && query.sectionId !== 'ALL') {
      where.sectionId = query.sectionId;
    }
    if (query?.studentId) {
      where.studentId = query.studentId;
    }
    if (query?.staffId) {
      where.staffId = query.staffId;
    }

    return this.prisma.attendanceRecord.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        student: {
          select: {
            id: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
        staff: {
          select: {
            id: true,
            employeeCode: true,
            firstName: true,
            lastName: true,
            designation: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
        subject: { select: { id: true, name: true, code: true } },
        section: { select: { id: true, name: true } },
      },
    });
  }

  async markBatch(
    tenantId: string,
    dto: {
      date?: string;
      entityType?: 'student' | 'staff' | 'hostel';
      sectionId?: string;
      subjectId?: string;
      periodNumber?: number;
      markedBy?: string;
      records: Array<{
        id?: string;
        studentId?: string;
        staffId?: string;
        status: string;
        remarks?: string;
        date?: string;
        sectionId?: string;
        subjectId?: string;
      }>;
    },
  ) {
    const entityType = (dto.entityType || 'staff').toLowerCase();
    if (entityType === 'student') {
      throw new BadRequestException(
        'Daily student attendance is retired. Use faculty period attendance (/faculty/sessions).',
      );
    }

    const rawDate = dto.date || dto.records?.[0]?.date || new Date().toISOString().split('T')[0];
    if (!rawDate || !dto.records || !Array.isArray(dto.records)) {
      throw new BadRequestException('Date and records array are required.');
    }

    const date = new Date(rawDate);
    date.setHours(0, 0, 0, 0);

    // Linked records must belong to this institution: section, subject and every person marked.
    await assertSameTenant(this.prisma, tenantId, [['subject', dto.subjectId, 'Subject'], ['section', dto.sectionId, 'Section']]);
    const personIds = Array.from(
      new Set(dto.records.map((rec: any) => rec.id || rec.staffId || rec.studentId).filter(Boolean).map(String)),
    ) as string[];
    if (personIds.length > 0) {
      const found =
        entityType === 'hostel'
          ? await this.prisma.studentProfile.count({ where: { tenantId, id: { in: personIds } } })
          : await this.prisma.staffProfile.count({ where: { tenantId, id: { in: personIds } } });
      if (found !== personIds.length) {
        throw new BadRequestException('Some people in this attendance list are not in your institution.');
      }
    }

    const operations = dto.records.map((rec) => {
      const entityId = rec.id || rec.staffId || rec.studentId;
      const status = (rec.status || 'PRESENT').toUpperCase();

      const data: any = {
        tenantId,
        date,
        entityType,
        status,
        remarks: rec.remarks || null,
        markedBy: dto.markedBy || 'Admin / System',
        sectionId: dto.sectionId || rec.sectionId || null,
        subjectId: dto.subjectId || rec.subjectId || null,
        periodNumber: dto.periodNumber || null,
      };

      if (entityType === 'hostel') {
        data.studentId = entityId;
      } else {
        data.staffId = entityId;
      }
      return this.prisma.attendanceRecord.create({ data });
    });

    await this.prisma.$transaction(operations);

    const present = dto.records.filter((r) => (r.status || 'PRESENT').toUpperCase() === 'PRESENT').length;
    const absent = dto.records.length - present;
    await this.auditService?.log({
      tenantId,
      module: 'Attendance',
      subModule: entityType === 'hostel' ? 'Hostel Roll Call' : 'Staff Attendance',
      action: 'CREATE',
      recordId: `${entityType}-${rawDate}`,
      recordLabel: `Attendance marked (${entityType}) on ${rawDate}: ${present} present, ${absent} absent/other`,
      newValue: `${dto.records.length} records`,
      performedBy: dto.markedBy,
    });

    return {
      success: true,
      markedCount: dto.records.length,
      date: rawDate,
      entityType,
    };
  }

  async getPeriodRecords(
    tenantId: string,
    query: { sectionId?: string; subjectId?: string; studentId?: string; date?: string },
    user?: any,
  ) {
    const sessionWhere: any = {};
    if (query.sectionId && query.sectionId !== 'ALL') sessionWhere.sectionId = query.sectionId;
    // Faculty see only the sections they teach, are class teacher of, or head (HOD).
    const scope = await getStaffSectionScope(this.prisma, tenantId, user);
    if (!scope.unrestricted) {
      const allowed = Array.from(scope.viewSectionIds);
      if (sessionWhere.sectionId) {
        if (!scope.viewSectionIds.has(sessionWhere.sectionId)) return [];
      } else {
        if (allowed.length === 0) return [];
        sessionWhere.sectionId = { in: allowed };
      }
    }
    if (query.subjectId && query.subjectId !== 'ALL') sessionWhere.subjectId = query.subjectId;
    if (query.date) {
      const start = new Date(`${query.date}T00:00:00.000Z`);
      const end = new Date(`${query.date}T23:59:59.999Z`);
      if (!Number.isNaN(start.getTime())) {
        sessionWhere.sessionDate = { gte: start, lte: end };
      }
    }

    return this.prisma.periodAttendance.findMany({
      where: {
        tenantId,
        ...(query.studentId ? { studentId: query.studentId } : {}),
        ...(Object.keys(sessionWhere).length > 0 ? { session: sessionWhere } : {}),
      },
      include: {
        student: {
          select: { id: true, rollNumber: true, firstName: true, lastName: true, sectionId: true },
        },
        session: {
          select: {
            id: true,
            sessionDate: true,
            periodNumber: true,
            topicTaught: true,
            sectionId: true,
            subjectId: true,
            subject: { select: { id: true, code: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 300,
    });
  }

  async correctPeriodAttendance(tenantId: string, id: string, dto: any, user: any) {
    const reason = String(dto?.reason || dto?.correctionReason || '').trim();
    if (!reason) {
      throw new BadRequestException('A correction reason is required.');
    }
    const nextStatus = String(dto?.status || '').toUpperCase();
    if (!VALID_PERIOD_STATUSES.includes(nextStatus)) {
      throw new BadRequestException(`Invalid status "${dto?.status}". Allowed: ${VALID_PERIOD_STATUSES.join(', ')}.`);
    }

    const existing = await this.prisma.periodAttendance.findFirst({
      where: { id, tenantId },
      include: {
        student: { select: { rollNumber: true, firstName: true, lastName: true } },
        session: { select: { subject: { select: { code: true } }, periodNumber: true, sessionDate: true, sectionId: true } },
      },
    });
    if (!existing) throw new NotFoundException('Period attendance record not found.');

    // Class teachers may correct their own section, HODs any section in their department.
    const scope = await getStaffSectionScope(this.prisma, tenantId, user);
    if (!scope.unrestricted) {
      const sectionId = existing.session?.sectionId || '';
      if (!sectionId || !scope.correctSectionIds.has(sectionId)) {
        throw new ForbiddenException('Only the class teacher of this section or the HOD can correct this attendance.');
      }
    }

    const updated = await this.prisma.periodAttendance.update({
      where: { id },
      data: {
        status: nextStatus,
        correctedBy: user?.id || null,
        correctedAt: new Date(),
        correctionReason: reason,
        remarks: `Corrected: ${reason}`.slice(0, 255),
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Attendance',
      subModule: 'Period Correction',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `${existing.student?.rollNumber || existing.studentId} (${existing.session?.subject?.code || ''} P${existing.session?.periodNumber || ''}): ${reason}`,
      oldValue: existing.status,
      newValue: nextStatus,
      performedBy: user?.name || user?.email || 'Admin',
    });

    return updated;
  }

  async markOnDuty(tenantId: string, dto: any, user: any) {
    const studentIds: string[] = Array.isArray(dto?.studentIds)
      ? dto.studentIds.filter(Boolean).map(String)
      : dto?.studentId
        ? [String(dto.studentId)]
        : [];
    if (studentIds.length === 0) {
      throw new BadRequestException('At least one studentId is required.');
    }
    const reason = String(dto?.reason || '').trim();
    if (!reason) {
      throw new BadRequestException('On-duty reason is required.');
    }
    if (!dto?.fromDate || !dto?.toDate) {
      throw new BadRequestException('fromDate and toDate are required.');
    }
    const from = new Date(dto.fromDate);
    const to = new Date(dto.toDate);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
      throw new BadRequestException('Invalid date range.');
    }
    const rangeStart = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), 0, 0, 0, 0));
    const rangeEnd = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate(), 23, 59, 59, 999));

    const sessionWhere: any = {
      sessionDate: { gte: rangeStart, lte: rangeEnd },
      ...(dto?.subjectId ? { subjectId: String(dto.subjectId) } : {}),
    };

    const result = await this.prisma.periodAttendance.updateMany({
      where: {
        tenantId,
        studentId: { in: studentIds },
        status: { in: ['ABSENT', 'ON_LEAVE'] },
        session: sessionWhere,
      },
      data: {
        status: 'ON_DUTY',
        remarks: `On-Duty: ${reason}`.slice(0, 255),
        correctedBy: user?.id || null,
        correctedAt: new Date(),
        correctionReason: `On-Duty: ${reason}`,
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Attendance',
      subModule: 'On-Duty',
      action: 'UPDATE',
      recordId: `${studentIds.length}-students`,
      recordLabel: `Marked ON_DUTY (${result.count} period rows) for ${studentIds.length} student(s): ${reason}`,
      newValue: `${dto.fromDate}..${dto.toDate}`,
      performedBy: user?.name || user?.email || 'Admin',
    });

    return { updatedCount: result.count, studentCount: studentIds.length };
  }

  async getShortageReport(tenantId: string, query: { sectionId?: string; subjectId?: string }) {
    const rules = await getAttendanceRules(this.prisma, tenantId);
    const studentWhere: any = { tenantId, status: { in: ['Active', 'active'] } };
    if (query.sectionId && query.sectionId !== 'ALL') {
      studentWhere.sectionId = query.sectionId;
    }

    const students = await this.prisma.studentProfile.findMany({
      where: studentWhere,
      select: {
        id: true,
        rollNumber: true,
        firstName: true,
        lastName: true,
        section: { select: { id: true, name: true } },
      },
      orderBy: [{ rollNumber: 'asc' }],
    });

    const attMap = await getAttendanceForStudents(
      this.prisma,
      tenantId,
      students.map((s) => s.id),
      {
        subjectId: query.subjectId && query.subjectId !== 'ALL' ? query.subjectId : undefined,
        allowNoActiveYear: true,
      },
    );

    let setupIssue: 'NO_ACTIVE_ACADEMIC_YEAR' | null = null;
    const items: any[] = [];
    for (const s of students) {
      const att = attMap.get(s.id);
      if (!att) continue;
      if (att.setupIssue && !setupIssue) setupIssue = att.setupIssue;
      for (const sub of att.subjects) {
        if (sub.classesHeld > 0 && (sub.shortage || sub.condoned || sub.condonationLapsed)) {
          items.push({
            studentId: s.id,
            rollNumber: s.rollNumber,
            studentName: `${s.firstName} ${s.lastName || ''}`.trim(),
            sectionId: s.section?.id || null,
            sectionName: s.section?.name || '—',
            subjectId: sub.subjectId,
            subjectCode: sub.subjectCode,
            subjectName: sub.subjectName,
            classesHeld: sub.classesHeld,
            present: sub.present,
            onDutyCredited: sub.onDutyCredited,
            percentage: sub.percentage,
            shortage: sub.shortage,
            condonable: sub.condonable,
            condoned: sub.condoned,
            condonationLapsed: sub.condonationLapsed,
            academicYear: att.academicYear,
            semester: att.semester,
          });
        }
      }
    }

    items.sort((a, b) => a.percentage - b.percentage);
    return { rules, setupIssue, totalStudentsChecked: students.length, items };
  }

  async approveCondonation(tenantId: string, dto: any, user: any) {
    const studentId = String(dto?.studentId || '').trim();
    const subjectId = String(dto?.subjectId || '').trim();
    const reason = String(dto?.reason || '').trim();
    if (!studentId || !subjectId || !reason) {
      throw new BadRequestException('studentId, subjectId, and reason are required.');
    }

    const att = await getStudentAttendance(this.prisma, tenantId, studentId, { subjectId });
    const sub = att.subjects.find((s) => s.subjectId === subjectId);
    if (!sub || sub.classesHeld === 0) {
      throw new BadRequestException('No period attendance recorded for this student and subject.');
    }
    if (sub.percentage >= att.rules.attendanceThresholdPct) {
      throw new BadRequestException(
        `Student attendance (${sub.percentage}%) is already at or above ${att.rules.attendanceThresholdPct}%.`,
      );
    }
    if (sub.percentage < att.rules.condonationMinPct) {
      throw new BadRequestException(
        `Student attendance (${sub.percentage}%) is below the condonation minimum (${att.rules.condonationMinPct}%).`,
      );
    }

    const saved = await this.prisma.attendanceCondonation.upsert({
      where: {
        tenantId_studentId_subjectId_academicYear_semester: {
          tenantId,
          studentId,
          subjectId,
          academicYear: att.academicYear,
          semester: att.semester,
        },
      },
      update: {
        pctAtApproval: sub.percentage,
        reason,
        evidenceFileId: dto?.evidenceFileId || null,
        approvedByUserId: user?.id,
        approvedAt: new Date(),
      },
      create: {
        tenantId,
        studentId,
        subjectId,
        academicYear: att.academicYear,
        semester: att.semester,
        pctAtApproval: sub.percentage,
        reason,
        evidenceFileId: dto?.evidenceFileId || null,
        approvedByUserId: user?.id,
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Attendance',
      subModule: 'Condonation',
      action: 'CREATE',
      recordId: saved.id,
      recordLabel: `Condoned ${sub.subjectCode || subjectId} at ${sub.percentage}%: ${reason}`,
      newValue: `${sub.percentage}%`,
      performedBy: user?.name || user?.email || 'Admin',
    });

    return saved;
  }

  async getDashboardSummary(tenantId: string, dateStr?: string) {
    const targetDate = dateStr ? new Date(dateStr) : new Date();
    const dayStart = new Date(Date.UTC(targetDate.getUTCFullYear(), targetDate.getUTCMonth(), targetDate.getUTCDate(), 0, 0, 0, 0));
    const dayEnd = new Date(Date.UTC(targetDate.getUTCFullYear(), targetDate.getUTCMonth(), targetDate.getUTCDate(), 23, 59, 59, 999));

    const [totalStudents, totalStaff, todayPeriodAtt, allPeriodAtt, todayStaffRecords, allStaffRecords] = await Promise.all([
      this.prisma.studentProfile.count({ where: { tenantId, status: { in: ['Active', 'active'] } } }),
      this.prisma.staffProfile.count({ where: { tenantId, status: { in: ['active', 'Active'] } } }),
      this.prisma.periodAttendance.findMany({
        where: { tenantId, session: { sessionDate: { gte: dayStart, lte: dayEnd } } },
        select: { status: true },
      }),
      this.prisma.periodAttendance.findMany({
        where: { tenantId },
        select: { status: true },
        take: 5000,
      }),
      this.prisma.attendanceRecord.findMany({
        where: { tenantId, entityType: { equals: 'staff', mode: 'insensitive' }, date: dayStart },
        select: { status: true },
      }),
      this.prisma.attendanceRecord.findMany({
        where: { tenantId, entityType: { equals: 'staff', mode: 'insensitive' } },
        select: { status: true },
        take: 2000,
      }),
    ]);

    const studentRows = todayPeriodAtt.length > 0 ? todayPeriodAtt : allPeriodAtt;
    const studentPresent = studentRows.filter((r) => ['PRESENT', 'LATE', 'ON_DUTY'].includes(String(r.status).toUpperCase())).length;
    const studentLate = studentRows.filter((r) => String(r.status).toUpperCase() === 'LATE').length;
    const studentAbsent = studentRows.length - studentPresent;

    const staffRows = todayStaffRecords.length > 0 ? todayStaffRecords : allStaffRecords;
    const staffPresent = staffRows.filter((r) => String(r.status).toUpperCase() === 'PRESENT').length;
    const staffAbsent = staffRows.filter((r) => String(r.status).toUpperCase() === 'ABSENT').length;
    const staffLate = staffRows.filter((r) => String(r.status).toUpperCase() === 'LATE').length;

    const attendanceRate = studentRows.length > 0 ? Math.round((studentPresent / studentRows.length) * 100) : 0;

    return {
      date: dayStart.toISOString().split('T')[0],
      totalRecords: studentRows.length + staffRows.length,
      presentCount: studentPresent + staffPresent,
      absentCount: studentAbsent + staffAbsent,
      lateCount: studentLate + staffLate,
      attendanceRate,
      students: {
        total: totalStudents,
        marked: studentRows.length,
        present: studentPresent,
        absent: studentAbsent,
        late: studentLate,
        percentage: attendanceRate,
      },
      staff: {
        total: totalStaff,
        marked: staffRows.length,
        present: staffPresent,
        absent: staffAbsent,
        late: staffLate,
        percentage: staffRows.length > 0 ? Math.round((staffPresent / staffRows.length) * 100) : 0,
      },
    };
  }
}
