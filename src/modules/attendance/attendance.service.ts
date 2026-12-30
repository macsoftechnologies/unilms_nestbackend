import { ForbiddenException, Injectable, BadRequestException, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import * as crypto from 'crypto';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getAttendanceRules, getStudentAttendance, getAttendanceForStudents } from '../../common/helpers/attendance-calc.helper';

import { getStaffSectionScope } from '../../common/helpers/staff-section-scope.helper';
import {
  ListQuery,
  parsePaging,
  isPagedRequest,
  pagedResult,
} from '../../common/helpers/paging.helper';
import { istDateRangeBounds } from '../../common/helpers/export.helper';

const VALID_PERIOD_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'ON_LEAVE', 'ON_DUTY'];

@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  private buildAttendanceWhere(
    tenantId: string,
    query?: ListQuery & { date?: string; entityType?: string; sectionId?: string; studentId?: string; staffId?: string },
  ) {
    const where: any = { tenantId };

    if (query?.date) {
      const d = new Date(query.date);
      d.setHours(0, 0, 0, 0);
      where.date = d;
    } else {
      const attDateBounds = istDateRangeBounds(query?.from, query?.to);
      if (attDateBounds) where.date = attDateBounds;
    }
    if (query?.entityType && query.entityType !== 'ALL') {
      where.entityType = { equals: query.entityType, mode: 'insensitive' };
    }
    if (query?.sectionId && query.sectionId !== 'ALL') {
      where.sectionId = query.sectionId;
    }
    if (query?.status && query.status !== 'ALL') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    if (query?.studentId) {
      where.studentId = query.studentId;
    }
    if (query?.staffId) {
      where.staffId = query.staffId;
    }
    const studentFilter: any = {};
    if (query?.programId && query.programId !== 'ALL') studentFilter.programId = query.programId;
    if (query?.cohortId && query.cohortId !== 'ALL') studentFilter.cohortId = query.cohortId;
    if (Object.keys(studentFilter).length > 0) {
      where.student = studentFilter;
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
        { staff: { employeeCode: { contains: searchTerm, mode: 'insensitive' } } },
        { staff: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async findAll(
    tenantId: string,
    query?: ListQuery & { date?: string; entityType?: string; sectionId?: string; studentId?: string; staffId?: string },
    user?: any,
  ) {
    const where = this.buildAttendanceWhere(tenantId, query);
    let allowedSectionIds: string[] | null = null;
    if (user) {
      const isFacultyBase = String(user?.baseRole || user?.role || '').toUpperCase() === 'FACULTY';
      const scopeUser = isFacultyBase ? { ...user, actingAsAdmin: false } : user;
      const scope = await getStaffSectionScope(this.prisma, tenantId, scopeUser);
      if (!scope.unrestricted) {
        allowedSectionIds = Array.from(scope.viewSectionIds);
        if (
          allowedSectionIds.length === 0 ||
          (query?.sectionId && query.sectionId !== 'ALL' && !allowedSectionIds.includes(query.sectionId))
        ) {
          return isPagedRequest(query) ? pagedResult([], 0, 1, Number(query?.pageSize || 25)) : [];
        }
        where.sectionId = query?.sectionId && query.sectionId !== 'ALL'
          ? query.sectionId
          : { in: allowedSectionIds };
      }
    }
    const include = {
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
    };

    if (!isPagedRequest(query)) {
      return this.prisma.attendanceRecord.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include,
      });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['date', 'createdAt', 'status'],
      'date:desc',
    );
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;

    let [items, total, statusGroups] = await Promise.all([
      this.prisma.attendanceRecord.findMany({ where, skip, take, orderBy, include }),
      this.prisma.attendanceRecord.count({ where }),
      wantCounts
        ? this.prisma.attendanceRecord.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } })
        : Promise.resolve(null),
    ]);

    if (total === 0 && String(query?.entityType || '').toLowerCase() !== 'staff') {
      const pSessionWhere: any = { tenantId };
      if (query?.date) {
        const b = istDateRangeBounds(query.date, query.date);
        if (b) pSessionWhere.sessionDate = b;
      } else {
        const b = istDateRangeBounds(query?.from, query?.to);
        if (b) pSessionWhere.sessionDate = b;
      }
      if (allowedSectionIds) {
        pSessionWhere.sectionId = query?.sectionId && query.sectionId !== 'ALL'
          ? query.sectionId
          : { in: allowedSectionIds };
      } else if (query?.sectionId && query.sectionId !== 'ALL') {
        pSessionWhere.sectionId = query.sectionId;
      }
      const pWhere: any = { tenantId, session: pSessionWhere };
      if (query?.status && query.status !== 'ALL') pWhere.status = { equals: query.status, mode: 'insensitive' };
      if (query?.studentId) pWhere.studentId = query.studentId;
      const stuFilter: any = {};
      if (query?.programId && query.programId !== 'ALL') stuFilter.programId = query.programId;
      if (query?.cohortId && query.cohortId !== 'ALL') stuFilter.cohortId = query.cohortId;
      if (Object.keys(stuFilter).length > 0) pWhere.student = stuFilter;
      const searchTerm = String(query?.search || '').trim();
      if (searchTerm) {
        pWhere.student = {
          ...(pWhere.student || {}),
          OR: [
            { rollNumber: { contains: searchTerm, mode: 'insensitive' } },
            { firstName: { contains: searchTerm, mode: 'insensitive' } },
            { lastName: { contains: searchTerm, mode: 'insensitive' } },
          ],
        };
      }
      const pCountsWhere = { ...pWhere };
      delete pCountsWhere.status;
      const [pRows, pTotal, pGroups] = await Promise.all([
        this.prisma.periodAttendance.findMany({
          where: pWhere,
          skip,
          take,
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
            session: {
              select: {
                sessionDate: true,
                subject: { select: { id: true, name: true, code: true } },
                section: { select: { id: true, name: true } },
              },
            },
          },
        }),
        this.prisma.periodAttendance.count({ where: pWhere }),
        wantCounts
          ? this.prisma.periodAttendance.groupBy({ by: ['status'], where: pCountsWhere, _count: { _all: true } })
          : Promise.resolve(null),
      ]);
      if (pTotal > 0) {
        items = pRows.map((r: any) => ({
          id: r.id,
          date: r.session?.sessionDate ? new Date(r.session.sessionDate).toISOString() : r.createdAt?.toISOString(),
          status: r.status,
          student: r.student,
          staff: null,
          subject: r.session?.subject || null,
          section: r.session?.section || null,
        })) as any;
        total = pTotal;
        statusGroups = pGroups as any;
      }
    }

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'PRESENT')] = row._count?._all ?? 0;
      }
    }

    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportRecords(tenantId: string, query?: ListQuery) {
    const where = this.buildAttendanceWhere(tenantId, query);
    return this.prisma.attendanceRecord.findMany({
      where,
      take: 50_001,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      include: {
        student: { select: { rollNumber: true, firstName: true, lastName: true } },
        staff: { select: { employeeCode: true, firstName: true, lastName: true } },
        subject: { select: { code: true, name: true } },
        section: { select: { name: true } },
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
        session: { select: { subject: { select: { code: true } }, periodNumber: true, sessionDate: true, sectionId: true, staffId: true } },
      },
    });
    if (!existing) throw new NotFoundException('Period attendance record not found.');

    // Class teachers may correct their own section, HODs any section in their department.
    const scope = await getStaffSectionScope(this.prisma, tenantId, user);
    if (!scope.unrestricted) {
      const sectionId = existing.session?.sectionId || '';
      let allowed = Boolean(sectionId) && scope.correctSectionIds.has(sectionId);
      // The teacher who took the class may also correct it on the same day (India time).
      if (!allowed && existing.session?.staffId) {
        const userId = user?.id || user?.userId || user?.sub;
        const me = userId
          ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } })
          : null;
        const istDay = (d: Date) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
        const sameDay = existing.session.sessionDate && istDay(new Date(existing.session.sessionDate)) === istDay(new Date());
        allowed = Boolean(me && me.id === existing.session.staffId && sameDay);
      }
      if (!allowed) {
        throw new ForbiddenException('Only the class teacher of this section, the HOD, or the teacher who took the class (on the same day) can correct this attendance.');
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

    // Keep the session's present count in step with the corrected rows.
    if (existing.sessionId) {
      const present = await this.prisma.periodAttendance.count({
        where: { tenantId, sessionId: existing.sessionId, status: { in: ['PRESENT', 'LATE', 'ON_DUTY'] } },
      });
      await this.prisma.classSession.update({ where: { id: existing.sessionId }, data: { presentStudents: present } }).catch(() => undefined);
    }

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

  // ------------------------------------------------------------------
  // F08-10: class teacher / HOD recommends condonation; the admin decides.
  // Stored per college as a platform setting list (no table change).
  // ------------------------------------------------------------------
  private condonationRecKey(tenantId: string) {
    return `${tenantId}:condonation_recommendations`;
  }

  private async readCondonationRecs(tenantId: string): Promise<any[]> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: this.condonationRecKey(tenantId) } }).catch(() => null);
    return Array.isArray(row?.value) ? (row!.value as any[]) : [];
  }

  private async writeCondonationRecs(tenantId: string, list: any[]) {
    const key = this.condonationRecKey(tenantId);
    await this.prisma.platformSetting.upsert({ where: { key }, update: { value: list as any }, create: { key, value: list as any } });
  }

  async recommendCondonation(tenantId: string, dto: any, user: any) {
    const studentId = String(dto?.studentId || '').trim();
    const reason = String(dto?.reason || '').trim();
    if (!studentId || !reason) throw new BadRequestException('Student and reason are required.');
    if (reason.length > 1000) throw new BadRequestException('Keep the reason under 1000 characters.');

    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: { id: true, rollNumber: true, firstName: true, lastName: true, sectionId: true, program: { select: { departmentId: true } } },
    });
    if (!student) throw new NotFoundException('Student not found.');

    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const isAdmin = role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN' || Boolean(user?.isOrgAdmin);
    let byStaffId: string | null = null;
    if (!isAdmin) {
      const userId = user?.id || user?.userId || user?.sub;
      const staff = userId ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } }) : null;
      if (!staff) throw new ForbiddenException('Only the class teacher, HOD or admin can recommend condonation.');
      byStaffId = staff.id;
      const [ct, hod] = await Promise.all([
        student.sectionId
          ? this.prisma.sectionClassTeacher.findFirst({ where: { tenantId, staffId: staff.id, sectionId: student.sectionId, toDate: null }, select: { id: true } })
          : Promise.resolve(null),
        student.program?.departmentId
          ? this.prisma.department.findFirst({ where: { tenantId, id: student.program.departmentId, headStaffId: staff.id }, select: { id: true } })
          : Promise.resolve(null),
      ]);
      if (!ct && !hod) throw new ForbiddenException('Only the class teacher of this section, the HOD or an admin can recommend condonation.');
    }

    const att = await getStudentAttendance(this.prisma, tenantId, studentId, {});
    const list = await this.readCondonationRecs(tenantId);
    const existing = list.find((r) => r.studentId === studentId && r.status === 'PENDING');
    const entry = {
      id: existing?.id || crypto.randomUUID(),
      studentId,
      rollNumber: student.rollNumber,
      studentName: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
      overallPct: (att as any)?.overall?.percentage ?? null,
      reason,
      by: user?.name || user?.email || 'Staff',
      byStaffId,
      at: new Date().toISOString(),
      academicYear: (att as any)?.academicYear || null,
      semester: (att as any)?.semester || null,
      status: 'PENDING',
    };
    const next = existing ? list.map((r) => (r.id === existing.id ? entry : r)) : [entry, ...list];
    await this.writeCondonationRecs(tenantId, next.slice(0, 500));
    await this.auditService?.log({
      tenantId,
      module: 'Attendance',
      subModule: 'Condonation',
      action: 'CREATE',
      recordId: entry.id,
      recordLabel: `Condonation recommended for ${student.rollNumber}: ${reason}`,
      performedBy: entry.by,
    });
    return entry;
  }

  async listCondonationRecommendations(tenantId: string, query: { status?: string; studentId?: string } = {}, user?: any) {
    let list = await this.readCondonationRecs(tenantId);
    // Privacy: admin sees all; an HOD sees their department's students; other staff see only what they sent.
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const staffDesk = role === 'STAFF' && String(user?.role || '').toUpperCase() === 'CAMPUS_ADMIN' && Boolean(user?.actingAsAdmin);
    const isAdmin = !user || role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin) || staffDesk;
    if (!isAdmin) {
      const userId = user?.id || user?.userId || user?.sub || null;
      const staff = userId
        ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } })
        : null;
      if (!staff) return [];
      const hodDepts = await this.prisma.department.findMany({ where: { tenantId, headStaffId: staff.id }, select: { id: true } });
      let deptStudentIds = new Set<string>();
      if (hodDepts.length > 0) {
        const ids = Array.from(new Set(list.map((r) => r.studentId).filter(Boolean)));
        const rows = ids.length
          ? await this.prisma.studentProfile.findMany({
              where: { tenantId, id: { in: ids }, program: { departmentId: { in: hodDepts.map((d) => d.id) } } },
              select: { id: true },
            })
          : [];
        deptStudentIds = new Set(rows.map((r) => r.id));
      }
      list = list.filter((r) => r.byStaffId === staff.id || deptStudentIds.has(r.studentId));
    }
    return list.filter((r) =>
      (!query.status || query.status === 'ALL' || r.status === String(query.status).toUpperCase()) &&
      (!query.studentId || r.studentId === query.studentId),
    );
  }

  async decideCondonationRecommendation(tenantId: string, id: string, status: string, user: any) {
    const next = String(status || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(next)) throw new BadRequestException('Status must be APPROVED or REJECTED.');
    const list = await this.readCondonationRecs(tenantId);
    const rec = list.find((r) => r.id === id);
    if (!rec) throw new NotFoundException('Recommendation not found.');
    rec.status = next;
    rec.decidedBy = user?.name || user?.email || 'Admin';
    rec.decidedAt = new Date().toISOString();
    await this.writeCondonationRecs(tenantId, list);
    return rec;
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

    // A pending recommendation for this student is now approved.
    try {
      const recs = await this.readCondonationRecs(tenantId);
      let changed = false;
      for (const r of recs) {
        if (r.studentId === studentId && r.status === 'PENDING') {
          r.status = 'APPROVED';
          r.decidedBy = user?.name || user?.email || 'Admin';
          r.decidedAt = new Date().toISOString();
          changed = true;
        }
      }
      if (changed) await this.writeCondonationRecs(tenantId, recs);
    } catch {
      // Recommendation status is informational.
    }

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
