import { Injectable, NotFoundException, ForbiddenException, BadRequestException, ConflictException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { AccessService } from '../../common/access/access.service';
import { CLASS_TEACHER_GROUP_NAME } from '../../common/constants/standard-access-groups';

@Injectable()
export class FacultyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ========================================================
  // 1. OVERVIEW TELEMETRY & STATS
  // ========================================================
  async getStats(tenantId: string, staffId?: string, departmentId?: string) {

    const whereAlloc: any = { tenantId };
    const whereSession: any = { tenantId };
    const wherePlan: any = { tenantId };
    const whereLeave: any = { tenantId };
    const whereStaff: any = {
      tenantId,
      OR: [
        { staffType: { in: ['Faculty', 'FACULTY', 'Teaching', 'TEACHING'] } },
        { designation: { contains: 'Prof', mode: 'insensitive' } },
      ],
    };

    if (departmentId) {
      whereAlloc.OR = [
        { staff: { departmentId } },
        { subject: { departmentId } },
      ];
      whereSession.OR = [
        { staff: { departmentId } },
        { subject: { departmentId } },
      ];
      wherePlan.OR = [
        { staff: { departmentId } },
        { subject: { departmentId } },
      ];
      whereLeave.staff = { departmentId };
      whereStaff.departmentId = departmentId;
    } else if (staffId) {
      whereAlloc.staffId = staffId;
      whereSession.staffId = staffId;
      wherePlan.staffId = staffId;
      whereLeave.staffId = staffId;
    }

    const [
      totalAllocations,
      totalSessions,
      lessonPlans,
      pendingLeaves,
      totalStaff,
      defaulters,
      recentSessions,
    ] = await Promise.all([
      this.prisma.facultySubjectAllocation.count({ where: whereAlloc }),
      this.prisma.classSession.count({ where: whereSession }),
      this.prisma.lessonPlan.findMany({ where: wherePlan }),
      this.prisma.leaveApplication.count({ where: { ...whereLeave, status: 'pending' } }),
      this.prisma.staffProfile.count({ where: whereStaff }),
      this.getCohortDefaulters(tenantId),
      this.prisma.classSession.findMany({
        where: whereSession,
        include: {
          staff: true,
          subject: true,
        },
        orderBy: { sessionDate: 'desc' },
        take: 5,
      }),
    ]);

    const plannedSessionsTotal = lessonPlans.reduce((acc, p) => acc + (p.plannedSessions || 0), 0);
    const completedSessionsTotal = lessonPlans.reduce((acc, p) => acc + (p.completedSessions || 0), 0);
    const syllabusDeliveryPct =
      plannedSessionsTotal > 0
        ? Number(((completedSessionsTotal / plannedSessionsTotal) * 100).toFixed(1))
        : 0.0;

    const defaultersCount = defaulters.filter((d) => d.isDefaulter).length;

    return {
      totalAllocations,
      totalSessions,
      completedSessionsTotal,
      plannedSessionsTotal,
      syllabusDeliveryPct,
      pendingLeaves,
      totalFaculty: totalStaff,
      defaultersCount,
      recentSessions,
      timestamp: new Date().toISOString(),
    };
  }

  // ========================================================
  // 1B. DYNAMIC MULTI-ROLE FACULTY PRIVILEGES
  // ========================================================
  async getPrivileges(tenantId: string, emailOrStaffId?: string) {

    let staff: any = null;
    let matchedUser: any = null;
    const isUUID = Boolean(
      emailOrStaffId &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(emailOrStaffId),
    );

    if (emailOrStaffId) {
      const orFilters: any[] = [
        { email: { equals: emailOrStaffId, mode: 'insensitive' } },
        { employeeCode: { equals: emailOrStaffId, mode: 'insensitive' } },
      ];
      if (isUUID) {
        orFilters.push({ id: emailOrStaffId }, { userId: emailOrStaffId });
      }

      staff = await this.prisma.staffProfile.findFirst({
        where: {
          tenantId,
          OR: orFilters,
        },
        include: {
          department: true,
          user: { select: { id: true, name: true, email: true, department: true, designation: true, employeeCode: true } },
        },
      });

      const userOr: any[] = [
        { email: { equals: emailOrStaffId, mode: 'insensitive' } },
        { employeeCode: { equals: emailOrStaffId, mode: 'insensitive' } },
      ];
      if (isUUID) userOr.push({ id: emailOrStaffId });
      matchedUser =
        staff?.user ||
        (await this.prisma.user.findFirst({
          where: { tenantId, OR: userOr },
          select: { id: true, name: true, email: true, department: true, designation: true, employeeCode: true },
        }));
    }

    if (!staff && !emailOrStaffId) {
      staff = await this.prisma.staffProfile.findFirst({
        where: {
          tenantId,
          OR: [
            { staffType: { in: ['Faculty', 'FACULTY', 'Teaching', 'TEACHING'] } },
            { designation: { contains: 'Prof', mode: 'insensitive' } },
          ],
        },
        include: {
          department: true,
          user: { select: { id: true, name: true, email: true, department: true, designation: true, employeeCode: true } },
        },
      });
      matchedUser = staff?.user || null;
    }

    const userId = staff?.userId || matchedUser?.id || null;
    let accessGroups: string[] = [];
    let settingSections: string[] = [];
    if (userId) {
      const [groups, ctSetting] = await Promise.all([
        this.access.getUserGroups(tenantId, userId).catch(() => []),
        this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:user_class_teacher:${userId}` } }).catch(() => null),
      ]);
      accessGroups = groups.map((g) => g.name);
      if (Array.isArray(ctSetting?.value)) settingSections = ctSetting.value as string[];
    }

    const normalizedGroups = accessGroups.map((g) => String(g || '').trim().toLowerCase());
    const hasCtGroup = normalizedGroups.some((g) => g === 'class teacher');

    const designationStr = staff?.designation || matchedUser?.designation || '';
    const hodDept = staff?.id
      ? await this.prisma.department.findFirst({
          where: { tenantId, headStaffId: staff.id },
          select: { id: true, name: true, code: true },
        })
      : null;
    const isHOD = Boolean(hodDept);

    const ctAllocations = staff?.id
      ? await this.prisma.facultySubjectAllocation.findMany({
          where: {
            tenantId,
            staffId: staff.id,
            isClassTeacher: true,
          },
          include: {
            subject: true,
          },
        })
      : [];

    const allocSections = ctAllocations
      .map((a) => a.cohortName || a.sectionId)
      .filter(Boolean) as string[];
    const assignedSectionIds = Array.from(
      new Set(ctAllocations.map((a) => a.sectionId).filter(Boolean) as string[]),
    );
    const assignedSections = Array.from(new Set([...settingSections, ...allocSections]));
    const isClassTeacher = hasCtGroup || ctAllocations.length > 0;

    return {
      isFaculty: true,
      isClassTeacher,
      isHOD,
      staffId: staff?.id || null,
      employeeCode: staff?.employeeCode || matchedUser?.employeeCode || null,
      name: staff ? `${staff.firstName || ''} ${staff.lastName || ''}`.trim() : (matchedUser?.name || 'Faculty Member'),
      email: staff?.email || matchedUser?.email || null,
      designation: designationStr || 'Not set',
      departmentId: hodDept?.id || staff?.departmentId || null,
      department: hodDept?.name || staff?.department?.name || 'Not set',
      departmentCode: hodDept?.code || staff?.department?.code || '',
      assignedSections,
      assignedSectionIds,
      accessGroups,
    };
  }

  // ========================================================
  // 2. SUBJECT ALLOCATIONS
  // ========================================================
  async findAllocations(tenantId: string, query?: { staffId?: string; subjectId?: string; departmentId?: string }) {

    const where: any = { tenantId };
    if (query?.staffId) where.staffId = query.staffId;
    if (query?.subjectId) where.subjectId = query.subjectId;
    if (query?.departmentId) {
      where.OR = [
        { subject: { departmentId: query.departmentId } },
        { staff: { departmentId: query.departmentId } },
      ];
    }

    return this.prisma.facultySubjectAllocation.findMany({
      where,
      include: {
        staff: { include: { department: { select: { id: true, name: true, code: true } } } },
        subject: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async syncAllocationClassTeacherToSettings(
    tenantId: string,
    staffUserId?: string | null,
    cohortName?: string | null,
    isClassTeacher?: boolean,
  ) {
    if (!staffUserId || !isClassTeacher) return;
    await this.access.addUserGroupByName(tenantId, staffUserId, CLASS_TEACHER_GROUP_NAME);
    if (cohortName) {
      const ctKey = `${tenantId}:user_class_teacher:${staffUserId}`;
      const existingCt = await this.prisma.platformSetting.findUnique({ where: { key: ctKey } }).catch(() => null);
      const sections = Array.isArray(existingCt?.value) ? [...(existingCt.value as string[])] : [];
      if (!sections.includes(cohortName)) {
        sections.push(cohortName);
        await this.prisma.platformSetting.upsert({
          where: { key: ctKey },
          update: { value: sections },
          create: { key: ctKey, value: sections },
        });
      }
    }
  }

  async verifyHodDepartmentAccess(tenantId: string, departmentId: string, staffId?: string, subjectId?: string) {
    if (staffId) {
      const targetStaff = await this.prisma.staffProfile.findFirst({ where: { id: staffId, tenantId } });
      if (!targetStaff) throw new NotFoundException('Faculty member not found.');
      if (targetStaff.departmentId && targetStaff.departmentId !== departmentId) {
        throw new ForbiddenException('HODs can only allocate faculty within their own department.');
      }
    }
    if (subjectId) {
      const targetSubject = await this.prisma.subject.findFirst({ where: { id: subjectId, tenantId } });
      if (!targetSubject) throw new NotFoundException('Subject not found.');
      if (targetSubject.departmentId && targetSubject.departmentId !== departmentId) {
        throw new ForbiddenException('HODs can only allocate subjects within their own department.');
      }
    }
  }

  async createAllocation(tenantId: string, data: any, hodDepartmentId?: string | null) {
    if (!data.sectionId) {
      throw new BadRequestException('Section is required when creating a faculty subject allocation.');
    }
    const section = await this.prisma.section.findFirst({
      where: { id: data.sectionId, tenantId },
      include: { cohort: true },
    });
    if (!section) {
      throw new NotFoundException('Selected section not found in this institution.');
    }
    if (data.cohortId && section.cohortId !== data.cohortId) {
      throw new BadRequestException('Selected section does not belong to the chosen batch.');
    }
    if (hodDepartmentId) {
      await this.verifyHodDepartmentAccess(tenantId, hodDepartmentId, data.staffId, data.subjectId);
    }
    const academicYear = data.academicYear || '2026-2027';
    const duplicate = await this.prisma.facultySubjectAllocation.findFirst({
      where: {
        tenantId,
        staffId: data.staffId,
        subjectId: data.subjectId,
        sectionId: section.id,
        academicYear,
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException('This faculty member is already allocated to this subject and section for this academic year.');
    }
    const created = await this.prisma.facultySubjectAllocation.create({
      data: {
        tenantId,
        staffId: data.staffId,
        subjectId: data.subjectId,
        cohortId: section.cohortId,
        sectionId: section.id,
        semesterId: data.semesterId || null,
        cohortName: data.cohortName || (section.cohort ? `${section.cohort.name} • ${section.name}` : section.name),
        semesterName: data.semesterName || section.cohort?.semesterName || 'Semester 1',
        academicYear,
        isClassTeacher: Boolean(data.isClassTeacher),
        status: data.status || 'ACTIVE',
      },
      include: {
        staff: true,
        subject: true,
        cohort: true,
        section: true,
      },
    });
    await this.syncAllocationClassTeacherToSettings(
      tenantId,
      created.staff?.userId,
      created.cohortName,
      created.isClassTeacher,
    );
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Course Allocations',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Allocation: ${created.staff?.firstName || data.staffId} ${created.staff?.lastName || ''} → ${created.subject?.code || data.subjectId} (${created.cohortName})`.trim(),
    });
    return created;
  }

  async updateAllocation(tenantId: string, id: string, data: any, hodDepartmentId?: string | null) {
    const existing = await this.prisma.facultySubjectAllocation.findFirst({
      where: { id, tenantId },
      include: { staff: true, subject: true },
    });
    if (!existing) throw new NotFoundException('Allocation not found.');
    if (hodDepartmentId) {
      await this.verifyHodDepartmentAccess(
        tenantId,
        hodDepartmentId,
        data.staffId || existing.staffId,
        data.subjectId || existing.subjectId,
      );
    }
    const targetSectionId = data.sectionId !== undefined ? data.sectionId : existing.sectionId;
    if (!targetSectionId) {
      throw new BadRequestException('Section is required for faculty subject allocation.');
    }
    let targetCohortId = existing.cohortId;
    if (data.sectionId && data.sectionId !== existing.sectionId) {
      const sec = await this.prisma.section.findFirst({ where: { id: data.sectionId, tenantId } });
      if (!sec) throw new NotFoundException('Selected section not found in this institution.');
      targetCohortId = sec.cohortId;
    }
    const updated = await this.prisma.facultySubjectAllocation.update({
      where: { id },
      data: {
        ...(data.sectionId ? { sectionId: targetSectionId, cohortId: targetCohortId } : {}),
        ...(data.isClassTeacher !== undefined ? { isClassTeacher: Boolean(data.isClassTeacher) } : {}),
        ...(data.cohortName !== undefined ? { cohortName: data.cohortName } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
      },
      include: { staff: true, subject: true, cohort: true, section: true },
    });
    await this.syncAllocationClassTeacherToSettings(
      tenantId,
      updated.staff?.userId,
      updated.cohortName,
      updated.isClassTeacher,
    );
    return updated;
  }

  async deleteAllocation(tenantId: string, id: string, hodDepartmentId?: string | null) {
    const item = await this.prisma.facultySubjectAllocation.findFirst({
      where: { id, tenantId },
      include: { staff: true, subject: true },
    });
    if (!item) throw new NotFoundException('Allocation not found.');
    if (hodDepartmentId) {
      await this.verifyHodDepartmentAccess(tenantId, hodDepartmentId, item.staffId, item.subjectId);
    }

    const deleted = await this.prisma.facultySubjectAllocation.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Course Allocations',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Allocation removed: ${item.staff?.firstName || item.staffId} from ${item.subject?.code || item.subjectId}`,
    });
    return deleted;
  }

  // ========================================================
  // 3. CLASS SESSIONS & PERIOD ATTENDANCE
  // ========================================================
  async findSessions(tenantId: string, query?: { staffId?: string; subjectId?: string; cohortName?: string; departmentId?: string }) {

    const where: any = { tenantId };
    if (query?.departmentId) {
      where.OR = [
        { subject: { departmentId: query.departmentId } },
        { staff: { departmentId: query.departmentId } },
      ];
    } else if (query?.staffId) {
      where.staffId = query.staffId;
    }
    if (query?.subjectId) where.subjectId = query.subjectId;
    if (query?.cohortName) where.cohortName = { contains: query.cohortName, mode: 'insensitive' };

    return this.prisma.classSession.findMany({
      where,
      include: {
        staff: true,
        subject: true,
        section: { include: { cohort: true } },
        _count: {
          select: { attendances: true },
        },
      },
      orderBy: { sessionDate: 'desc' },
    });
  }

  async getSessionById(tenantId: string, id: string) {
    const session = await this.prisma.classSession.findFirst({
      where: { id, tenantId },
      include: {
        staff: true,
        subject: true,
        section: { include: { cohort: true } },
        attendances: {
          include: {
            student: true,
          },
        },
      },
    });
    if (!session) throw new NotFoundException('Class session not found.');
    return session;
  }

  async createSession(tenantId: string, data: any) {
    const attendances = Array.isArray(data.attendances) ? data.attendances : [];
    const presentCount = attendances.filter((a: any) => a.status === 'PRESENT' || a.status === 'Present').length;
    const totalCount = attendances.length;

    let resolvedSectionId: string | null = data.sectionId || null;
    let resolvedCohortName: string = data.cohortName || '';
    if (data.allocationId) {
      const alloc = await this.prisma.facultySubjectAllocation.findFirst({
        where: { id: data.allocationId, tenantId },
        include: { section: { include: { cohort: true } } },
      });
      if (alloc?.sectionId) resolvedSectionId = alloc.sectionId;
      if (!resolvedCohortName && alloc?.section) {
        resolvedCohortName = alloc.section.cohort?.name
          ? `${alloc.section.cohort.name} - ${alloc.section.name}`
          : alloc.section.name;
      }
    }
    if (resolvedSectionId && !resolvedCohortName) {
      const sec = await this.prisma.section.findFirst({
        where: { id: resolvedSectionId, tenantId },
        include: { cohort: true },
      });
      if (sec) {
        resolvedCohortName = sec.cohort?.name ? `${sec.cohort.name} - ${sec.name}` : sec.name;
      }
    }

    const createdSession = await this.prisma.$transaction(async (tx) => {
      const session = await tx.classSession.create({
        data: {
          tenantId,
          allocationId: data.allocationId || null,
          sectionId: resolvedSectionId,
          staffId: data.staffId,
          subjectId: data.subjectId,
          cohortName: resolvedCohortName || 'Not set',
          sessionDate: data.sessionDate ? new Date(data.sessionDate) : new Date(),
          periodNumber: Number(data.periodNumber) || 1,
          topicTaught: data.topicTaught || 'General Lecture',
          totalStudents: totalCount,
          presentStudents: presentCount,
          status: data.status || 'COMPLETED',
        },
      });

      if (attendances.length > 0) {
        for (const att of attendances) {
          if (att.studentId) {
            await tx.periodAttendance.create({
              data: {
                tenantId,
                sessionId: session.id,
                studentId: att.studentId,
                status: (att.status || 'PRESENT').toUpperCase(),
                remarks: att.remarks || null,
              },
            });
          }
        }
      }

      return tx.classSession.findUnique({
        where: { id: session.id },
        include: {
          staff: true,
          subject: true,
          attendances: {
            include: { student: true },
          },
        },
      });
    });

    if (createdSession) {
      await this.auditService?.log({
        tenantId,
        module: 'Faculty Workspace',
        subModule: 'Class Sessions',
        action: 'CREATE',
        recordId: createdSession.id,
        recordLabel: `Session: ${createdSession.subject?.code || data.subjectId} (${createdSession.topicTaught}) - ${presentCount}/${totalCount} present`,
      });
    }
    return createdSession;
  }

  // ========================================================
  // 4. CONTINUOUS ASSESSMENTS & MARKS
  // ========================================================
  async findAssessments(tenantId: string, query?: { subjectId?: string; cohortName?: string }) {
    const where: any = { tenantId };
    if (query?.subjectId) where.subjectId = query.subjectId;
    if (query?.cohortName) where.cohortName = { contains: query.cohortName, mode: 'insensitive' };

    return this.prisma.continuousAssessment.findMany({
      where,
      include: {
        subject: true,
        _count: {
          select: { marks: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async resolveStaffForUser(tenantId: string, user: any) {
    const userId = user?.id || user?.userId || user?.sub;
    if (!userId) return null;
    return this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { id: true, departmentId: true, designation: true },
    });
  }

  private async assertCanAccessAssessment(
    tenantId: string,
    user: any,
    assessment: { createdByStaffId?: string | null; subjectId: string; sectionId?: string | null; subject?: { departmentId?: string | null } | null },
    allowHod: boolean,
  ) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    if (isAdmin) return;

    const staff = await this.resolveStaffForUser(tenantId, user);
    if (!staff) throw new ForbiddenException('Staff profile not linked to your account.');

    if (assessment.createdByStaffId && assessment.createdByStaffId === staff.id) return;

    const ownsAlloc = await this.prisma.facultySubjectAllocation.findFirst({
      where: {
        tenantId,
        staffId: staff.id,
        subjectId: assessment.subjectId,
        ...(assessment.sectionId ? { sectionId: assessment.sectionId } : {}),
      },
      select: { id: true },
    });
    if (ownsAlloc) return;

    if (allowHod && assessment.subject?.departmentId && staff.departmentId === assessment.subject.departmentId) {
      const userId = user?.id || user?.userId || user?.sub;
      const groups = userId ? await this.access.getUserGroups(tenantId, userId).catch(() => []) : [];
      const hasHod = groups.some((g) => String(g.name || '').toLowerCase().includes('hod'));
      if (hasHod) return;
    }

    throw new ForbiddenException('Only the allocated faculty member can modify or enter marks for this assessment.');
  }

  async createAssessment(tenantId: string, data: any, user?: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    const staff = user ? await this.resolveStaffForUser(tenantId, user) : null;

    let subjectId = data.subjectId;
    let cohortId: string | null = data.cohortId || null;
    let sectionId: string | null = data.sectionId || null;
    let cohortName: string = data.cohortName || '';
    let createdByStaffId: string | null = staff?.id || null;

    if (data.allocationId || (!isAdmin && role === 'FACULTY')) {
      if (!staff) throw new ForbiddenException('Staff profile not linked to your account.');
      const allocWhere: any = { tenantId, staffId: staff.id };
      if (data.allocationId) {
        allocWhere.id = data.allocationId;
      } else {
        if (subjectId) allocWhere.subjectId = subjectId;
        if (sectionId) allocWhere.sectionId = sectionId;
        else if (cohortId) allocWhere.cohortId = cohortId;
      }
      const matches = await this.prisma.facultySubjectAllocation.findMany({
        where: allocWhere,
        include: { cohort: true, section: true, subject: true },
        take: 2,
      });
      if (matches.length === 0) {
        throw new ForbiddenException('You can only create assessments for your own allocated subject and section.');
      }
      if (matches.length > 1 && !data.allocationId) {
        throw new BadRequestException('Please select a specific section allocation for this subject.');
      }
      const alloc = matches[0];
      subjectId = alloc.subjectId;
      cohortId = alloc.cohortId;
      sectionId = alloc.sectionId;
      cohortName =
        alloc.cohort && alloc.section
          ? `${alloc.cohort.name} • ${alloc.section.name}`
          : alloc.cohortName || alloc.subject?.name || '';
      createdByStaffId = staff.id;
    } else {
      if (!subjectId) throw new BadRequestException('Subject is required.');
      const subject = await this.prisma.subject.findFirst({ where: { id: subjectId, tenantId } });
      if (!subject) throw new NotFoundException('Subject not found in this institution.');
      if (sectionId) {
        const sec = await this.prisma.section.findFirst({ where: { id: sectionId, tenantId }, include: { cohort: true } });
        if (!sec) throw new NotFoundException('Selected section not found in this institution.');
        cohortId = sec.cohortId;
        if (!cohortName) cohortName = sec.cohort ? `${sec.cohort.name} • ${sec.name}` : sec.name;
      } else if (cohortId) {
        const coh = await this.prisma.cohort.findFirst({ where: { id: cohortId, tenantId } });
        if (!coh) throw new NotFoundException('Selected batch not found in this institution.');
        if (!cohortName) cohortName = coh.name;
      }
      if (!cohortName) cohortName = subject.name;
    }

    const created = await this.prisma.continuousAssessment.create({
      data: {
        tenantId,
        subjectId,
        cohortId,
        sectionId,
        createdByStaffId,
        name: data.name,
        cohortName,
        kind: String(data.kind || '').toUpperCase() === 'ASSIGNMENT' ? 'ASSIGNMENT' : 'INTERNAL',
        examType: data.examType || 'Internal Assessment',
        maxMarks: Number(data.maxMarks) || 25.0,
        weightage: Number(data.weightage) || 20.0,
        assessmentDate: data.assessmentDate ? new Date(data.assessmentDate) : new Date(),
        status: data.status || 'ACTIVE',
      },
      include: {
        subject: true,
        cohort: true,
        section: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Assessments',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Assessment: ${created.name} (${created.subject?.code || ''})`,
    });
    return created;
  }

  async getAssessmentMarks(tenantId: string, assessmentId: string, studentId?: string) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
      include: {
        subject: true,
        marks: {
          where: studentId ? { studentId } : undefined,
          include: {
            student: true,
          },
        },
      },
    });
    if (!assessment) throw new NotFoundException('Assessment not found.');
    return assessment;
  }

  async saveAssessmentMarks(tenantId: string, assessmentId: string, marks: any[], user?: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
      include: { subject: { select: { departmentId: true } } },
    });
    if (!assessment) throw new NotFoundException('Assessment not found.');
    if (user) {
      await this.assertCanAccessAssessment(tenantId, user, assessment, false);
    }

    const maxMarks = Number(assessment.maxMarks || 100);
    const studentIds = Array.from(new Set(marks.map((m) => m.studentId).filter(Boolean)));
    if (!assessment.sectionId && !assessment.cohortId) {
      throw new BadRequestException('Assessment has no section or batch assigned.');
    }

    if (studentIds.length > 0) {
      const allowedStudents = await this.prisma.studentProfile.findMany({
        where: {
          tenantId,
          id: { in: studentIds },
          ...(assessment.sectionId
            ? { sectionId: assessment.sectionId }
            : assessment.cohortId
            ? { cohortId: assessment.cohortId }
            : {}),
        },
        select: { id: true },
      });
      if (allowedStudents.length !== studentIds.length) {
        throw new ForbiddenException('Marks can only be saved for students enrolled in this assessment section.');
      }
    }

    const operations = marks.map((m) => {
      const scoreVal = Number(m.score) || 0;
      if (!Number.isFinite(scoreVal) || scoreVal < 0 || scoreVal > maxMarks) {
        throw new BadRequestException(`Score must be between 0 and ${maxMarks}.`);
      }
      return this.prisma.continuousAssessmentMark.upsert({
        where: {
          tenantId_assessmentId_studentId: {
            tenantId,
            assessmentId,
            studentId: m.studentId,
          },
        },
        create: {
          tenantId,
          assessmentId,
          studentId: m.studentId,
          score: scoreVal,
          remarks: m.remarks || null,
        },
        update: {
          score: scoreVal,
          remarks: m.remarks || null,
        },
      });
    });

    await this.prisma.$transaction(operations);
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Assessment Marks',
      action: 'UPDATE',
      recordId: assessmentId,
      recordLabel: `Assessment marks saved for "${assessment.name}" (${marks.length} student(s))`,
      newValue: `${marks.length} records`,
    });
    return this.getAssessmentMarks(tenantId, assessmentId);
  }

  async deleteAssessment(tenantId: string, id: string, user?: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id, tenantId },
      include: { subject: { select: { departmentId: true } } },
    });
    if (!assessment) throw new NotFoundException('Assessment not found.');
    if (user) {
      await this.assertCanAccessAssessment(tenantId, user, assessment, true);
    }
    const [subCount, markCount] = await Promise.all([
      this.prisma.assignmentSubmission.count({ where: { tenantId, assessmentId: id } }),
      this.prisma.continuousAssessmentMark.count({ where: { tenantId, assessmentId: id } }),
    ]);
    if (subCount > 0 || markCount > 0) {
      throw new BadRequestException(
        'Cannot delete an assessment that already has student submissions or marks. Close it instead.',
      );
    }
    await this.prisma.continuousAssessment.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Assessments',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Assessment deleted: ${assessment.name}`,
      oldValue: assessment.name,
    });
    return { success: true, message: 'Assessment deleted successfully.' };
  }

  // ========================================================
  // 5. LESSON PLANS / TOPIC DELIVERY
  // ========================================================
  async findLessonPlans(tenantId: string, query?: { subjectId?: string; staffId?: string }) {

    const where: any = { tenantId };
    if (query?.subjectId) where.subjectId = query.subjectId;
    if (query?.staffId) where.staffId = query.staffId;

    return this.prisma.lessonPlan.findMany({
      where,
      include: {
        subject: true,
        staff: true,
      },
      orderBy: [{ unitNumber: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async createLessonPlan(tenantId: string, data: any) {
    const created = await this.prisma.lessonPlan.create({
      data: {
        tenantId,
        subjectId: data.subjectId,
        staffId: data.staffId,
        unitNumber: Number(data.unitNumber) || 1,
        unitTitle: data.unitTitle || null,
        topicTitle: data.topicTitle,
        plannedSessions: Number(data.plannedSessions) || 1,
        completedSessions: Number(data.completedSessions) || 0,
        status: data.status || 'PLANNED',
      },
      include: {
        subject: true,
        staff: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Lesson Plans',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Lesson Plan Unit ${created.unitNumber}: ${created.topicTitle} (${created.subject?.code || ''})`,
    });
    return created;
  }

  async updateLessonPlan(tenantId: string, id: string, data: any) {
    const existing = await this.prisma.lessonPlan.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('Lesson plan not found.');

    const updated = await this.prisma.lessonPlan.update({
      where: { id },
      data: {
        completedSessions: data.completedSessions !== undefined ? Number(data.completedSessions) : existing.completedSessions,
        status: data.status || existing.status,
        completionDate: data.status === 'COMPLETED' ? new Date() : existing.completionDate,
      },
      include: {
        subject: true,
        staff: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Lesson Plans',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Lesson Plan: ${updated.topicTitle}`,
      before: existing,
      after: updated,
      fields: ['completedSessions', 'status'],
    });
    return updated;
  }

  async deleteLessonPlan(tenantId: string, id: string) {
    const existing = await this.prisma.lessonPlan.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('Lesson plan not found.');

    const deleted = await this.prisma.lessonPlan.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Lesson Plans',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Lesson Plan deleted: ${existing.topicTitle}`,
      oldValue: existing.topicTitle,
    });
    return deleted;
  }

  // ========================================================
  // 6. CLASS TEACHER MONITOR & DEFAULTERS
  // ========================================================
  private buildCohortSectionFilter(label: string) {
    const parts = label.split('•').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      return {
        AND: [
          { cohort: { name: { contains: parts[0], mode: 'insensitive' } } },
          {
            OR: [
              { section: { name: { contains: parts[1], mode: 'insensitive' } } },
              { cohort: { name: { contains: label, mode: 'insensitive' } } },
            ],
          },
        ],
      };
    }
    return {
      OR: [
        { cohort: { name: { contains: label, mode: 'insensitive' } } },
        { section: { name: { contains: label, mode: 'insensitive' } } },
      ],
    };
  }

  async getCohortDefaulters(
    tenantId: string,
    cohortName?: string,
    allowedSections?: string[],
    restrictToAllowed = false,
    allowedSectionIds?: string[],
    sectionId?: string,
  ) {
    const whereStudent: any = { tenantId };
    const andClauses: any[] = [];

    if (restrictToAllowed) {
      const hasIds = Array.isArray(allowedSectionIds) && allowedSectionIds.length > 0;
      const hasNames = Array.isArray(allowedSections) && allowedSections.length > 0;
      if (!hasIds && !hasNames) {
        return [];
      }
      if (hasIds) {
        andClauses.push({ sectionId: { in: allowedSectionIds } });
      } else {
        andClauses.push({ OR: allowedSections!.map((sec) => this.buildCohortSectionFilter(sec)) });
      }
    }

    if (sectionId && sectionId !== 'all') {
      andClauses.push({ sectionId });
    } else if (cohortName && cohortName !== 'all') {
      andClauses.push(this.buildCohortSectionFilter(cohortName));
    }

    if (andClauses.length > 0) {
      whereStudent.AND = andClauses;
    }

    const students = await this.prisma.studentProfile.findMany({
      where: whereStudent,
      include: {
        cohort: { select: { name: true } },
        section: { select: { name: true } },
        periodAttendances: true,
        continuousAssessmentMarks: {
          include: {
            assessment: {
              include: { subject: true },
            },
          },
        },
      },
      take: 100,
    });

    return students.map((s) => {
      const totalAtt = s.periodAttendances.length;
      const presentAtt = s.periodAttendances.filter((a) => a.status === 'PRESENT').length;
      const attendancePct = totalAtt > 0 ? Number(((presentAtt / totalAtt) * 100).toFixed(1)) : 88.0;

      const scores: Record<string, number> = {};
      s.continuousAssessmentMarks.forEach((m) => {
        const subCode = m.assessment?.subject?.code || 'SUB';
        scores[subCode] = Number(m.score);
      });

      return {
        id: s.id,
        roll_number: s.rollNumber,
        name: `${s.firstName} ${s.lastName || ''}`.trim(),
        email: s.email,
        cohort_name: s.cohort?.name || '',
        section_name: s.section?.name || '',
        attendance_pct: attendancePct,
        present: presentAtt,
        total: totalAtt,
        isDefaulter: attendancePct < 75.0,
        scores,
      };
    });
  }

  // ========================================================
  // 7. FACULTY TIMETABLE
  // ========================================================
  async getTimetable(tenantId: string, query?: { staffId?: string; departmentId?: string; day?: string }) {

    const where: any = { tenantId };
    if (query?.departmentId) {
      where.OR = [
        { subject: { departmentId: query.departmentId } },
        { staff: { departmentId: query.departmentId } },
        { cohort: { program: { departmentId: query.departmentId } } },
      ];
    } else if (query?.staffId) {
      // Find timetable slots directly allocated to this faculty or for their assigned subjects
      const allocs = await this.prisma.facultySubjectAllocation.findMany({
        where: { tenantId, staffId: query.staffId },
        select: { subjectId: true, sectionId: true },
      }).catch(() => []);
      const subIds = allocs.map((a) => a.subjectId).filter(Boolean) as string[];

      if (subIds.length > 0) {
        where.OR = [
          { staffId: query.staffId },
          { subjectId: { in: subIds } },
        ];
      } else {
        where.staffId = query.staffId;
      }
    }

    if (query?.day && query.day !== 'All') {
      const cleanDay = query.day.trim();
      const prefix = cleanDay.substring(0, 3);
      where.day = { startsWith: prefix, mode: 'insensitive' };
    }

    const slots = await this.prisma.timetableSlot.findMany({
      where,
      include: {
        period: true,
        subject: true,
        cohort: true,
        section: true,
        staff: true,
      },
      orderBy: [{ day: 'asc' }, { period: { periodNumber: 'asc' } }],
    });

    return slots.map((s) => ({
      id: s.id,
      day: s.day,
      periodNumber: s.period.periodNumber,
      time: `${s.period.startTime} - ${s.period.endTime}`,
      period_name: s.period.name,
      room: s.room || null,
      subject_code: s.subject.code,
      subject_name: s.subject.name,
      subject_type: s.subject.type || 'Theory',
      cohort_id: s.cohortId,
      cohort_name: s.cohort?.name || s.section?.name || '',
      section_name: s.section?.name || '',
      staff_name: s.staff ? `${s.staff.firstName} ${s.staff.lastName || ''}`.trim() : 'Faculty',
    }));
  }

  // ========================================================
  // 8. FACULTY LEAVES
  // ========================================================
  async findLeaves(tenantId: string, query?: { staffId?: string; status?: string; search?: string }) {

    const where: any = { tenantId };
    if (query?.staffId) where.staffId = query.staffId;
    if (query?.status && query.status !== 'All') where.status = query.status.toLowerCase();

    const leaves = await this.prisma.leaveApplication.findMany({
      where,
      include: {
        staff: {
          include: {
            department: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return leaves.map((l) => ({
      id: l.id,
      full_name: `${l.staff.firstName} ${l.staff.lastName || ''}`.trim(),
      employee_code: l.staff.employeeCode,
      department: l.staff.department?.name || 'Not set',
      leave_type: l.leaveType,
      start_date: l.startDate.toISOString().split('T')[0],
      end_date: l.endDate.toISOString().split('T')[0],
      days: l.daysCount,
      reason: l.reason,
      status: l.status.charAt(0).toUpperCase() + l.status.slice(1),
      remarks: l.approvedBy || (l.status === 'pending' ? 'Awaiting HOD approval' : 'Processed'),
      createdAt: l.createdAt,
    }));
  }

  async applyLeave(tenantId: string, data: any) {
    const staffId = data.staffId;
    if (!staffId) {
      throw new BadRequestException('A linked staff profile is required to apply for leave.');
    }

    const start = new Date(data.start_date || data.startDate || new Date());
    const end = new Date(data.end_date || data.endDate || start);
    const timeDiff = Math.abs(end.getTime() - start.getTime());
    const daysCount = Number(data.days) || Math.max(1, Math.ceil(timeDiff / (1000 * 3600 * 24)) + 1);

    const created = await this.prisma.leaveApplication.create({
      data: {
        tenantId,
        staffId,
        leaveType: data.leave_type || data.leaveType || 'Casual Leave (CL)',
        startDate: start,
        endDate: end,
        daysCount,
        reason: data.reason || 'Personal reasons',
        status: data.status || 'pending',
        approvedBy: data.approvedBy || null,
      },
      include: {
        staff: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Leave Management',
      subModule: 'Faculty Leaves',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Faculty leave applied: ${created.staff?.firstName || staffId} (${created.leaveType}, ${daysCount} days)`,
    });
    return created;
  }

  async updateLeaveStatus(tenantId: string, id: string, status: string, user?: any) {
    const leave = await this.prisma.leaveApplication.findFirst({
      where: { id, tenantId },
      include: {
        staff: { include: { department: true } },
      },
    });
    if (!leave) throw new NotFoundException('Leave application not found.');

    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    const userId = user?.id || user?.userId || user?.sub;

    let approverName = user?.name || user?.email || 'Administrator';
    if (!isAdmin) {
      const hasHrLeaves = userId
        ? await this.access.hasAnyPermission(tenantId, userId, ['hr_leaves']).catch(() => false)
        : false;
      const actingStaff = userId
        ? await this.prisma.staffProfile.findFirst({
            where: { tenantId, userId },
            select: { id: true, firstName: true, lastName: true },
          })
        : null;
      if (actingStaff) {
        approverName = `${actingStaff.firstName} ${actingStaff.lastName || ''}`.trim();
      }
      const isApplicantDeptHod = Boolean(
        actingStaff && leave.staff?.department?.headStaffId && leave.staff.department.headStaffId === actingStaff.id,
      );
      if (!hasHrLeaves && !isApplicantDeptHod) {
        throw new ForbiddenException('Only the HOD of the applicant department or HR can decide this leave.');
      }
    }

    const updated = await this.prisma.leaveApplication.update({
      where: { id },
      data: {
        status: status.toLowerCase(),
        approvedBy: approverName,
      },
      include: {
        staff: true,
      },
    });
    const norm = status.toLowerCase();
    await this.auditService?.log({
      tenantId,
      module: 'Leave Management',
      subModule: 'Faculty Leaves',
      action: norm === 'approved' ? 'APPROVE' : (norm === 'rejected' ? 'REJECT' : 'UPDATE'),
      recordId: id,
      recordLabel: `Faculty leave ${norm.toUpperCase()}: ${leave.staff?.firstName || leave.staffId}`,
      fieldChanged: 'status',
      oldValue: leave.status,
      newValue: updated.status,
    });
    return updated;
  }

  async deleteLeave(tenantId: string, id: string) {
    const leave = await this.prisma.leaveApplication.findFirst({
      where: { id, tenantId },
    });
    if (!leave) throw new NotFoundException('Leave application not found.');

    const deleted = await this.prisma.leaveApplication.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Leave Management',
      subModule: 'Faculty Leaves',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Faculty leave deleted: ${leave.leaveType}`,
    });
    return deleted;
  }

  // ========================================================
  // 9. FACULTY PROFILES & DIRECTORY
  // ========================================================
  async findProfiles(tenantId: string, query?: { departmentId?: string; search?: string }) {

    const where: any = {
      tenantId,
      OR: [
        { staffType: { in: ['Faculty', 'FACULTY', 'Teaching', 'TEACHING'] } },
        { designation: { contains: 'Prof', mode: 'insensitive' } },
        { designation: { contains: 'Lecturer', mode: 'insensitive' } },
        { designation: { contains: 'Director', mode: 'insensitive' } },
      ],
    };
    if (query?.departmentId) where.departmentId = query.departmentId;
    if (query?.search) {
      where.AND = [
        {
          OR: [
            { firstName: { contains: query.search, mode: 'insensitive' } },
            { lastName: { contains: query.search, mode: 'insensitive' } },
            { employeeCode: { contains: query.search, mode: 'insensitive' } },
            { email: { contains: query.search, mode: 'insensitive' } },
          ],
        },
      ];
    }

    const profiles = await this.prisma.staffProfile.findMany({
      where,
      include: {
        department: true,
        facultySubjectAllocations: {
          include: { subject: true },
        },
      },
      orderBy: { employeeCode: 'asc' },
    });

    return profiles.map((p) => ({
      id: p.id,
      code: p.employeeCode,
      name: `${p.firstName} ${p.lastName || ''}`.trim(),
      email: p.email,
      phone: p.phone || '+91 98450 00000',
      designation: p.designation,
      department: p.department?.name || 'Computer Science & Engineering',
      departmentId: p.departmentId,
      qualification: p.qualification || 'M.Tech / Ph.D.',
      experienceYears: p.experienceYears,
      status: p.status === 'active' ? 'Active' : 'On Leave',
      allocatedCourses: p.facultySubjectAllocations.map((a) => a.subject.code),
      joiningDate: p.joiningDate ? p.joiningDate.toISOString().split('T')[0] : '2023-08-01',
    }));
  }

  async createProfile(tenantId: string, data: any) {
    const employeeCode = String(data.employeeCode || data.code || '').trim();
    const email = String(data.email || '').trim();
    if (!employeeCode || !email) {
      throw new BadRequestException('Employee code and email are required when creating a faculty profile.');
    }

    const nameParts = (data.name || '').trim().split(' ');
    const firstName = nameParts[0] || '';
    if (!firstName) {
      throw new BadRequestException('Faculty name is required.');
    }
    const lastName = nameParts.slice(1).join(' ') || '';

    const created = await this.prisma.staffProfile.create({
      data: {
        tenantId,
        employeeCode,
        firstName,
        lastName,
        email,
        phone: data.phone || null,
        designation: data.designation || 'Assistant Professor',
        staffType: 'Teaching',
        departmentId: data.departmentId || null,
        qualification: data.qualification || 'M.Tech',
        experienceYears: Number(data.experienceYears) || 3,
        status: (data.status || 'Active').toLowerCase(),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Faculty Directory',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Faculty Profile: ${created.firstName} ${created.lastName || ''} (${created.employeeCode})`.trim(),
    });
    return created;
  }

  async updateProfile(tenantId: string, id: string, data: any) {
    const profile = await this.prisma.staffProfile.findFirst({
      where: { id, tenantId },
    });
    if (!profile) throw new NotFoundException('Profile not found.');

    const nameParts = data.name ? data.name.trim().split(' ') : null;

    const updated = await this.prisma.staffProfile.update({
      where: { id },
      data: {
        firstName: nameParts ? nameParts[0] : profile.firstName,
        lastName: nameParts ? nameParts.slice(1).join(' ') : profile.lastName,
        email: data.email || profile.email,
        phone: data.phone !== undefined ? data.phone : profile.phone,
        designation: data.designation || profile.designation,
        qualification: data.qualification || profile.qualification,
        experienceYears: data.experienceYears !== undefined ? Number(data.experienceYears) : profile.experienceYears,
        status: data.status ? data.status.toLowerCase() : profile.status,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Faculty Directory',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Faculty Profile: ${updated.firstName} ${updated.lastName || ''} (${updated.employeeCode})`.trim(),
      before: profile,
      after: updated,
      fields: ['firstName', 'lastName', 'email', 'phone', 'designation', 'qualification', 'status'],
    });
    return updated;
  }

  async deleteProfile(tenantId: string, id: string) {
    const profile = await this.prisma.staffProfile.findFirst({
      where: { id, tenantId },
    });
    if (!profile) throw new NotFoundException('Profile not found.');

    const deleted = await this.prisma.staffProfile.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Faculty Directory',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Faculty Profile deleted: ${profile.firstName} ${profile.lastName || ''} (${profile.employeeCode})`.trim(),
    });
    return deleted;
  }

  // ========================================================
  // 10. CLASS TEACHER / HOD STUDENT LEAVE DESK
  // ========================================================
  private async getClassTeacherAllowedSectionIds(
    tenantId: string,
    user: any,
  ): Promise<{ isAdmin: boolean; sectionIds: string[]; staff: any | null }> {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    const userId = user?.id || user?.userId || user?.sub;

    const staff = userId
      ? await this.prisma.staffProfile.findFirst({
          where: { tenantId, userId },
          select: { id: true, firstName: true, lastName: true, departmentId: true, designation: true },
        })
      : null;

    if (isAdmin) {
      return { isAdmin: true, sectionIds: [], staff };
    }

    const sectionIdSet = new Set<string>();

    if (staff) {
      const allocs = await this.prisma.facultySubjectAllocation.findMany({
        where: { tenantId, staffId: staff.id, isClassTeacher: true, sectionId: { not: null } },
        select: { sectionId: true },
      });
      for (const a of allocs) {
        if (a.sectionId) sectionIdSet.add(a.sectionId);
      }
    }

    // Also resolve PlatformSetting `user_class_teacher:<userId>` (e.g. ["A • A"] or section name)
    if (userId) {
      const setting = await this.prisma.platformSetting.findFirst({
        where: { key: `user_class_teacher:${userId}` },
        select: { value: true },
      });
      if (setting?.value) {
        let labels: string[] = [];
        try {
          const parsed = typeof setting.value === 'string' ? JSON.parse(setting.value) : setting.value;
          if (Array.isArray(parsed)) labels = parsed.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
        } catch {
          labels = [];
        }
        if (labels.length > 0) {
          const sections = await this.prisma.section.findMany({
            where: { tenantId },
            include: { cohort: { select: { name: true } } },
          });
          for (const sec of sections) {
            const fullLabel = `${sec.cohort?.name || ''} • ${sec.name}`.trim().toLowerCase();
            const secName = String(sec.name || '').trim().toLowerCase();
            if (labels.includes(fullLabel) || labels.includes(secName)) {
              sectionIdSet.add(sec.id);
            }
          }
        }
      }
    }

    // HOD fallback: all sections in the HOD's department
    const privs = await this.getPrivileges(tenantId, user?.email || user?.staffId || userId);
    if (privs?.isHOD && staff?.departmentId) {
      const deptSections = await this.prisma.section.findMany({
        where: { tenantId, cohort: { program: { departmentId: staff.departmentId } } },
        select: { id: true },
      });
      for (const s of deptSections) {
        sectionIdSet.add(s.id);
      }
    }

    return { isAdmin: false, sectionIds: Array.from(sectionIdSet), staff };
  }

  async getStudentLeaves(
    tenantId: string,
    user: any,
    query?: { programId?: string; cohortId?: string; sectionId?: string; status?: string },
  ) {
    const { isAdmin, sectionIds } = await this.getClassTeacherAllowedSectionIds(tenantId, user);
    if (!isAdmin && sectionIds.length === 0) {
      return [];
    }

    const studentWhere: any = {};
    if (!isAdmin) {
      if (query?.sectionId) {
        if (!sectionIds.includes(query.sectionId)) return [];
        studentWhere.sectionId = query.sectionId;
      } else {
        studentWhere.sectionId = { in: sectionIds };
      }
    } else if (query?.sectionId) {
      studentWhere.sectionId = query.sectionId;
    }

    if (query?.cohortId) {
      studentWhere.cohortId = query.cohortId;
    }
    if (query?.programId) {
      studentWhere.cohort = { programId: query.programId };
    }

    const where: any = { tenantId, student: studentWhere };
    if (query?.status && query.status !== 'All') {
      where.status = query.status;
    }

    const rows = await this.prisma.studentLeaveRequest.findMany({
      where,
      include: {
        student: {
          select: {
            id: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            email: true,
            cohortId: true,
            sectionId: true,
            cohort: {
              select: {
                id: true,
                name: true,
                programId: true,
                program: { select: { id: true, name: true, code: true } },
              },
            },
            section: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Pending first, oldest first within each status bucket
    return rows.sort((a, b) => {
      const aPend = a.status === 'Pending' ? 0 : 1;
      const bPend = b.status === 'Pending' ? 0 : 1;
      if (aPend !== bPend) return aPend - bPend;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }

  async decideStudentLeave(
    tenantId: string,
    user: any,
    leaveId: string,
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

    const { isAdmin, sectionIds, staff } = await this.getClassTeacherAllowedSectionIds(tenantId, user);

    const leave = await this.prisma.studentLeaveRequest.findFirst({
      where: { id: leaveId, tenantId },
      include: {
        student: {
          select: {
            id: true,
            userId: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            sectionId: true,
          },
        },
      },
    });
    if (!leave) {
      throw new NotFoundException('Student leave request not found.');
    }

    if (!isAdmin && (!leave.student.sectionId || !sectionIds.includes(leave.student.sectionId))) {
      throw new ForbiddenException('Only the Class Teacher of this student section (or HOD) can decide this leave.');
    }

    const staffName = staff
      ? `${staff.firstName} ${staff.lastName || ''}`.trim()
      : user?.name || user?.email || 'Class Teacher';

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.studentLeaveRequest.updateMany({
        where: { id: leaveId, tenantId, status: 'Pending' },
        data: {
          status: decision,
          decidedByStaffId: staff?.id || null,
          decidedAt: new Date(),
          decisionNote: decision === 'Rejected' ? rejectReason : null,
        },
      });
      if (claim.count !== 1) {
        throw new BadRequestException('This leave request has already been decided or cancelled.');
      }

      if (decision === 'Approved') {
        const start = new Date(leave.fromDate);
        const end = new Date(leave.toDate);
        for (
          let d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
          d <= end;
          d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1))
        ) {
          const existingAttendance = await tx.attendanceRecord.findFirst({
            where: {
              tenantId,
              entityType: 'student',
              studentId: leave.studentId,
              date: d,
            },
            select: { id: true },
          });
          if (!existingAttendance) {
            await tx.attendanceRecord.create({
              data: {
                tenantId,
                date: d,
                entityType: 'student',
                studentId: leave.studentId,
                sectionId: leave.student.sectionId || null,
                status: 'ON_LEAVE',
                remarks: `Approved Leave: ${leave.reason}`,
                markedBy: staffName,
              },
            });
          }
        }
      }

      if (leave.student.userId) {
        const fromStr = new Date(leave.fromDate).toISOString().slice(0, 10);
        const toStr = new Date(leave.toDate).toISOString().slice(0, 10);
        await tx.notification.create({
          data: {
            tenantId,
            userId: leave.student.userId,
            title: `Leave Request ${decision}`,
            message:
              decision === 'Approved'
                ? `Your leave request (${fromStr} to ${toStr}) has been approved by ${staffName}.`
                : `Your leave request (${fromStr} to ${toStr}) was rejected: ${rejectReason}`,
            type: 'leave',
          },
        });
      }

      return tx.studentLeaveRequest.findFirst({
        where: { id: leaveId, tenantId },
        include: {
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Student Leave',
      action: decision === 'Approved' ? 'APPROVE' : 'REJECT',
      recordId: leaveId,
      recordLabel: `${leave.student.rollNumber} leave ${decision}`,
      oldValue: 'Pending',
      newValue: decision,
      performedBy: staffName,
    });

    return updated;
  }

  async getApprovedStudentLeavesForDate(tenantId: string, dateStr?: string) {
    const raw = dateStr || new Date().toISOString().slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
    const target = m
      ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
      : new Date();
    const rows = await this.prisma.studentLeaveRequest.findMany({
      where: {
        tenantId,
        status: 'Approved',
        fromDate: { lte: target },
        toDate: { gte: target },
      },
      select: { studentId: true, sessions: true, reason: true },
    });
    return rows;
  }
}
