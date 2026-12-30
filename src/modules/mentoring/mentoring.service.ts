import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { getStudentAttendance } from '../../common/helpers/attendance-calc.helper';
import { getStaffSectionScope } from '../../common/helpers/staff-section-scope.helper';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';

const ALLOWED_MODES = new Set(['ONE_TO_ONE', 'GROUP']);
const ALLOWED_CONCERNS = new Set(['ACADEMIC', 'ATTENDANCE', 'PERSONAL', 'CAREER', 'FEES']);

@Injectable()
export class MentoringService {
  constructor(private readonly prisma: PrismaService) {}

  private isAdminUser(user: any): boolean {
    const baseRole = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const effectiveRole = String(user?.role || '').toUpperCase().replace(/-/g, '_');
    return (
      baseRole === 'SUPER_ADMIN' ||
      baseRole === 'CAMPUS_ADMIN' ||
      Boolean(user?.isOrgAdmin) ||
      Boolean(user?.actingAsAdmin) ||
      (effectiveRole === 'CAMPUS_ADMIN' && baseRole === 'STAFF')
    );
  }

  private async resolveStaffForUser(tenantId: string, user: any) {
    const userId = user?.id || user?.userId || user?.sub;
    if (!userId) return null;
    return this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { id: true, firstName: true, lastName: true, employeeCode: true, departmentId: true },
    });
  }

  private async resolveHodDeptId(tenantId: string, staffId: string | null): Promise<string | null> {
    if (!staffId) return null;
    const dept = await this.prisma.department.findFirst({
      where: { tenantId, headStaffId: staffId },
      select: { id: true },
    });
    return dept?.id || null;
  }

  async getAssignments(tenantId: string, query: any, user: any) {
    const { cohortId, sectionId, staffId, unassignedOnly, search } = query || {};
    const isAdmin = this.isAdminUser(user);
    const staff = await this.resolveStaffForUser(tenantId, user);
    const hodDeptId = isAdmin ? null : await this.resolveHodDeptId(tenantId, staff?.id || null);

    if (!isAdmin && !hodDeptId) {
      // Non-HOD non-admin staff can only see their own assignments if any
      if (!staff) return { items: [], total: 0, summary: { totalStudents: 0, assigned: 0, unassigned: 0 }, mentors: [] };
    }

    const studentWhere: any = {
      tenantId,
      status: 'Active',
    };
    if (cohortId) studentWhere.cohortId = String(cohortId);
    if (sectionId) studentWhere.sectionId = String(sectionId);
    if (hodDeptId) {
      studentWhere.program = { departmentId: hodDeptId };
    }
    if (!isAdmin && !hodDeptId && staff) {
      studentWhere.mentorAssignments = { some: { staffId: staff.id, toDate: null } };
    } else if (staffId) {
      studentWhere.mentorAssignments = { some: { staffId: String(staffId), toDate: null } };
    } else if (String(unassignedOnly) === 'true') {
      studentWhere.mentorAssignments = { none: { toDate: null } };
    }

    if (search && String(search).trim()) {
      const q = String(search).trim();
      studentWhere.OR = [
        { rollNumber: { contains: q, mode: 'insensitive' } },
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
      ];
    }

    const mentorListWhere: any = { tenantId, status: 'active' };
    if (hodDeptId) mentorListWhere.departmentId = hodDeptId;

    const [mentors, allScopeStudents] = await Promise.all([
      this.prisma.staffProfile.findMany({
        where: mentorListWhere,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          employeeCode: true,
          designation: true,
          departmentId: true,
          phone: true,
          email: true,
          _count: {
            select: {
              mentorAssignments: { where: { toDate: null } },
            },
          },
        },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      }),
      this.prisma.studentProfile.findMany({
        where: {
          tenantId,
          status: 'Active',
          ...(cohortId ? { cohortId: String(cohortId) } : {}),
          ...(sectionId ? { sectionId: String(sectionId) } : {}),
          ...(hodDeptId ? { program: { departmentId: hodDeptId } } : {}),
        },
        select: {
          id: true,
          mentorAssignments: {
            where: { toDate: null },
            select: { id: true },
          },
        },
      }),
    ]);

    const summary = {
      totalStudents: allScopeStudents.length,
      assigned: allScopeStudents.filter((s) => s.mentorAssignments.length > 0).length,
      unassigned: allScopeStudents.filter((s) => s.mentorAssignments.length === 0).length,
    };

    const paged = isPagedRequest(query);
    const { page, pageSize, skip, take } = parsePaging(query, ['rollNumber'], 'rollNumber:asc');

    const [students, total] = await Promise.all([
      this.prisma.studentProfile.findMany({
        where: studentWhere,
        include: {
          program: { select: { id: true, name: true, code: true } },
          cohort: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } },
          mentorAssignments: {
            where: { toDate: null },
            include: {
              staff: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  employeeCode: true,
                  designation: true,
                  phone: true,
                },
              },
            },
            take: 1,
          },
        },
        orderBy: { rollNumber: 'asc' },
        ...(paged ? { skip, take } : {}),
      }),
      this.prisma.studentProfile.count({ where: studentWhere }),
    ]);

    const rows = students.map((s) => {
      const open = s.mentorAssignments[0] || null;
      return {
        studentId: s.id,
        rollNumber: s.rollNumber,
        studentName: `${s.firstName} ${s.lastName || ''}`.trim(),
        semester: s.currentSemester,
        program: s.program,
        cohort: s.cohort,
        section: s.section,
        assignmentId: open?.id || null,
        fromDate: open?.fromDate || null,
        mentor: open?.staff
          ? {
              id: open.staff.id,
              name: `${open.staff.firstName} ${open.staff.lastName || ''}`.trim(),
              employeeCode: open.staff.employeeCode,
              designation: open.staff.designation,
              phone: open.staff.phone,
            }
          : null,
      };
    });

    const mentorOptions = mentors.map((m) => ({
      id: m.id,
      name: `${m.firstName} ${m.lastName || ''}`.trim(),
      employeeCode: m.employeeCode,
      designation: m.designation,
      phone: m.phone,
      activeMentees: m._count.mentorAssignments,
    }));

    if (paged) {
      return {
        ...pagedResult(rows, total, page, pageSize),
        summary,
        mentors: mentorOptions,
      };
    }

    return {
      items: rows,
      total,
      summary,
      mentors: mentorOptions,
    };
  }

  async bulkAssign(tenantId: string, body: any, user: any) {
    const isAdmin = this.isAdminUser(user);
    const staff = await this.resolveStaffForUser(tenantId, user);
    const hodDeptId = isAdmin ? null : await this.resolveHodDeptId(tenantId, staff?.id || null);

    if (!isAdmin && !hodDeptId) {
      throw new ForbiddenException('Only an Admin or Head of Department can assign mentors.');
    }

    const explicitAssignments: Array<{ studentId: string; staffId: string }> = Array.isArray(body?.assignments)
      ? body.assignments
      : [];

    if (explicitAssignments.length > 0) {
      const studentIds = Array.from(new Set(explicitAssignments.map((a) => String(a.studentId))));
      const staffIds = Array.from(new Set(explicitAssignments.map((a) => String(a.staffId))));

      const [validStudents, validStaff] = await Promise.all([
        this.prisma.studentProfile.findMany({
          where: {
            id: { in: studentIds },
            tenantId,
            ...(hodDeptId ? { program: { departmentId: hodDeptId } } : {}),
          },
          select: { id: true },
        }),
        this.prisma.staffProfile.findMany({
          where: { id: { in: staffIds }, tenantId, status: 'active' },
          select: { id: true },
        }),
      ]);

      if (validStudents.length !== studentIds.length) {
        throw new BadRequestException('One or more selected students are not in your scope.');
      }
      if (validStaff.length !== staffIds.length) {
        throw new BadRequestException('One or more selected mentors are invalid or inactive.');
      }

      const now = new Date();
      await this.prisma.$transaction(async (tx) => {
        await tx.mentorAssignment.updateMany({
          where: { tenantId, studentId: { in: studentIds }, toDate: null },
          data: { toDate: now },
        });
        await tx.mentorAssignment.createMany({
          data: explicitAssignments.map((a) => ({
            tenantId,
            studentId: String(a.studentId),
            staffId: String(a.staffId),
            fromDate: now,
          })),
        });
      });

      return { assignedCount: explicitAssignments.length };
    }

    // Bulk distribute by cohort/section + staffIds
    const cohortId = body?.cohortId ? String(body.cohortId) : undefined;
    const sectionId = body?.sectionId ? String(body.sectionId) : undefined;
    const staffIds: string[] = Array.isArray(body?.staffIds)
      ? body.staffIds.map((id: any) => String(id)).filter(Boolean)
      : [];
    const studentsPerMentor = body?.studentsPerMentor ? Number(body.studentsPerMentor) : null;
    const onlyUnassigned = Boolean(body?.onlyUnassigned);

    if (!cohortId && !sectionId) {
      throw new BadRequestException('Select a batch or section to bulk assign mentors.');
    }
    if (staffIds.length === 0) {
      throw new BadRequestException('Select at least one faculty mentor.');
    }
    if (studentsPerMentor !== null && (!Number.isFinite(studentsPerMentor) || studentsPerMentor < 1)) {
      throw new BadRequestException('Students per mentor must be a positive number.');
    }

    const validStaff = await this.prisma.staffProfile.findMany({
      where: { id: { in: staffIds }, tenantId, status: 'active' },
      select: { id: true },
    });
    if (validStaff.length !== staffIds.length) {
      throw new BadRequestException('One or more selected mentors are invalid or inactive.');
    }

    const students = await this.prisma.studentProfile.findMany({
      where: {
        tenantId,
        status: 'Active',
        ...(cohortId ? { cohortId } : {}),
        ...(sectionId ? { sectionId } : {}),
        ...(hodDeptId ? { program: { departmentId: hodDeptId } } : {}),
        ...(onlyUnassigned ? { mentorAssignments: { none: { toDate: null } } } : {}),
      },
      select: { id: true },
      orderBy: { rollNumber: 'asc' },
    });

    if (students.length === 0) {
      throw new BadRequestException('No matching active students found to assign.');
    }

    const pairs: Array<{ studentId: string; staffId: string }> = [];
    if (studentsPerMentor) {
      let sIdx = 0;
      for (const mId of staffIds) {
        for (let count = 0; count < studentsPerMentor && sIdx < students.length; count += 1) {
          pairs.push({ studentId: students[sIdx].id, staffId: mId });
          sIdx += 1;
        }
      }
      // If students remain after cap, distribute round-robin across selected mentors
      while (sIdx < students.length) {
        pairs.push({
          studentId: students[sIdx].id,
          staffId: staffIds[sIdx % staffIds.length],
        });
        sIdx += 1;
      }
    } else {
      const chunkSize = Math.ceil(students.length / staffIds.length);
      students.forEach((st, idx) => {
        const mentorIdx = Math.min(Math.floor(idx / chunkSize), staffIds.length - 1);
        pairs.push({ studentId: st.id, staffId: staffIds[mentorIdx] });
      });
    }

    const targetStudentIds = pairs.map((p) => p.studentId);
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      await tx.mentorAssignment.updateMany({
        where: { tenantId, studentId: { in: targetStudentIds }, toDate: null },
        data: { toDate: now },
      });
      await tx.mentorAssignment.createMany({
        data: pairs.map((p) => ({
          tenantId,
          studentId: p.studentId,
          staffId: p.staffId,
          fromDate: now,
        })),
      });
    });

    return {
      assignedCount: pairs.length,
      mentorCount: staffIds.length,
    };
  }

  async unassign(tenantId: string, assignmentId: string, user: any) {
    const isAdmin = this.isAdminUser(user);
    const staff = await this.resolveStaffForUser(tenantId, user);
    const hodDeptId = isAdmin ? null : await this.resolveHodDeptId(tenantId, staff?.id || null);

    if (!isAdmin && !hodDeptId) {
      throw new ForbiddenException('Only an Admin or Head of Department can remove mentor assignments.');
    }

    const existing = await this.prisma.mentorAssignment.findFirst({
      where: { id: assignmentId, tenantId, toDate: null },
      include: { student: { include: { program: { select: { departmentId: true } } } } },
    });
    if (!existing) {
      throw new NotFoundException('Active mentor assignment not found.');
    }
    if (hodDeptId && existing.student?.program?.departmentId !== hodDeptId) {
      throw new ForbiddenException('Cannot modify mentor assignments outside your department.');
    }

    await this.prisma.mentorAssignment.update({
      where: { id: existing.id },
      data: { toDate: new Date() },
    });

    return { unassigned: true };
  }

  private async buildMenteeMetrics(tenantId: string, studentIds: string[]) {
    if (studentIds.length === 0) return new Map<string, any>();

    const [backlogs, invoices, marks, meetings] = await Promise.all([
      this.prisma.examBacklog.groupBy({
        by: ['studentId'],
        where: { tenantId, studentId: { in: studentIds }, status: { not: 'Cleared' } },
        _count: { id: true },
      }),
      this.prisma.studentInvoice.findMany({
        where: { tenantId, studentId: { in: studentIds }, status: { not: 'PAID' } },
        select: { studentId: true, balanceAmount: true },
      }),
      this.prisma.examMark.findMany({
        where: { tenantId, studentId: { in: studentIds } },
        include: {
          schedule: {
            include: {
              exam: { select: { title: true } },
              subject: { select: { code: true, name: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.mentorMeeting.findMany({
        where: { tenantId, studentIds: { hasSome: studentIds } },
        orderBy: { date: 'desc' },
      }),
    ]);

    const backlogMap = new Map<string, number>();
    for (const b of backlogs) {
      backlogMap.set(b.studentId, b._count.id);
    }

    const feeDueMap = new Map<string, number>();
    for (const inv of invoices) {
      feeDueMap.set(inv.studentId, (feeDueMap.get(inv.studentId) || 0) + Number(inv.balanceAmount || 0));
    }

    const marksMap = new Map<string, any[]>();
    for (const m of marks as any[]) {
      const list = marksMap.get(m.studentId) || [];
      if (list.length < 4) {
        list.push({
          id: m.id,
          examName: m.schedule?.exam?.title || 'Exam',
          subjectCode: m.schedule?.subject?.code || '',
          subjectName: m.schedule?.subject?.name || '',
          marksObtained: Number(m.marksObtained ?? 0),
          maxMarks: Number(m.maxMarks ?? 100),
        });
        marksMap.set(m.studentId, list);
      }
    }

    const meetingStatsMap = new Map<
      string,
      { lastMeetingDate: Date | null; nextFollowUpOn: Date | null; concerns: Set<string>; meetingCount: number }
    >();
    const now = new Date();
    for (const mtg of meetings) {
      for (const sid of mtg.studentIds || []) {
        if (!studentIds.includes(sid)) continue;
        const curr = meetingStatsMap.get(sid) || {
          lastMeetingDate: null,
          nextFollowUpOn: null,
          concerns: new Set<string>(),
          meetingCount: 0,
        };
        curr.meetingCount += 1;
        if (!curr.lastMeetingDate || mtg.date > curr.lastMeetingDate) {
          curr.lastMeetingDate = mtg.date;
        }
        if (mtg.followUpOn && mtg.followUpOn >= now) {
          if (!curr.nextFollowUpOn || mtg.followUpOn < curr.nextFollowUpOn) {
            curr.nextFollowUpOn = mtg.followUpOn;
          }
        }
        for (const c of mtg.concerns || []) curr.concerns.add(c);
        meetingStatsMap.set(sid, curr);
      }
    }

    const attendanceEntries = await Promise.all(
      studentIds.map(async (sid) => {
        try {
          const att = await getStudentAttendance(this.prisma, tenantId, sid, { allowNoActiveYear: true });
          return [
            sid,
            {
              attendancePct: att.overall.classesHeld > 0 ? att.overall.percentage : null,
              thresholdPct: att.rules.attendanceThresholdPct,
            },
          ] as const;
        } catch {
          return [sid, { attendancePct: null, thresholdPct: 75 }] as const;
        }
      }),
    );
    const attMap = new Map(attendanceEntries);

    const result = new Map<string, any>();
    for (const sid of studentIds) {
      const att = attMap.get(sid) || { attendancePct: null, thresholdPct: 75 };
      const backlogsCount = backlogMap.get(sid) || 0;
      const feeDue = Math.round((feeDueMap.get(sid) || 0) * 100) / 100;
      const latestMarks = marksMap.get(sid) || [];
      const mtgStats = meetingStatsMap.get(sid);

      const riskReasons: string[] = [];
      if (att.attendancePct !== null && att.attendancePct < att.thresholdPct) {
        riskReasons.push(`Attendance ${att.attendancePct}% (< ${att.thresholdPct}%)`);
      }
      if (backlogsCount > 0) {
        riskReasons.push(`${backlogsCount} active backlog${backlogsCount > 1 ? 's' : ''}`);
      }
      if (feeDue > 0) {
        riskReasons.push(`Fee due ₹${feeDue.toLocaleString('en-IN')}`);
      }

      result.set(sid, {
        attendancePct: att.attendancePct,
        attendanceThresholdPct: att.thresholdPct,
        backlogsCount,
        feeDue,
        latestMarks,
        meetingCount: mtgStats?.meetingCount || 0,
        lastMeetingDate: mtgStats?.lastMeetingDate || null,
        nextFollowUpOn: mtgStats?.nextFollowUpOn || null,
        concerns: mtgStats ? Array.from(mtgStats.concerns) : [],
        isAtRisk: riskReasons.length > 0,
        riskReasons,
      });
    }
    return result;
  }

  async getMyMentees(tenantId: string, query: any, user: any) {
    const isAdmin = this.isAdminUser(user);
    const staff = await this.resolveStaffForUser(tenantId, user);
    const requestedStaffId = query?.staffId && isAdmin ? String(query.staffId) : staff?.id;

    if (!requestedStaffId) {
      return { items: [], staff: null, summary: { total: 0, atRisk: 0, meetingsLogged: 0 } };
    }

    const assignments = await this.prisma.mentorAssignment.findMany({
      where: {
        tenantId,
        staffId: requestedStaffId,
        toDate: null,
        student: { status: 'Active' },
      },
      include: {
        student: {
          include: {
            program: { select: { id: true, name: true, code: true } },
            cohort: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { student: { rollNumber: 'asc' } },
    });

    const studentIds = assignments.map((a) => a.studentId);
    const [metricsMap, meetingsCount] = await Promise.all([
      this.buildMenteeMetrics(tenantId, studentIds),
      this.prisma.mentorMeeting.count({ where: { tenantId, staffId: requestedStaffId } }),
    ]);

    const items = assignments.map((a) => {
      const m = metricsMap.get(a.studentId) || {};
      return {
        assignmentId: a.id,
        fromDate: a.fromDate,
        studentId: a.studentId,
        rollNumber: a.student.rollNumber,
        name: `${a.student.firstName} ${a.student.lastName || ''}`.trim(),
        email: a.student.email,
        phone: a.student.phone,
        semester: a.student.currentSemester,
        program: a.student.program,
        cohort: a.student.cohort,
        section: a.student.section,
        ...m,
      };
    });

    return {
      items,
      staff: staff
        ? { id: staff.id, name: `${staff.firstName} ${staff.lastName || ''}`.trim(), employeeCode: staff.employeeCode }
        : null,
      summary: {
        total: items.length,
        atRisk: items.filter((i) => i.isAtRisk).length,
        meetingsLogged: meetingsCount,
      },
    };
  }

  async getAtRiskMentees(tenantId: string, query: any, user: any) {
    const isAdmin = this.isAdminUser(user);
    const staff = await this.resolveStaffForUser(tenantId, user);
    const hodDeptId = isAdmin ? null : await this.resolveHodDeptId(tenantId, staff?.id || null);

    // For faculty (not admin/HOD), return their own at-risk mentees.
    // For HOD/Admin, return all mentored at-risk students in scope (or filter by staffId).
    const assignmentWhere: any = {
      tenantId,
      toDate: null,
      student: { status: 'Active' },
    };

    if (!isAdmin && !hodDeptId) {
      if (!staff) return { items: [], total: 0 };
      assignmentWhere.staffId = staff.id;
    } else if (hodDeptId) {
      assignmentWhere.student = { status: 'Active', program: { departmentId: hodDeptId } };
    } else if (query?.staffId) {
      assignmentWhere.staffId = String(query.staffId);
    }

    const assignments = await this.prisma.mentorAssignment.findMany({
      where: assignmentWhere,
      include: {
        staff: { select: { id: true, firstName: true, lastName: true, employeeCode: true } },
        student: {
          include: {
            program: { select: { id: true, name: true, code: true } },
            cohort: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { student: { rollNumber: 'asc' } },
    });

    const metricsMap = await this.buildMenteeMetrics(
      tenantId,
      assignments.map((a) => a.studentId),
    );

    const items = assignments
      .map((a) => {
        const m = metricsMap.get(a.studentId) || {};
        return {
          assignmentId: a.id,
          studentId: a.studentId,
          rollNumber: a.student.rollNumber,
          name: `${a.student.firstName} ${a.student.lastName || ''}`.trim(),
          semester: a.student.currentSemester,
          program: a.student.program,
          cohort: a.student.cohort,
          section: a.student.section,
          mentor: {
            id: a.staff.id,
            name: `${a.staff.firstName} ${a.staff.lastName || ''}`.trim(),
            employeeCode: a.staff.employeeCode,
          },
          ...m,
        };
      })
      .filter((item) => item.isAtRisk);

    return { items, total: items.length };
  }

  async getMeetings(tenantId: string, query: any, user: any) {
    const isAdmin = this.isAdminUser(user);
    const staff = await this.resolveStaffForUser(tenantId, user);
    const hodDeptId = isAdmin ? null : await this.resolveHodDeptId(tenantId, staff?.id || null);

    const where: any = { tenantId };
    if (!isAdmin && !hodDeptId) {
      if (!staff) return { items: [], total: 0 };
      where.staffId = staff.id;
    } else if (query?.staffId) {
      where.staffId = String(query.staffId);
    }

    if (query?.studentId) {
      where.studentIds = { has: String(query.studentId) };
    }

    // Confidential meetings: only visible to the creating mentor (unless admin)
    if (!isAdmin && staff) {
      where.OR = [{ confidential: false }, { staffId: staff.id }];
    }

    const meetings = await this.prisma.mentorMeeting.findMany({
      where,
      include: {
        staff: { select: { id: true, firstName: true, lastName: true, employeeCode: true } },
      },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    });

    const allStudentIds = Array.from(new Set(meetings.flatMap((m) => m.studentIds || [])));
    const students = allStudentIds.length
      ? await this.prisma.studentProfile.findMany({
          where: { tenantId, id: { in: allStudentIds } },
          select: { id: true, rollNumber: true, firstName: true, lastName: true },
        })
      : [];
    const studentMap = new Map(
      students.map((s) => [
        s.id,
        { id: s.id, rollNumber: s.rollNumber, name: `${s.firstName} ${s.lastName || ''}`.trim() },
      ]),
    );

    const items = meetings.map((m) => ({
      id: m.id,
      date: m.date,
      mode: m.mode,
      notes: m.notes,
      concerns: m.concerns,
      followUpOn: m.followUpOn,
      confidential: m.confidential,
      createdAt: m.createdAt,
      mentor: {
        id: m.staff.id,
        name: `${m.staff.firstName} ${m.staff.lastName || ''}`.trim(),
        employeeCode: m.staff.employeeCode,
      },
      students: (m.studentIds || []).map((sid) => studentMap.get(sid) || { id: sid, rollNumber: '—', name: 'Student' }),
    }));

    return { items, total: items.length };
  }

  async createMeeting(tenantId: string, body: any, user: any) {
    const staff = await this.resolveStaffForUser(tenantId, user);
    const isAdmin = this.isAdminUser(user);
    const staffId = body?.staffId && isAdmin ? String(body.staffId) : staff?.id;

    if (!staffId) {
      throw new ForbiddenException('Only a faculty/staff member with a staff profile can log mentor meetings.');
    }

    const studentIds: string[] = Array.isArray(body?.studentIds)
      ? Array.from(new Set(body.studentIds.map((id: any) => String(id)).filter(Boolean)))
      : [];
    if (studentIds.length === 0) {
      throw new BadRequestException('Select at least one mentee for the meeting.');
    }

    const mode = String(body?.mode || (studentIds.length > 1 ? 'GROUP' : 'ONE_TO_ONE')).toUpperCase();
    if (!ALLOWED_MODES.has(mode)) {
      throw new BadRequestException('Mode must be ONE_TO_ONE or GROUP.');
    }

    const notes = String(body?.notes || '').trim();
    if (!notes) {
      throw new BadRequestException('Meeting notes are required.');
    }

    const date = body?.date ? new Date(body.date) : new Date();
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException('Invalid meeting date.');
    }

    const followUpOn = body?.followUpOn ? new Date(body.followUpOn) : null;
    if (followUpOn && Number.isNaN(followUpOn.getTime())) {
      throw new BadRequestException('Invalid follow-up date.');
    }

    const concerns: string[] = Array.isArray(body?.concerns)
      ? body.concerns
          .map((c: any) => String(c).toUpperCase())
          .filter((c: string) => ALLOWED_CONCERNS.has(c))
      : [];

    const validStudents = await this.prisma.studentProfile.count({
      where: { tenantId, id: { in: studentIds } },
    });
    if (validStudents !== studentIds.length) {
      throw new BadRequestException('One or more selected students do not belong to this institution.');
    }

    if (!isAdmin) {
      const assignedCount = await this.prisma.mentorAssignment.count({
        where: { tenantId, staffId, studentId: { in: studentIds }, toDate: null },
      });
      if (assignedCount !== studentIds.length) {
        throw new ForbiddenException('You can only log mentoring meetings for your own assigned mentees.');
      }
    }

    return this.prisma.mentorMeeting.create({
      data: {
        tenantId,
        staffId,
        date,
        studentIds,
        mode,
        notes,
        concerns,
        followUpOn,
        confidential: Boolean(body?.confidential),
      },
    });
  }

  async updateMeeting(tenantId: string, id: string, body: any, user: any) {
    const existing = await this.prisma.mentorMeeting.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Mentor meeting not found.');

    const isAdmin = this.isAdminUser(user);
    const staff = await this.resolveStaffForUser(tenantId, user);
    if (!isAdmin && existing.staffId !== staff?.id) {
      throw new ForbiddenException('You can only edit your own mentoring meeting logs.');
    }

    const data: any = {};
    if (body?.notes !== undefined) {
      const notes = String(body.notes).trim();
      if (!notes) throw new BadRequestException('Meeting notes cannot be empty.');
      data.notes = notes;
    }
    if (body?.mode !== undefined) {
      const mode = String(body.mode).toUpperCase();
      if (!ALLOWED_MODES.has(mode)) throw new BadRequestException('Invalid mode.');
      data.mode = mode;
    }
    if (body?.concerns !== undefined && Array.isArray(body.concerns)) {
      data.concerns = body.concerns
        .map((c: any) => String(c).toUpperCase())
        .filter((c: string) => ALLOWED_CONCERNS.has(c));
    }
    if (body?.followUpOn !== undefined) {
      data.followUpOn = body.followUpOn ? new Date(body.followUpOn) : null;
    }
    if (body?.confidential !== undefined) {
      data.confidential = Boolean(body.confidential);
    }

    return this.prisma.mentorMeeting.update({ where: { id }, data });
  }

  async deleteMeeting(tenantId: string, id: string, user: any) {
    const existing = await this.prisma.mentorMeeting.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Mentor meeting not found.');

    const isAdmin = this.isAdminUser(user);
    const staff = await this.resolveStaffForUser(tenantId, user);
    if (!isAdmin && existing.staffId !== staff?.id) {
      throw new ForbiddenException('You can only delete your own mentoring meeting logs.');
    }

    await this.prisma.mentorMeeting.delete({ where: { id } });
    return { deleted: true };
  }
}
