import { formatDmy } from '../../common/helpers/date-format.helper';
import { SmsService } from '../sms/sms.service';
import { Injectable, NotFoundException, ForbiddenException, BadRequestException, ConflictException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { getStaffSectionScope } from '../../common/helpers/staff-section-scope.helper';
import { AuditService } from '../../common/audit/audit.service';
import { AccessService } from '../../common/access/access.service';
import { CLASS_TEACHER_GROUP_NAME } from '../../common/constants/standard-access-groups';
import { getStudentAttendance, getAttendanceForStudents, getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { istDateRangeBounds, formatDateDDMMYYYY } from '../../common/helpers/export.helper';
import { assertLeaveAllowed, getLeaveBalance } from '../../common/helpers/hr-policy.helper';
import { TeachingMethodsService } from '../teaching-methods/teaching-methods.service';

@Injectable()
export class FacultyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly teachingMethods?: TeachingMethodsService,
    @Optional() private readonly sms?: SmsService,
  ) {}

  /** Teaching-method fields sent with a class (all optional; ignored when the college switched the feature off). */
  private async teachingFieldsFor(tenantId: string, sectionId: string | null, data: any) {
    if (!this.teachingMethods) return {};
    const sent = ['teachingMethodCodes', 'activityNote', 'evidenceFileIds', 'peerTeacherStudentIds'].some((k) => data?.[k] !== undefined);
    if (!sent) return {};
    if (!(await this.teachingMethods.isEnabled(tenantId))) return {};
    return this.teachingMethods.validateSessionFields(tenantId, sectionId, {
      teachingMethodCodes: data.teachingMethodCodes,
      activityNote: data.activityNote,
      evidenceFileIds: data.evidenceFileIds,
      peerTeacherStudentIds: data.peerTeacherStudentIds,
    });
  }

  // ========================================================
  // 0. WHO MAY SEE WHAT (one place for every faculty / class teacher / HOD rule)
  // ========================================================

  /** Rule values a college can change; used when the college has not set them yet. */
  static readonly DEFAULT_ACADEMIC_RULES = {
    attendanceThresholdPct: 75,
    attendanceBasis: 'SUBJECT' as 'SUBJECT' | 'OVERALL',
    condonationMinPct: 65,
    onDutyCapPct: 10,
    hallTicketOnShortage: 'BLOCK' as 'BLOCK' | 'PROVISIONAL',
    attendanceEditWindowDays: 7,
    internalAssessment: { maxMarks: 25, weightage: 20 },
    assignment: {
      maxMarks: 10,
      weightage: 5,
      maxFileSizeMb: 20,
      minWordCount: 0,
      maxWordCount: 0,
      timeLimitMins: 0,
    },
  };

  /** The college's academic rules (setting `acad_rules`), filled in with defaults. */
  async getAcademicRules(tenantId: string) {
    const record = await this.prisma.platformSetting
      .findUnique({ where: { key: `${tenantId}:acad_rules` } })
      .catch(() => null);
    const saved: any = record?.value && typeof record.value === 'object' ? record.value : {};
    const d = FacultyService.DEFAULT_ACADEMIC_RULES;
    const num = (v: any, fallback: number, min = 0, max = 100000) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
    };
    return {
      attendanceThresholdPct: num(saved.attendanceThresholdPct, d.attendanceThresholdPct, 1, 100),
      attendanceBasis: saved.attendanceBasis === 'OVERALL' ? 'OVERALL' : 'SUBJECT',
      condonationMinPct: num(saved.condonationMinPct, d.condonationMinPct, 0, 100),
      onDutyCapPct: num(saved.onDutyCapPct, d.onDutyCapPct, 0, 100),
      hallTicketOnShortage: saved.hallTicketOnShortage === 'PROVISIONAL' ? 'PROVISIONAL' : 'BLOCK',
      attendanceEditWindowDays: num(saved.attendanceEditWindowDays, d.attendanceEditWindowDays, 0, 365),
      internalAssessment: {
        maxMarks: num(saved.internalAssessment?.maxMarks, d.internalAssessment.maxMarks, 1, 1000),
        weightage: num(saved.internalAssessment?.weightage, d.internalAssessment.weightage, 0, 100),
      },
      assignment: {
        maxMarks: num(saved.assignment?.maxMarks, d.assignment.maxMarks, 1, 1000),
        weightage: num(saved.assignment?.weightage, d.assignment.weightage, 0, 100),
        maxFileSizeMb: num(saved.assignment?.maxFileSizeMb, d.assignment.maxFileSizeMb, 1, 20),
        minWordCount: num(saved.assignment?.minWordCount, d.assignment.minWordCount, 0, 100000),
        maxWordCount: num(saved.assignment?.maxWordCount, d.assignment.maxWordCount, 0, 100000),
        timeLimitMins: num(saved.assignment?.timeLimitMins, d.assignment.timeLimitMins, 0, 1440),
      },
      isDefault: !record,
    };
  }

  /**
   * The signed-in user's scope, from the database (never from request parameters):
   * - admin: college administrators see everything in their college
   * - staffId / departmentId: the user's staff record
   * - hodDepartmentId: set only when departments.headStaffId is this staff member
   * - allocations: the user's own subject + section allocations
   * - classTeacherSectionIds: sections where the user is class teacher
   */
  async getActorScope(tenantId: string, user: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    // Non-teaching staff let in through a desk permission (e.g. academic office) act as admin
    // for that request. Faculty always keep their own teaching scope here.
    const staffDesk =
      role === 'STAFF' && String(user?.role || '').toUpperCase() === 'CAMPUS_ADMIN' && Boolean(user?.actingAsAdmin);
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin) || staffDesk;
    const userId = user?.id || user?.userId || user?.sub || null;

    const staff = userId
      ? await this.prisma.staffProfile.findFirst({
          where: { tenantId, userId },
          select: { id: true, firstName: true, lastName: true, departmentId: true },
        })
      : null;

    const [hodDept, allocations] = await Promise.all([
      staff
        ? this.prisma.department.findFirst({ where: { tenantId, headStaffId: staff.id }, select: { id: true } })
        : Promise.resolve(null),
      staff
        ? this.prisma.facultySubjectAllocation.findMany({
            where: { tenantId, staffId: staff.id },
            select: { id: true, subjectId: true, sectionId: true, cohortId: true, isClassTeacher: true },
          })
        : Promise.resolve([] as any[]),
    ]);

    const openClassTeacherRows = staff?.id
      ? await this.prisma.sectionClassTeacher.findMany({
          where: { tenantId, staffId: staff.id, toDate: null },
          select: { sectionId: true },
        })
      : [];
    const classTeacherSectionSet = new Set(openClassTeacherRows.map((r) => r.sectionId));

    // Legacy fallback (one release): allocation flag & user_class_teacher labels when no SectionClassTeacher row exists
    if (classTeacherSectionSet.size === 0) {
      allocations
        .filter((a) => a.isClassTeacher && a.sectionId)
        .forEach((a) => classTeacherSectionSet.add(a.sectionId as string));
    }
    if (classTeacherSectionSet.size === 0 && userId) {
      const candidateKeys = [
        `user_class_teacher:${userId}`,
        `${tenantId}:user_class_teacher:${userId}`,
        ...(staff?.id ? [`user_class_teacher:${staff.id}`] : []),
      ];
      const setting = await this.prisma.platformSetting.findFirst({
        where: { key: { in: candidateKeys } },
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
            const cohortName = String(sec.cohort?.name || '').trim().toLowerCase();
            const fullLabel = `${cohortName} • ${sec.name}`.trim().toLowerCase();
            const secName = String(sec.name || '').trim().toLowerCase();
            const matches = labels.some((l) =>
              l === fullLabel ||
              l === secName ||
              (cohortName && l.includes(cohortName) && l.includes(secName)),
            );
            if (matches) {
              classTeacherSectionSet.add(sec.id);
            }
          }
        }
      }
    }
    const classTeacherSectionIds = Array.from(classTeacherSectionSet);

    return {
      isAdmin,
      userId,
      staffId: staff?.id || null,
      staffName: staff ? `${staff.firstName} ${staff.lastName || ''}`.trim() : null,
      departmentId: staff?.departmentId || null,
      hodDepartmentId: hodDept?.id || null,
      allocations,
      classTeacherSectionIds,
    };
  }

  /** Section ids in a department (through batch → program → department). */
  async getDepartmentSectionIds(tenantId: string, departmentId: string): Promise<string[]> {
    const sections = await this.prisma.section.findMany({
      where: { tenantId, cohort: { program: { departmentId } } },
      select: { id: true },
    });
    return sections.map((s) => s.id);
  }

  /**
   * Prisma OR-filter for records a non-admin may see: their own, their HOD department's,
   * and (when the model has a section) their class-teacher sections. Returns null for admins
   * (no filter). A user with no staff record gets a filter that matches nothing.
   */
  buildVisibilityFilter(
    scope: Awaited<ReturnType<FacultyService['getActorScope']>>,
    opts: { staffField: string; sectionField?: string; subjectRelation?: string; staffRelation?: string },
  ): any | null {
    if (scope.isAdmin) return null;
    const or: any[] = [];
    if (scope.staffId) or.push({ [opts.staffField]: scope.staffId });
    if (scope.hodDepartmentId) {
      if (opts.subjectRelation) or.push({ [opts.subjectRelation]: { departmentId: scope.hodDepartmentId } });
      if (opts.staffRelation) or.push({ [opts.staffRelation]: { departmentId: scope.hodDepartmentId } });
    }
    if (opts.sectionField && scope.classTeacherSectionIds.length) {
      or.push({ [opts.sectionField]: { in: scope.classTeacherSectionIds } });
    }
    if (!or.length) return { id: { in: [] } };
    return { OR: or };
  }

  /** Throws unless the user may see this class session (owner, HOD of its department, class teacher of its section, admin). */
  private async assertCanViewSession(
    tenantId: string,
    user: any,
    session: { staffId: string; sectionId?: string | null; subject?: { departmentId?: string | null } | null; staff?: { departmentId?: string | null } | null },
  ) {
    const scope = await this.getActorScope(tenantId, user);
    if (scope.isAdmin) return;
    if (scope.staffId && session.staffId === scope.staffId) return;
    if (
      scope.hodDepartmentId &&
      (session.subject?.departmentId === scope.hodDepartmentId || session.staff?.departmentId === scope.hodDepartmentId)
    ) {
      return;
    }
    if (session.sectionId && scope.classTeacherSectionIds.includes(session.sectionId)) return;
    throw new ForbiddenException('You can only open your own class sessions.');
  }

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

    // Defaulters counted only for the students this view covers.
    let defaulterSectionIds: string[] | null = null;

    if (departmentId) {
      defaulterSectionIds = await this.getDepartmentSectionIds(tenantId, departmentId);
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
      const own = await this.prisma.facultySubjectAllocation.findMany({
        where: { tenantId, staffId, sectionId: { not: null } },
        select: { sectionId: true },
      });
      defaulterSectionIds = Array.from(new Set(own.map((a) => a.sectionId as string)));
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
      defaulterSectionIds === null
        ? this.getCohortDefaulters(tenantId)
        : this.getCohortDefaulters(tenantId, undefined, undefined, true, defaulterSectionIds),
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

    // No identifier means no one to look up: never fall back to another staff member's record.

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

    const [ctAllocations, sectionCtRows] = staff?.id
      ? await Promise.all([
          this.prisma.facultySubjectAllocation.findMany({
            where: {
              tenantId,
              staffId: staff.id,
              isClassTeacher: true,
            },
            include: {
              subject: true,
            },
          }),
          this.prisma.sectionClassTeacher.findMany({
            where: {
              tenantId,
              staffId: staff.id,
              toDate: null,
            },
            include: {
              section: {
                include: {
                  cohort: { select: { name: true } },
                },
              },
            },
          }),
        ])
      : [[], []];

    const allocSections = ctAllocations
      .map((a) => a.cohortName || a.sectionId)
      .filter(Boolean) as string[];
    const sectionCtLabels = sectionCtRows
      .map((r) =>
        r.section?.cohort?.name && r.section?.name
          ? `${r.section.cohort.name} • ${r.section.name}`
          : r.section?.name || r.sectionId,
      )
      .filter(Boolean) as string[];
    const assignedSectionIds = Array.from(
      new Set([
        ...ctAllocations.map((a) => a.sectionId).filter(Boolean),
        ...sectionCtRows.map((r) => r.sectionId).filter(Boolean),
      ] as string[]),
    );
    const assignedSections = Array.from(new Set([...settingSections, ...allocSections, ...sectionCtLabels]));
    const isClassTeacher = hasCtGroup || ctAllocations.length > 0 || sectionCtRows.length > 0;

    return {
      isFaculty: Boolean(staff || matchedUser),
      isClassTeacher,
      isHOD,
      staffId: staff?.id || null,
      employeeCode: staff?.employeeCode || matchedUser?.employeeCode || null,
      name: staff ? `${staff.firstName || ''} ${staff.lastName || ''}`.trim() : (matchedUser?.name || 'Not set'),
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
  async findAllocations(
    tenantId: string,
    query?: { staffId?: string; subjectId?: string; departmentId?: string; sectionIds?: string[] },
  ) {

    const where: any = { tenantId };
    if (query?.staffId) where.staffId = query.staffId;
    if (query?.subjectId) where.subjectId = query.subjectId;
    if (query?.sectionIds) where.sectionId = { in: query.sectionIds };
    if (query?.departmentId) {
      where.OR = [
        { subject: { departmentId: query.departmentId } },
        { staff: { departmentId: query.departmentId } },
      ];
    }

    const allocations = await this.prisma.facultySubjectAllocation.findMany({
      where,
      include: {
        staff: { include: { department: { select: { id: true, name: true, code: true } } } },
        // D2: the marks screen shows the weightage box only when the regulation weights internals.
        subject: { include: { regulation: { select: { id: true, code: true, internalMethod: true } } } },
        section: { select: { id: true, name: true, currentEnrolled: true, _count: { select: { studentProfiles: { where: { status: 'Active' } } } } } },
        cohort: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Syllabus progress per allocation = completed ÷ planned lesson-plan sessions of that
    // faculty member for that subject. null when no lesson plan exists yet.
    const pairs = allocations.map((a) => ({ staffId: a.staffId, subjectId: a.subjectId }));
    const plans = pairs.length
      ? await this.prisma.lessonPlan.findMany({
          where: { tenantId, OR: pairs },
          select: { staffId: true, subjectId: true, plannedSessions: true, completedSessions: true },
        })
      : [];
    const sessionCounts = allocations.length
      ? await this.prisma.classSession.groupBy({
          by: ['allocationId'],
          where: { tenantId, allocationId: { in: allocations.map((a) => a.id) } },
          _count: { _all: true },
        })
      : [];
    const sessionsByAlloc = new Map(sessionCounts.map((s: any) => [s.allocationId, s._count._all]));

    const sectionIds = Array.from(new Set(allocations.map((a) => a.sectionId).filter(Boolean) as string[]));
    const electiveClassIds = Array.from(new Set(allocations.map((a: any) => a.electiveClassId).filter(Boolean) as string[]));
    const [stuCounts, elecCounts] = await Promise.all([
      sectionIds.length
        ? this.prisma.studentProfile.groupBy({
            by: ['sectionId'],
            where: { tenantId, sectionId: { in: sectionIds } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      electiveClassIds.length
        ? this.prisma.studentSubjectRegistration.groupBy({
            by: ['electiveClassId'],
            where: { tenantId, electiveClassId: { in: electiveClassIds }, status: 'APPROVED' },
            _count: { _all: true },
          })
        : Promise.resolve([]),
    ]);
    const stuCountBySection = new Map(stuCounts.map((s: any) => [s.sectionId, s._count._all]));
    const stuCountByElectiveClass = new Map(elecCounts.map((e: any) => [e.electiveClassId, e._count._all]));

    return allocations.map((a: any) => {
      const mine = plans.filter((p) => p.staffId === a.staffId && p.subjectId === a.subjectId);
      const planned = mine.reduce((sum, p) => sum + (p.plannedSessions || 0), 0);
      const completed = mine.reduce((sum, p) => sum + (p.completedSessions || 0), 0);
      const elecCount = a.electiveClassId ? stuCountByElectiveClass.get(a.electiveClassId) ?? 0 : null;
      return {
        ...a,
        isElectiveClass: Boolean(a.electiveClassId),
        electiveClassStudentCount: elecCount,
        section: a.section
          ? {
              ...a.section,
              _count: { students: stuCountBySection.get(a.sectionId) ?? a.section.currentEnrolled ?? 0 },
            }
          : a.section,
        sessionsTaken: sessionsByAlloc.get(a.id) || 0,
        plannedSessions: planned,
        completedSessions: completed,
        syllabusProgressPct: planned > 0 ? Number(((completed / planned) * 100).toFixed(1)) : null,
      };
    });
  }

  /**
   * Class teacher's "Batch Curriculum": every subject taught in a section and who teaches it.
   * Allowed for that section's class teacher, the HOD of its department, and admins.
   */
  async getSectionCurriculum(tenantId: string, user: any, sectionId: string) {
    if (!sectionId) throw new BadRequestException('Section is required.');
    const section = await this.prisma.section.findFirst({
      where: { id: sectionId, tenantId },
      include: { cohort: { include: { program: { select: { id: true, name: true, departmentId: true } } } } },
    });
    if (!section) throw new NotFoundException('Section not found.');

    const scope = await this.getActorScope(tenantId, user);
    const isHodOfSection = Boolean(
      scope.hodDepartmentId && section.cohort?.program?.departmentId === scope.hodDepartmentId,
    );
    if (!scope.isAdmin && !scope.classTeacherSectionIds.includes(sectionId) && !isHodOfSection) {
      throw new ForbiddenException('Only the class teacher of this section, its HOD or an administrator can view it.');
    }

    const allocations = await this.findAllocations(tenantId, { sectionIds: [sectionId] });
    return {
      section: {
        id: section.id,
        name: section.name,
        cohortName: section.cohort?.name || null,
        programName: section.cohort?.program?.name || null,
        currentEnrolled: section.currentEnrolled,
      },
      allocations,
    };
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

  /** A section has one class teacher: refuse if another staff member already holds it. */
  private async assertSingleClassTeacher(tenantId: string, sectionId: string, staffId: string) {
    const other = await this.prisma.facultySubjectAllocation.findFirst({
      where: { tenantId, sectionId, isClassTeacher: true, staffId: { not: staffId } },
      include: { staff: { select: { firstName: true, lastName: true } } },
    });
    if (other) {
      const who = `${other.staff?.firstName || ''} ${other.staff?.lastName || ''}`.trim();
      throw new ConflictException(`${who || 'Another faculty member'} is already class teacher of this section. Remove that first.`);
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
    const targetSubject = await this.prisma.subject.findFirst({
      where: { id: data.subjectId, tenantId },
      select: { id: true, code: true, regulationId: true },
    });
    if (targetSubject?.regulationId && section.cohort?.regulationId && targetSubject.regulationId !== section.cohort.regulationId) {
      throw new BadRequestException(
        `Regulation mismatch: subject ${targetSubject.code || ''} does not belong to batch "${section.cohort.name}"'s regulation.`,
      );
    }
    if (hodDepartmentId) {
      await this.verifyHodDepartmentAccess(tenantId, hodDepartmentId, data.staffId, data.subjectId);
    }
    const academicYear = data.academicYear || (await getActiveAcademicYear(this.prisma, tenantId))!.name;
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
    if (data.isClassTeacher) {
      await this.assertSingleClassTeacher(tenantId, section.id, data.staffId);
    }
    const created = await this.prisma.facultySubjectAllocation.create({
      data: {
        tenantId,
        staffId: data.staffId,
        subjectId: data.subjectId,
        cohortId: section.cohortId,
        sectionId: section.id,
        semesterId: data.semesterId || null,
        // Always derived from the chosen section so names can't drift from the real batch/section.
        cohortName: section.cohort ? `${section.cohort.name} • ${section.name}` : section.name,
        semesterName: data.semesterName || section.cohort?.semesterName || null,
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
    let targetCohortName: string | undefined;
    const sec = await this.prisma.section.findFirst({ where: { id: targetSectionId, tenantId }, include: { cohort: true } });
    if (!sec) throw new NotFoundException('Selected section not found in this institution.');
    if (data.sectionId && data.sectionId !== existing.sectionId) {
      targetCohortId = sec.cohortId;
      targetCohortName = sec.cohort ? `${sec.cohort.name} • ${sec.name}` : sec.name;
    }
    const targetSubjId = data.subjectId || existing.subjectId;
    const targetSubj = await this.prisma.subject.findFirst({
      where: { id: targetSubjId, tenantId },
      select: { id: true, code: true, regulationId: true },
    });
    if (targetSubj?.regulationId && sec.cohort?.regulationId && targetSubj.regulationId !== sec.cohort.regulationId) {
      throw new BadRequestException(
        `Regulation mismatch: subject ${targetSubj.code || ''} does not belong to batch "${sec.cohort.name}"'s regulation.`,
      );
    }
    const willBeClassTeacher = data.isClassTeacher !== undefined ? Boolean(data.isClassTeacher) : existing.isClassTeacher;
    if (willBeClassTeacher) {
      await this.assertSingleClassTeacher(tenantId, targetSectionId, existing.staffId);
    }
    const updated = await this.prisma.facultySubjectAllocation.update({
      where: { id },
      data: {
        ...(data.sectionId ? { sectionId: targetSectionId, cohortId: targetCohortId } : {}),
        ...(data.isClassTeacher !== undefined ? { isClassTeacher: Boolean(data.isClassTeacher) } : {}),
        ...(targetCohortName ? { cohortName: targetCohortName } : {}),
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
  async findSessions(
    tenantId: string,
    query?: { staffId?: string; subjectId?: string; cohortName?: string; departmentId?: string; sectionId?: string },
    user?: any,
  ) {

    const where: any = { tenantId };
    if (user) {
      const scope = await this.getActorScope(tenantId, user);
      const visible = this.buildVisibilityFilter(scope, {
        staffField: 'staffId',
        sectionField: 'sectionId',
        subjectRelation: 'subject',
        staffRelation: 'staff',
      });
      if (visible) where.AND = [visible];
    }
    if (query?.sectionId) where.sectionId = query.sectionId;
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

    const list = await this.prisma.classSession.findMany({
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
    // Method names on each class (no file or student look-ups for the list).
    return this.teachingMethods ? this.teachingMethods.decorateSessions(tenantId, list, { withFiles: false, withPeers: false }) : list;
  }

  async getSessionById(tenantId: string, id: string, user?: any) {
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
    if (user) await this.assertCanViewSession(tenantId, user, session);
    return this.teachingMethods ? (await this.teachingMethods.decorateSessions(tenantId, [session]))[0] : session;
  }

  static readonly ATTENDANCE_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'ON_LEAVE', 'ON_DUTY'];

  /**
   * Records a taught period with attendance. Faculty can only record for their own
   * allocation; staff, subject and section always come from that allocation, never the body.
   */
  async createSession(tenantId: string, data: any, user?: any) {
    const attendances = Array.isArray(data.attendances) ? data.attendances : [];
    if (!data.allocationId) throw new BadRequestException('Select the subject and section you are taking attendance for.');
    const topicTaught = String(data.topicTaught || '').trim();
    if (!topicTaught) throw new BadRequestException('Topic taught is required.');

    const alloc = await this.prisma.facultySubjectAllocation.findFirst({
      where: { id: data.allocationId, tenantId },
      include: { section: { include: { cohort: true } } },
    });
    if (!alloc) throw new NotFoundException('Allocation not found.');
    if (!alloc.sectionId) throw new BadRequestException('This allocation has no section assigned. Ask the HOD to set the section.');

    let isActorAdmin = false;
    if (user) {
      const scope = await this.getActorScope(tenantId, user);
      isActorAdmin = scope.isAdmin;
      if (!scope.isAdmin && alloc.staffId !== scope.staffId) {
        throw new ForbiddenException('You can only take attendance for your own allocated subject and section.');
      }
    }

    const sessionDate = data.sessionDate ? new Date(data.sessionDate) : new Date();
    if (Number.isNaN(sessionDate.getTime())) throw new BadRequestException('Invalid session date.');
    if (sessionDate.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
      throw new BadRequestException('Attendance cannot be recorded for a future date.');
    }
    if (!isActorAdmin) {
      const rules = await this.getAcademicRules(tenantId);
      const maxPastDays = rules.attendanceEditWindowDays ?? 7;
      const todayMidnight = new Date();
      todayMidnight.setHours(0, 0, 0, 0);
      const sessMidnight = new Date(sessionDate);
      sessMidnight.setHours(0, 0, 0, 0);
      const diffDays = Math.floor((todayMidnight.getTime() - sessMidnight.getTime()) / (24 * 60 * 60 * 1000));
      if (diffDays > maxPastDays) {
        throw new BadRequestException(
          `Attendance cannot be created for dates older than ${maxPastDays} day(s). Ask an administrator to override.`,
        );
      }
    }
    const periodNumber = Number(data.periodNumber);
    if (!Number.isInteger(periodNumber) || periodNumber < 1 || periodNumber > 12) {
      throw new BadRequestException('Period number must be between 1 and 12.');
    }

    // Every student must belong to the allocation's section; statuses must be valid.
    const normalized = attendances
      .filter((a: any) => a && a.studentId)
      .map((a: any) => ({
        studentId: String(a.studentId),
        status: String(a.status || '').toUpperCase(),
        remarks: a.remarks ? String(a.remarks).slice(0, 255) : null,
      }));
    for (const a of normalized) {
      if (!FacultyService.ATTENDANCE_STATUSES.includes(a.status)) {
        throw new BadRequestException(`Invalid attendance status "${a.status}".`);
      }
    }
    const ids: string[] = Array.from(new Set<string>(normalized.map((a: any) => a.studentId as string)));
    if (ids.length !== normalized.length) throw new BadRequestException('A student appears more than once.');
    if (ids.length) {
      const inSection = await this.prisma.studentProfile.count({
        where: { tenantId, id: { in: ids }, sectionId: alloc.sectionId },
      });
      if (inSection !== ids.length) {
        throw new ForbiddenException('Attendance can only be recorded for students of this section.');
      }
    }

    // One session per section, date and period.
    const dayStart = new Date(sessionDate);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);
    const clash = await this.prisma.classSession.findFirst({
      where: { tenantId, sectionId: alloc.sectionId, periodNumber, sessionDate: { gte: dayStart, lt: dayEnd } },
      select: { id: true },
    });
    if (clash) throw new BadRequestException(`Attendance for period ${periodNumber} on this date is already recorded for this section.`);

    // Teaching method, note, evidence and peer teachers (optional; old clients send none of them).
    const teachingData = await this.teachingFieldsFor(tenantId, alloc.sectionId, data);

    // Default students with an approved StudentLeaveRequest covering sessionDate to ON_LEAVE (unless explicitly marked PRESENT/LATE/ON_DUTY)
    const sessionDayDate = new Date(Date.UTC(sessionDate.getUTCFullYear(), sessionDate.getUTCMonth(), sessionDate.getUTCDate()));
    const approvedLeaves = ids.length > 0
      ? await this.prisma.studentLeaveRequest.findMany({
          where: {
            tenantId,
            studentId: { in: ids },
            status: 'Approved',
            fromDate: { lte: sessionDayDate },
            toDate: { gte: sessionDayDate },
          },
          select: { studentId: true, reason: true },
        })
      : [];
    const leaveByStudent = new Map<string, string>();
    for (const lv of approvedLeaves) {
      leaveByStudent.set(lv.studentId, lv.reason);
    }
    const finalAttendances = normalized.map((a) => {
      if (leaveByStudent.has(a.studentId) && !['PRESENT', 'LATE', 'ON_DUTY'].includes(a.status)) {
        return {
          ...a,
          status: 'ON_LEAVE',
          remarks: a.remarks || `Approved Leave: ${leaveByStudent.get(a.studentId)}`.slice(0, 255),
        };
      }
      return a;
    });

    const presentCount = finalAttendances.filter((a) => ['PRESENT', 'LATE', 'ON_DUTY'].includes(a.status)).length;
    const totalCount = finalAttendances.length;
    const resolvedSectionId = alloc.sectionId;
    const resolvedCohortName = alloc.section
      ? alloc.section.cohort?.name
        ? `${alloc.section.cohort.name} - ${alloc.section.name}`
        : alloc.section.name
      : alloc.cohortName || '';

    const createdSession = await this.prisma.$transaction(async (tx) => {
      const session = await tx.classSession.create({
        data: {
          tenantId,
          allocationId: alloc.id,
          sectionId: resolvedSectionId,
          staffId: alloc.staffId,
          subjectId: alloc.subjectId,
          cohortName: resolvedCohortName,
          sessionDate,
          periodNumber,
          topicTaught,
          totalStudents: totalCount,
          presentStudents: presentCount,
          status: 'COMPLETED',
          ...teachingData,
        },
      });

      if (finalAttendances.length > 0) {
        await tx.periodAttendance.createMany({
          data: finalAttendances.map((att) => ({
            tenantId,
            sessionId: session.id,
            studentId: att.studentId,
            status: att.status,
            remarks: att.remarks,
          })),
        });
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
    if (createdSession && this.teachingMethods) {
      return (await this.teachingMethods.decorateSessions(tenantId, [createdSession]))[0];
    }
    return createdSession;
  }

  async deleteSession(tenantId: string, id: string, user: any, reason?: string) {
    const session = await this.prisma.classSession.findFirst({
      where: { id, tenantId },
      include: {
        subject: { select: { id: true, code: true, name: true, departmentId: true } },
        section: { select: { id: true, name: true } },
        _count: { select: { attendances: true } },
      },
    });
    if (!session) throw new NotFoundException('Class session not found.');

    const scope = await this.getActorScope(tenantId, user);
    const isHodOfSubject = Boolean(scope.hodDepartmentId && session.subject?.departmentId === scope.hodDepartmentId);
    if (!scope.isAdmin && !isHodOfSubject && session.staffId !== scope.staffId) {
      throw new ForbiddenException('You can only delete your own class sessions.');
    }

    const markedCount = session._count?.attendances ?? 0;
    const trimmedReason = String(reason || '').trim();
    if (markedCount > 0 && !trimmedReason) {
      throw new BadRequestException('Attendance is already marked for this session. Please provide a reason to delete it.');
    }

    await this.prisma.$transaction(async (tx) => {
      if (markedCount > 0) {
        await tx.periodAttendance.deleteMany({ where: { sessionId: session.id, tenantId } });
      }
      await tx.classSession.delete({ where: { id: session.id } });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Class Sessions',
      action: 'CLASS_SESSION_DELETED',
      recordId: session.id,
      recordLabel: `Deleted session ${session.subject?.code || session.subjectId} (${formatDateDDMMYYYY(session.sessionDate)} P${session.periodNumber}) — ${markedCount} attendance row(s)${trimmedReason ? ` | Reason: ${trimmedReason}` : ''}`,
    });

    return { deleted: true, id: session.id, markedCount };
  }

  async getAttendanceReport(
    tenantId: string,
    query: { subjectId?: string; sectionId?: string; from?: string; to?: string },
    user: any,
  ) {
    const subjectId = String(query?.subjectId || '').trim();
    const sectionId = String(query?.sectionId || '').trim();
    if (!subjectId || !sectionId) {
      throw new BadRequestException('subjectId and sectionId are required for the attendance report.');
    }

    const [subject, section, scope] = await Promise.all([
      this.prisma.subject.findFirst({ where: { id: subjectId, tenantId }, select: { id: true, code: true, name: true, departmentId: true } }),
      this.prisma.section.findFirst({ where: { id: sectionId, tenantId }, select: { id: true, name: true, cohort: { select: { id: true, name: true } } } }),
      this.getActorScope(tenantId, user),
    ]);
    if (!subject || !section) throw new NotFoundException('Subject or section not found.');

    if (!scope.isAdmin) {
      const isHodOfSubject = Boolean(scope.hodDepartmentId && subject.departmentId === scope.hodDepartmentId);
      if (!isHodOfSubject) {
        const alloc = scope.staffId
          ? await this.prisma.facultySubjectAllocation.findFirst({
              where: { tenantId, staffId: scope.staffId, subjectId, sectionId },
              select: { id: true },
            })
          : null;
        if (!alloc) {
          throw new ForbiddenException('You do not have access to this subject/section attendance report.');
        }
      }
    }

    let dateBounds = istDateRangeBounds(query?.from, query?.to);
    if (!dateBounds) {
      const activeAy = await getActiveAcademicYear(this.prisma, tenantId);
      if (activeAy?.startDate) {
        dateBounds = { gte: new Date(activeAy.startDate) };
      }
    }
    const [sessions, students] = await Promise.all([
      this.prisma.classSession.findMany({
        where: {
          tenantId,
          subjectId,
          ...(sectionId ? { sectionId } : {}),
          ...(dateBounds ? { sessionDate: dateBounds } : {}),
        },
        orderBy: [{ sessionDate: 'asc' }, { periodNumber: 'asc' }],
        include: {
          attendances: { select: { studentId: true, status: true } },
        },
      }),
      sectionId
        ? this.prisma.studentProfile.findMany({
            where: {
              tenantId,
              sectionId,
              status: { notIn: ['Detained', 'Discontinued', 'Graduated', 'detained', 'discontinued', 'graduated'] },
            },
            orderBy: { rollNumber: 'asc' },
            select: { id: true, rollNumber: true, firstName: true, lastName: true },
          })
        : this.prisma.studentSubjectRegistration
            .findMany({
              where: { tenantId, subjectId, status: 'APPROVED' },
              include: {
                student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
              },
            })
            .then((regs) =>
              regs
                .map((r) => r.student)
                .filter(Boolean)
                .sort((a, b) => String(a.rollNumber || '').localeCompare(String(b.rollNumber || ''))),
            ),
    ]);

    const PRESENT_SET = new Set(['PRESENT', 'LATE', 'ON_DUTY']);
    const sessionSummaries = sessions.map((s) => ({
      id: s.id,
      date: s.sessionDate,
      dateLabel: formatDateDDMMYYYY(s.sessionDate),
      periodNumber: s.periodNumber,
      topic: s.topicTaught || '',
    }));

    const attBySession = new Map<string, Map<string, string>>();
    for (const s of sessions) {
      const m = new Map<string, string>();
      for (const a of s.attendances) {
        m.set(a.studentId, a.status);
      }
      attBySession.set(s.id, m);
    }

    const studentRows = students.map((st) => {
      const statuses: Record<string, string> = {};
      let presentCount = 0;
      let totalCount = 0;
      for (const s of sessions) {
        const status = attBySession.get(s.id)?.get(st.id) || '';
        statuses[s.id] = status;
        if (status) {
          totalCount += 1;
          if (PRESENT_SET.has(status.toUpperCase())) presentCount += 1;
        }
      }
      const percentage = totalCount > 0 ? Number(((presentCount / totalCount) * 100).toFixed(1)) : null;
      return {
        id: st.id,
        rollNumber: st.rollNumber,
        name: `${st.firstName} ${st.lastName || ''}`.trim(),
        statuses,
        presentCount,
        totalCount,
        percentage,
      };
    });

    return {
      subject,
      section,
      sessions: sessionSummaries,
      students: studentRows,
    };
  }

  // ========================================================
  // 4. CONTINUOUS ASSESSMENTS & MARKS
  // ========================================================
  async findAssessments(tenantId: string, query?: { subjectId?: string; cohortName?: string; sectionId?: string; scope?: string }, user?: any) {
    const andConditions: any[] = [{ tenantId }];
    if (user) {
      const scope = await this.getActorScope(tenantId, user);
      const asHod = String(query?.scope || '').toLowerCase() === 'hod' && Boolean(scope.hodDepartmentId);
      if (!scope.isAdmin && asHod) {
        // HOD review: every assessment of a subject owned by the HOD's department.
        andConditions.push({ subject: { departmentId: scope.hodDepartmentId } });
      } else if (!scope.isAdmin) {
        if (!scope.staffId) return [];
        const myAllocs = await this.prisma.facultySubjectAllocation.findMany({
          where: { tenantId, staffId: scope.staffId },
          select: { subjectId: true, sectionId: true },
        });
        const mySubjectIds = Array.from(new Set(myAllocs.map((a) => a.subjectId).filter(Boolean)));
        andConditions.push({
          OR: [
            { createdByStaffId: scope.staffId },
            ...(mySubjectIds.length > 0
              ? [{ createdByStaffId: null, subjectId: { in: mySubjectIds } }]
              : []),
          ],
        });
      }
    }
    if (query?.sectionId) {
      andConditions.push({ OR: [{ sectionId: query.sectionId }, { sectionId: null }] });
    }
    if (query?.subjectId) andConditions.push({ subjectId: query.subjectId });
    if (query?.cohortName) andConditions.push({ cohortName: { contains: query.cohortName, mode: 'insensitive' } });

    return this.prisma.continuousAssessment.findMany({
      where: andConditions.length === 1 ? andConditions[0] : { AND: andConditions },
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

    if (allowHod && assessment.subject?.departmentId) {
      // HOD is defined only by departments.headStaffId.
      const headOf = await this.prisma.department.findFirst({
        where: { tenantId, id: assessment.subject.departmentId, headStaffId: staff.id },
        select: { id: true },
      });
      if (headOf) return;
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

    const kind = String(data.kind || '').toUpperCase() === 'ASSIGNMENT' ? 'ASSIGNMENT' : 'INTERNAL';
    const name = String(data.name || '').trim();
    if (!name) throw new BadRequestException('Assessment name is required.');
    // Defaults come from the college's academic rules (Settings → Academic rules).
    const rules = await this.getAcademicRules(tenantId);
    const ruleSet = kind === 'ASSIGNMENT' ? rules.assignment : rules.internalAssessment;
    const maxMarks = data.maxMarks !== undefined && data.maxMarks !== '' ? Number(data.maxMarks) : ruleSet.maxMarks;
    const weightage = data.weightage !== undefined && data.weightage !== '' ? Number(data.weightage) : ruleSet.weightage;
    if (!Number.isFinite(maxMarks) || maxMarks <= 0 || maxMarks > 1000) {
      throw new BadRequestException('Maximum marks must be between 1 and 1000.');
    }
    if (!Number.isFinite(weightage) || weightage < 0 || weightage > 100) {
      throw new BadRequestException('Weightage must be between 0 and 100.');
    }

    const rawCos = data.coCodes ?? data.co_link ?? data.coLink ?? data.co_ids;
    const coCodes: string[] = Array.isArray(rawCos)
      ? Array.from(new Set(rawCos.map((c: any) => String(c || '').trim().toUpperCase()).filter(Boolean)))
      : typeof rawCos === 'string' && rawCos.trim()
      ? Array.from(new Set(rawCos.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean)))
      : [];
    const questionCoMap = Array.isArray(data.questionCoMap ?? data.questionCoMapJson)
      ? (data.questionCoMap ?? data.questionCoMapJson)
          .filter((q: any) => q && q.coCode)
          .map((q: any, idx: number) => ({
            label: String(q.label || `Q${idx + 1}`).trim(),
            coCode: String(q.coCode).trim().toUpperCase(),
            maxMarks: Number(q.maxMarks || 0) || 0,
          }))
      : [];
    const mergedCoCodes = Array.from(new Set([...coCodes, ...questionCoMap.map((q: any) => q.coCode)]));

    let attachmentFileId: string | null = null;
    let attachmentUrl: string | null = null;
    let attachmentName: string | null = null;
    if (data.attachmentFileId) {
      const file = await this.prisma.storedFile.findFirst({
        where: { id: String(data.attachmentFileId), tenantId },
        select: { id: true, originalName: true },
      });
      if (!file) throw new BadRequestException('Invalid attachment file.');
      attachmentFileId = file.id;
      attachmentUrl = `/files/${file.id}`;
      attachmentName = file.originalName;
    }

    const created = await this.prisma.continuousAssessment.create({
      data: {
        tenantId,
        subjectId,
        cohortId,
        sectionId,
        createdByStaffId,
        name,
        cohortName,
        kind,
        examType: data.examType || (kind === 'ASSIGNMENT' ? 'Assignment' : 'Internal Assessment'),
        maxMarks,
        weightage,
        attachmentFileId,
        attachmentUrl,
        attachmentName,
        coCodesJson: mergedCoCodes.length > 0 ? (mergedCoCodes as any) : undefined,
        questionCoMapJson: questionCoMap.length > 0 ? (questionCoMap as any) : undefined,
        assessmentDate: data.assessmentDate ? new Date(data.assessmentDate) : new Date(),
        academicYear: (await getActiveAcademicYear(this.prisma, tenantId, true))?.name ?? null,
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

  async getAssessmentMarks(tenantId: string, assessmentId: string, studentId?: string, user?: any) {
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
    if (user) {
      const scope = await this.getActorScope(tenantId, user);
      const canView =
        scope.isAdmin ||
        (scope.staffId && assessment.createdByStaffId === scope.staffId) ||
        scope.allocations.some(
          (a) => a.subjectId === assessment.subjectId && (!assessment.sectionId || a.sectionId === assessment.sectionId),
        ) ||
        (scope.hodDepartmentId && assessment.subject?.departmentId === scope.hodDepartmentId) ||
        (assessment.sectionId && scope.classTeacherSectionIds.includes(assessment.sectionId));
      if (!canView) throw new ForbiddenException('You can only view marks for your own subjects and sections.');
    }
    return assessment;
  }

  async saveAssessmentMarks(tenantId: string, assessmentId: string, marks: any[], user?: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
      include: { subject: { select: { departmentId: true, code: true, name: true } } },
    });
    if (!assessment) throw new NotFoundException('Assessment not found.');
    if (String(assessment.status || '').toUpperCase() === 'LOCKED') {
      throw new ForbiddenException('Marks are locked for this assessment. Unlock them with a reason before editing.');
    }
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
      const isBlank = m.score === '' || m.score === null || m.score === undefined;
      if (isBlank) {
        // Leave blank marks empty (not 0) so averages and CO attainment exclude them.
        return this.prisma.continuousAssessmentMark.deleteMany({
          where: {
            tenantId,
            assessmentId,
            studentId: m.studentId,
          },
        });
      }
      const scoreVal = Number(m.score);
      if (!Number.isFinite(scoreVal) || scoreVal < 0 || scoreVal > maxMarks) {
        throw new BadRequestException(`Score must be between 0 and ${maxMarks}.`);
      }
      const qScores = m.questionScores ?? m.questionScoresJson;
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
          questionScoresJson: qScores && typeof qScores === 'object' ? (qScores as any) : undefined,
          remarks: m.remarks || null,
        },
        update: {
          score: scoreVal,
          questionScoresJson: qScores && typeof qScores === 'object' ? (qScores as any) : undefined,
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
      recordLabel: `${assessment.subject?.code ? `${assessment.subject.code} — ` : ''}${assessment.name} (${marks.length} student(s))`,
      newValue: `${marks.length} records`,
      performedBy: user?.email || user?.name || user?.id || user?.userId || user?.sub || undefined,
    });
    return this.getAssessmentMarks(tenantId, assessmentId);
  }

  async lockAssessment(tenantId: string, id: string, locked: boolean, reason?: string, user?: any) {
    const existing = await this.prisma.continuousAssessment.findFirst({
      where: { id, tenantId },
      include: { subject: { select: { code: true, name: true } } },
    });
    if (!existing) throw new NotFoundException('Assessment not found.');
    if (user) {
      // Approve & Lock (and unlock) is for the HOD of the subject's department or an admin only.
      const scope = await this.getActorScope(tenantId, user);
      if (!scope.isAdmin) {
        const subj = await this.prisma.subject.findFirst({
          where: { id: existing.subjectId, tenantId },
          select: { departmentId: true },
        });
        if (!scope.hodDepartmentId || !subj?.departmentId || subj.departmentId !== scope.hodDepartmentId) {
          throw new ForbiddenException('Only the HOD of this subject\'s department or an admin can lock or unlock marks.');
        }
      }
    }
    if (!locked && !String(reason || '').trim()) {
      throw new BadRequestException('A reason is required to unlock marks.');
    }
    const nextStatus = locked ? 'LOCKED' : 'ACTIVE';
    const updated = await this.prisma.continuousAssessment.update({
      where: { id: existing.id },
      data: { status: nextStatus },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations & Marks',
      subModule: 'Marks Lock',
      action: locked ? 'LOCK' : 'UNLOCK',
      recordId: existing.id,
      recordLabel: `${existing.subject?.code || ''} ${existing.name} (${existing.cohortName || ''})`.trim(),
      fieldChanged: 'status',
      oldValue: existing.status,
      newValue: `${nextStatus} (${String(reason || '').trim() || (locked ? 'Marks finalized and locked' : 'Unlocked')})`,
      performedBy: user?.name || user?.email || undefined,
    });
    return updated;
  }

  async deleteAssessment(tenantId: string, id: string, user?: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id, tenantId },
      include: { subject: { select: { departmentId: true, code: true, name: true } } },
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
  async findLessonPlans(tenantId: string, query?: { subjectId?: string; staffId?: string }, user?: any) {

    const where: any = { tenantId };
    if (user) {
      const scope = await this.getActorScope(tenantId, user);
      const visible = this.buildVisibilityFilter(scope, {
        staffField: 'staffId',
        subjectRelation: 'subject',
        staffRelation: 'staff',
      });
      if (visible) {
        // Class teachers also see the plans of subjects taught in their sections.
        if (scope.classTeacherSectionIds.length && visible.OR) {
          const sectionAllocs = await this.prisma.facultySubjectAllocation.findMany({
            where: { tenantId, sectionId: { in: scope.classTeacherSectionIds } },
            select: { staffId: true, subjectId: true },
          });
          visible.OR.push(...sectionAllocs.map((a) => ({ staffId: a.staffId, subjectId: a.subjectId })));
        }
        where.AND = [visible];
      }
    }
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

  static readonly LESSON_PLAN_STATUSES = ['PLANNED', 'IN_PROGRESS', 'COMPLETED'];

  /** Owner, HOD of the subject's department, or admin may change a lesson plan. */
  private async assertCanEditLessonPlan(tenantId: string, user: any, plan: { staffId: string; subjectId: string }) {
    const scope = await this.getActorScope(tenantId, user);
    if (scope.isAdmin) return scope;
    if (scope.staffId && plan.staffId === scope.staffId) return scope;
    if (scope.hodDepartmentId) {
      const subject = await this.prisma.subject.findFirst({
        where: { id: plan.subjectId, tenantId },
        select: { departmentId: true },
      });
      if (subject?.departmentId === scope.hodDepartmentId) return scope;
    }
    throw new ForbiddenException('You can only change your own lesson plans.');
  }

  async createLessonPlan(tenantId: string, data: any, user?: any) {
    const topicTitle = String(data.topicTitle || '').trim();
    if (!topicTitle) throw new BadRequestException('Topic title is required.');
    if (!data.subjectId) throw new BadRequestException('Subject is required.');

    let staffId: string | null = null;
    if (user) {
      const scope = await this.getActorScope(tenantId, user);
      if (scope.isAdmin && data.staffId) {
        staffId = data.staffId;
      } else {
        if (!scope.staffId) throw new ForbiddenException('Staff profile not linked to your account.');
        if (!scope.allocations.some((a) => a.subjectId === data.subjectId)) {
          throw new ForbiddenException('You can only plan lessons for subjects allocated to you.');
        }
        staffId = scope.staffId;
      }
    } else {
      staffId = data.staffId || null;
    }
    if (!staffId) throw new BadRequestException('Faculty member is required.');

    const plannedSessions = Number(data.plannedSessions);
    if (!Number.isInteger(plannedSessions) || plannedSessions < 1 || plannedSessions > 200) {
      throw new BadRequestException('Planned sessions must be a whole number between 1 and 200.');
    }
    const unitNumber = Number(data.unitNumber);
    if (!Number.isInteger(unitNumber) || unitNumber < 1 || unitNumber > 50) {
      throw new BadRequestException('Unit number must be a whole number between 1 and 50.');
    }

    const created = await this.prisma.lessonPlan.create({
      data: {
        tenantId,
        subjectId: data.subjectId,
        staffId,
        unitNumber,
        unitTitle: data.unitTitle ? String(data.unitTitle).trim() : null,
        topicTitle,
        plannedSessions,
        completedSessions: 0,
        status: 'PLANNED',
        ...(data.plannedMethodCodes !== undefined && this.teachingMethods
          ? { plannedMethodCodes: await this.teachingMethods.validateCodes(tenantId, data.plannedMethodCodes, 'Planned method') }
          : {}),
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

  async updateLessonPlan(tenantId: string, id: string, data: any, user?: any) {
    const existing = await this.prisma.lessonPlan.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('Lesson plan not found.');
    if (user) await this.assertCanEditLessonPlan(tenantId, user, existing);

    let completedSessions = existing.completedSessions;
    if (data.completedSessions !== undefined) {
      completedSessions = Number(data.completedSessions);
      if (!Number.isInteger(completedSessions) || completedSessions < 0 || completedSessions > existing.plannedSessions) {
        throw new BadRequestException(`Completed sessions must be between 0 and ${existing.plannedSessions}.`);
      }
    }
    let status = existing.status;
    if (data.status !== undefined) {
      status = String(data.status).toUpperCase();
      if (!FacultyService.LESSON_PLAN_STATUSES.includes(status)) {
        throw new BadRequestException('Status must be PLANNED, IN_PROGRESS or COMPLETED.');
      }
    } else if (data.completedSessions !== undefined) {
      status = completedSessions >= existing.plannedSessions ? 'COMPLETED' : completedSessions > 0 ? 'IN_PROGRESS' : 'PLANNED';
    }
    if (status === 'COMPLETED') completedSessions = existing.plannedSessions;

    const updated = await this.prisma.lessonPlan.update({
      where: { id },
      data: {
        completedSessions,
        status,
        completionDate: status === 'COMPLETED' ? existing.completionDate || new Date() : null,
        ...(data.plannedMethodCodes !== undefined && this.teachingMethods
          ? { plannedMethodCodes: await this.teachingMethods.validateCodes(tenantId, data.plannedMethodCodes, 'Planned method') }
          : {}),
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

  async deleteLessonPlan(tenantId: string, id: string, user?: any) {
    const existing = await this.prisma.lessonPlan.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('Lesson plan not found.');
    if (user) await this.assertCanEditLessonPlan(tenantId, user, existing);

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
    const whereStudent: any = {
      tenantId,
      status: { notIn: ['Detained', 'Discontinued', 'Graduated', 'detained', 'discontinued', 'graduated'] },
    };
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

    const [students, rules] = await Promise.all([
      this.prisma.studentProfile.findMany({
        where: whereStudent,
        include: {
          cohort: { select: { name: true } },
          section: { select: { name: true } },
          periodAttendances: { select: { status: true } },
          continuousAssessmentMarks: {
            include: {
              assessment: {
                include: { subject: true },
              },
            },
          },
        },
        orderBy: [{ rollNumber: 'asc' }],
        take: 1000,
      }),
      this.getAcademicRules(tenantId),
    ]);
    const threshold = rules.attendanceThresholdPct;
    const [attMap, parentLinks, feeTotals] = await Promise.all([
      getAttendanceForStudents(
        this.prisma,
        tenantId,
        students.map((s) => s.id),
        { allowNoActiveYear: true },
      ),
      students.length > 0
        ? this.prisma.parentProfile.findMany({
            where: { tenantId, studentId: { in: students.map((s) => s.id) } },
            select: { studentId: true },
          })
        : Promise.resolve([]),
      students.length > 0
        ? this.prisma.studentInvoice.groupBy({
            by: ['studentId'],
            where: { tenantId, studentId: { in: students.map((s) => s.id) }, balanceAmount: { gt: 0 } },
            _sum: { balanceAmount: true },
          })
        : Promise.resolve([]),
    ]);
    const parentStudentSet = new Set(parentLinks.map((p) => p.studentId));
    const feeDueMap = new Map<string, number>((feeTotals as any[]).map((f: any) => [f.studentId, Number(f._sum?.balanceAmount || 0)]));

    return students.map((s) => {
      const att = attMap.get(s.id);
      const totalAtt = att?.overall.classesHeld ?? 0;
      const presentAtt = att?.overall.present ?? 0;
      // No classes recorded yet -> no percentage (shown as "No data"), never a made-up value.
      const attendancePct = totalAtt > 0 ? att!.overall.percentage : null;

      const scoreAgg: Record<string, { got: number; max: number }> = {};
      s.continuousAssessmentMarks.forEach((m) => {
        const subCode = m.assessment?.subject?.code || m.assessment?.subject?.name;
        if (!subCode) return;
        if (!scoreAgg[subCode]) scoreAgg[subCode] = { got: 0, max: 0 };
        scoreAgg[subCode].got += Number(m.score || 0);
        scoreAgg[subCode].max += Number(m.assessment?.maxMarks || 0);
      });
      const scores: Record<string, string> = {};
      for (const [k, v] of Object.entries(scoreAgg)) {
        scores[k] = v.max > 0 ? `${v.got}/${v.max}` : `${v.got}`;
      }

      return {
        id: s.id,
        roll_number: s.rollNumber,
        name: `${s.firstName} ${s.lastName || ''}`.trim(),
        email: s.email,
        cohort_name: s.cohort?.name || '',
        section_name: s.section?.name || '',
        section_id: s.sectionId || null,
        attendance_pct: attendancePct,
        present: presentAtt,
        total: totalAtt,
        threshold_pct: threshold,
        isDefaulter: Boolean(att?.overall.shortage),
        pendingFeeAmount: feeDueMap.get(s.id) || 0,
        isFeeDefaulter: (feeDueMap.get(s.id) || 0) > 0,
        hasParent: parentStudentSet.has(s.id),
        setupIssue: att?.setupIssue || null,
        scores,
      };
    });
  }

  /**
   * In-app attendance warning to a student and their linked parents. Only the class teacher of
   * the student's section, the HOD of its department, or an admin can send it.
   */
  async sendAttendanceWarning(tenantId: string, user: any, studentId: string) {
    if (!studentId) throw new BadRequestException('Student is required.');
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: {
        id: true,
        userId: true,
        firstName: true,
        lastName: true,
        sectionId: true,
        cohort: { select: { program: { select: { departmentId: true } } } },
        periodAttendances: { select: { status: true } },
      },
    });
    if (!student) throw new NotFoundException('Student not found.');

    const scope = await this.getActorScope(tenantId, user);
    const isHodOfStudent = Boolean(
      scope.hodDepartmentId && student.cohort?.program?.departmentId === scope.hodDepartmentId,
    );
    const isClassTeacher = Boolean(student.sectionId && scope.classTeacherSectionIds.includes(student.sectionId));
    if (!scope.isAdmin && !isClassTeacher && !isHodOfStudent) {
      throw new ForbiddenException('Only the class teacher, HOD or an administrator can send this warning.');
    }

    const att = await getStudentAttendance(this.prisma, tenantId, studentId);
    const total = att.overall.classesHeld;
    const present = att.overall.present;
    if (total === 0) throw new BadRequestException('No attendance has been recorded for this student yet.');
    const pct = att.overall.percentage;
    const attendanceThresholdPct = att.rules.attendanceThresholdPct;
    if (!att.overall.shortage) {
      throw new BadRequestException(`This student's attendance (${pct}%) is not below ${attendanceThresholdPct}%.`);
    }

    const parents = await this.prisma.parentProfile.findMany({
      where: { tenantId, studentId, userId: { not: null } },
      select: { userId: true },
    });
    const name = `${student.firstName} ${student.lastName || ''}`.trim();
    const sender = scope.staffName || 'Your class teacher';
    const recipients: { userId: string; message: string }[] = [];
    if (student.userId) {
      recipients.push({
        userId: student.userId,
        message: `Your attendance is ${pct}% (${present}/${total} periods), below the required ${attendanceThresholdPct}%. Please meet ${sender}.`,
      });
    }
    for (const p of parents) {
      recipients.push({
        userId: p.userId as string,
        message: `${name}'s attendance is ${pct}% (${present}/${total} periods), below the required ${attendanceThresholdPct}%. Sent by ${sender}.`,
      });
    }
    if (!recipients.length) throw new BadRequestException('This student and their parents have no login accounts to notify.');

    await this.prisma.notification.createMany({
      data: recipients.map((r) => ({
        tenantId,
        userId: r.userId,
        title: 'Attendance warning',
        message: r.message,
        type: 'attendance',
      })),
    });
    await this.auditService?.log({
      tenantId,
      module: 'Faculty Workspace',
      subModule: 'Class Teacher Monitor',
      action: 'CREATE',
      recordId: studentId,
      recordLabel: `Attendance warning sent: ${name} (${pct}%)`,
    });
    return { success: true, notified: recipients.length, parents: parents.length, attendancePct: pct };
  }

  // ========================================================
  // 7. FACULTY TIMETABLE
  // ========================================================
  async getTimetable(
    tenantId: string,
    query?: { staffId?: string; departmentId?: string; day?: string; sectionIds?: string[] },
  ) {

    const where: any = { tenantId };
    if (query?.sectionIds) {
      where.sectionId = { in: query.sectionIds };
    } else if (query?.departmentId) {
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
      // Own slots, plus slots of the exact subject + section pairs allocated to this faculty
      // (a subject taught in several sections by different faculty must not leak across).
      const pairs = allocs
        .filter((a) => a.subjectId && a.sectionId)
        .map((a) => ({ subjectId: a.subjectId, sectionId: a.sectionId }));
      where.OR = [{ staffId: query.staffId }, ...pairs];
    }

    if (query?.day && query.day !== 'All') {
      const cleanDay = query.day.trim();
      const prefix = cleanDay.substring(0, 3);
      where.day = { startsWith: prefix, mode: 'insensitive' };
    }

    const slots = await this.prisma.timetableSlot.findMany({
      where: { ...where, archivedAt: null },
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
      staff_name: s.staff ? `${s.staff.firstName} ${s.staff.lastName || ''}`.trim() : 'Not assigned',
    }));
  }

  // ========================================================
  // 8. FACULTY LEAVES
  // ========================================================
  async findLeaves(
    tenantId: string,
    query?: { staffId?: string; status?: string; search?: string; departmentId?: string },
  ) {

    const where: any = { tenantId };
    if (query?.staffId) where.staffId = query.staffId;
    if (query?.departmentId) where.staff = { departmentId: query.departmentId };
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
      staff_id: l.staffId,
      full_name: `${l.staff.firstName} ${l.staff.lastName || ''}`.trim(),
      employee_code: l.staff.employeeCode,
      department: l.staff.department?.name || 'Not set',
      leave_type: l.leaveType,
      start_date: l.startDate.toISOString().split('T')[0],
      end_date: l.endDate.toISOString().split('T')[0],
      days: l.daysCount,
      reason: l.reason,
      status: l.status.charAt(0).toUpperCase() + l.status.slice(1),
      approved_by: l.approvedBy || null,
      remarks: l.approvedBy || (l.status === 'pending' ? 'Awaiting HOD approval' : 'Processed'),
      createdAt: l.createdAt,
    }));
  }

  /**
   * Who sees which staff leaves: own always; HOD → their department; hr_leaves or admin → all.
   * Returns the filter to pass to findLeaves.
   */
  async resolveLeaveListScope(tenantId: string, user: any, wantAll: boolean, staffIdParam?: string) {
    const scope = await this.getActorScope(tenantId, user);
    if (scope.isAdmin) return { staffId: staffIdParam || undefined };
    const userId = scope.userId;
    const hasHr = userId ? await this.access.hasAnyPermission(tenantId, userId, ['hr_leaves']).catch(() => false) : false;
    if (wantAll && hasHr) return { staffId: staffIdParam || undefined };
    if (wantAll && scope.hodDepartmentId) {
      return { departmentId: scope.hodDepartmentId, staffId: staffIdParam || undefined };
    }
    if (wantAll) throw new ForbiddenException('Only the HOD or HR can view other staff leave applications.');
    return { staffId: scope.staffId || '00000000-0000-0000-0000-000000000000' };
  }

  async getMyLeaveBalance(tenantId: string, staffId: string, year?: number) {
    return getLeaveBalance(this.prisma, tenantId, staffId, year);
  }

  async applyLeave(tenantId: string, data: any) {
    const staffId = data.staffId;
    if (!staffId) {
      throw new BadRequestException('A linked staff profile is required to apply for leave.');
    }
    const leaveType = String(data.leave_type || data.leaveType || '').trim();
    if (!leaveType) throw new BadRequestException('Leave type is required.');
    const reason = String(data.reason || '').trim();
    if (!reason) throw new BadRequestException('Reason is required.');

    const start = new Date(data.start_date || data.startDate);
    const end = new Date(data.end_date || data.endDate || data.start_date || data.startDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new BadRequestException('Valid start and end dates are required.');
    }
    if (end < start) throw new BadRequestException('End date cannot be before start date.');
    // Days are always worked out from the dates (inclusive), never taken from the form.
    const daysCount = Math.round((end.getTime() - start.getTime()) / (1000 * 3600 * 24)) + 1;
    if (daysCount > 90) throw new BadRequestException('A single leave application cannot exceed 90 days.');
    // Leave types and yearly quotas from HR → HR Settings (only when the college has set them up).
    await assertLeaveAllowed(this.prisma, tenantId, staffId, leaveType, start, daysCount);

    const overlap = await this.prisma.leaveApplication.findFirst({
      where: {
        tenantId,
        staffId,
        status: { in: ['pending', 'approved'] },
        startDate: { lte: end },
        endDate: { gte: start },
      },
      select: { id: true },
    });
    if (overlap) throw new BadRequestException('You already have a pending or approved leave for these dates.');

    const created = await this.prisma.leaveApplication.create({
      data: {
        tenantId,
        staffId,
        leaveType,
        startDate: start,
        endDate: end,
        daysCount,
        reason,
        status: 'pending',
        approvedBy: null,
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

    // In-app notice to the HOD of the applicant's department (not to the applicant if they are the HOD).
    const dept = created.staff?.departmentId
      ? await this.prisma.department.findFirst({
          where: { tenantId, id: created.staff.departmentId },
          select: { headStaffId: true },
        }).catch(() => null)
      : null;
    const hod = dept?.headStaffId
      ? await this.prisma.staffProfile.findFirst({ where: { tenantId, id: dept.headStaffId }, select: { userId: true } })
      : null;
    const hodUserId = hod?.userId;
    if (hodUserId && dept?.headStaffId !== staffId) {
      const who = `${created.staff?.firstName || ''} ${created.staff?.lastName || ''}`.trim();
      await this.prisma.notification
        .create({
          data: {
            tenantId,
            userId: hodUserId,
            title: 'Leave request awaiting your approval',
            message: `${who} applied for ${created.leaveType} (${daysCount} day${daysCount > 1 ? 's' : ''}) from ${formatDmy(start)} to ${formatDmy(end)}.`,
            type: 'leave',
          },
        })
        .catch(() => null);
    }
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

    const norm = String(status || '').toLowerCase();
    if (norm !== 'approved' && norm !== 'rejected') {
      throw new BadRequestException('Status must be Approved or Rejected.');
    }
    if (leave.status !== 'pending') {
      throw new BadRequestException(`This leave has already been ${leave.status}.`);
    }

    const scope = await this.getActorScope(tenantId, user);
    const isAdmin = scope.isAdmin;
    const userId = scope.userId;
    if (scope.staffId && scope.staffId === leave.staffId) {
      throw new ForbiddenException('You cannot approve or reject your own leave.');
    }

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
        status: norm,
        approvedBy: approverName,
      },
      include: {
        staff: true,
      },
    });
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
    if (updated.staff?.userId) {
      await this.prisma.notification
        .create({
          data: {
            tenantId,
            userId: updated.staff.userId,
            title: `Leave ${norm === 'approved' ? 'approved' : 'rejected'}`,
            message: `Your ${updated.leaveType} from ${formatDmy(updated.startDate)} to ${formatDmy(updated.endDate)} was ${norm} by ${approverName}.`,
            type: 'leave',
          },
        })
        .catch(() => null);
    }
    return updated;
  }

  async deleteLeave(tenantId: string, id: string, user?: any) {
    const leave = await this.prisma.leaveApplication.findFirst({
      where: { id, tenantId },
    });
    if (!leave) throw new NotFoundException('Leave application not found.');
    if (user) {
      const scope = await this.getActorScope(tenantId, user);
      const hasHr = scope.userId
        ? await this.access.hasAnyPermission(tenantId, scope.userId, ['hr_leaves']).catch(() => false)
        : false;
      if (!scope.isAdmin && !hasHr) {
        if (leave.staffId !== scope.staffId) throw new ForbiddenException('You can only cancel your own leave.');
        if (leave.status !== 'pending') {
          throw new BadRequestException('Only a pending leave can be cancelled. Ask your HOD to change a decided leave.');
        }
      }
    }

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
      qualification: p.qualification || '—',
      experienceYears: p.experienceYears,
      status: p.status === 'active' ? 'Active' : 'On Leave',
      allocatedCourses: Array.from(new Set(p.facultySubjectAllocations.map((a) => a.subject.code))),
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
      const [allocs, ctRows] = await Promise.all([
        this.prisma.facultySubjectAllocation.findMany({
          where: { tenantId, staffId: staff.id, isClassTeacher: true, sectionId: { not: null } },
          select: { sectionId: true },
        }),
        this.prisma.sectionClassTeacher.findMany({
          where: { tenantId, staffId: staff.id, toDate: null },
          select: { sectionId: true },
        }),
      ]);
      for (const a of allocs) {
        if (a.sectionId) sectionIdSet.add(a.sectionId);
      }
      for (const ct of ctRows) {
        if (ct.sectionId) sectionIdSet.add(ct.sectionId);
      }
    }

    // Also resolve PlatformSetting `user_class_teacher:<userId>` (e.g. ["A • A"] or section name)
    if (userId) {
      const candidateKeys = [
        `user_class_teacher:${userId}`,
        `${tenantId}:user_class_teacher:${userId}`,
        ...(staff?.id ? [`user_class_teacher:${staff.id}`] : []),
      ];
      const setting = await this.prisma.platformSetting.findFirst({
        where: { key: { in: candidateKeys } },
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
        attachmentFile: {
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
        },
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
        attachmentFile: {
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
        },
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
        const rangeStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate(), 0, 0, 0, 0));
        const rangeEnd = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate(), 23, 59, 59, 999));

        await tx.periodAttendance.updateMany({
          where: {
            tenantId,
            studentId: leave.studentId,
            status: 'ABSENT',
            session: {
              sessionDate: { gte: rangeStart, lte: rangeEnd },
            },
          },
          data: {
            status: 'ON_LEAVE',
            remarks: `Approved Leave: ${leave.reason}`.slice(0, 255),
          },
        });
      }

      if (leave.student.userId) {
        const fromStr = formatDmy(leave.fromDate);
        const toStr = formatDmy(leave.toDate);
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
    // Version 1.1: leave decision SMS to the student and parent (only when the college switched it on).
    if (this.sms) {
      const sms = this.sms;
      const fromText = new Date(leave.fromDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' });
      setTimeout(async () => {
        const to = await sms.studentAndParentRecipients(tenantId, [leave.student.id]).catch(() => []);
        await sms.sendEvent(tenantId, 'LEAVE_DECISION', to, [leave.student.firstName || 'Student', fromText, decision.toLowerCase()]);
      }, 0);
    }

    return updated;
  }

  async getApprovedStudentLeavesForDate(tenantId: string, dateStr?: string, user?: any) {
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
      select: { studentId: true, sessions: true, reason: true, student: { select: { sectionId: true } } },
    });

    // Faculty see leave only for students in sections they teach, class-teach or head (HOD).
    // The leave reason (often medical) is shown only to the class teacher, the HOD and admins.
    const scope = await getStaffSectionScope(this.prisma, tenantId, user);
    return rows
      .filter((r) => scope.unrestricted || (r.student?.sectionId && scope.viewSectionIds.has(r.student.sectionId)))
      .map((r) => {
        const canSeeReason =
          scope.unrestricted || (r.student?.sectionId ? scope.correctSectionIds.has(r.student.sectionId) : false);
        return { studentId: r.studentId, sessions: r.sessions, ...(canSeeReason ? { reason: r.reason } : {}) };
      });
  }

  async getFeedbackSummary(tenantId: string, user: any) {
    const staff = user?.id
      ? await this.prisma.staffProfile.findFirst({
          where: { tenantId, OR: [{ userId: user.id }, ...(user.email ? [{ email: { equals: user.email, mode: 'insensitive' as const } }] : [])] },
          select: { id: true, firstName: true, lastName: true },
        })
      : null;

    if (!staff) {
      return { totalResponses: 0, averageRating: 0, subjects: [] };
    }

    const allocs = await this.prisma.facultySubjectAllocation.findMany({
      where: { tenantId, staffId: staff.id },
      select: { subjectId: true },
    });
    const subjectIds = Array.from(new Set(allocs.map((a) => a.subjectId).filter(Boolean)));
    const staffFullName = `${staff.firstName} ${staff.lastName || ''}`.trim();
    if (subjectIds.length === 0 && !staffFullName) {
      return { totalResponses: 0, averageRating: 0, subjects: [] };
    }

    const rows = await this.prisma.studentFeedback.findMany({
      where: {
        tenantId,
        OR: [
          ...(staffFullName ? [{ facultyName: { equals: staffFullName, mode: 'insensitive' as const } }] : []),
          ...(subjectIds.length > 0 && staffFullName
            ? [{ subjectId: { in: subjectIds }, facultyName: null }]
            : []),
        ],
      },
      select: {
        id: true,
        subjectId: true,
        subjectName: true,
        rating: true,
        comments: true,
      },
    });

    const MIN_ANONYMOUS_RESPONSES = 3;
    const bySubject = new Map<string, { subjectName: string; count: number; sumRating: number; comments: Array<{ rating: number; comment: string }> }>();
    for (const r of rows) {
      const key = r.subjectId || r.subjectName;
      if (!bySubject.has(key)) {
        bySubject.set(key, { subjectName: r.subjectName, count: 0, sumRating: 0, comments: [] });
      }
      const entry = bySubject.get(key)!;
      entry.count += 1;
      entry.sumRating += Number(r.rating || 0);
      if (r.comments) {
        entry.comments.push({ rating: Number(r.rating || 0), comment: r.comments });
      }
    }

    const totalResponses = rows.length;
    const averageRating = totalResponses >= MIN_ANONYMOUS_RESPONSES
      ? Number((rows.reduce((s, r) => s + Number(r.rating || 0), 0) / totalResponses).toFixed(2))
      : 0;

    return {
      totalResponses,
      averageRating,
      subjects: Array.from(bySubject.values()).map((s) => ({
        subjectName: s.subjectName,
        responses: s.count,
        averageRating: s.count >= MIN_ANONYMOUS_RESPONSES ? Number((s.sumRating / s.count).toFixed(2)) : 0,
        comments: s.count >= MIN_ANONYMOUS_RESPONSES ? s.comments : [],
      })),
    };
  }
}
