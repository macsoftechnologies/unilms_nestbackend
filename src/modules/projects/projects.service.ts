import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AccessService } from '../../common/access/access.service';
import { AuditService } from '../../common/audit/audit.service';
import { HOD_GROUP_NAME } from '../../common/constants/standard-access-groups';
import { formatDateDDMMYYYY } from '../../common/helpers/export.helper';

/**
 * Teaching methods Phase 3: student projects (mini, major, capstone, course projects).
 * HOD/admin set up a project cycle with review stages; students form a team and propose a project;
 * a guide approves it and enters review marks; a panel marks the final review.
 * Works for every kind of college: "project" can be a lab project, a field study, a business plan or a dissertation.
 */
export const PROJECT_TYPES = ['MINI', 'MAJOR', 'CAPSTONE', 'COURSE', 'FIELD', 'DISSERTATION'] as const;
export const PROJECT_STATUSES = ['PROPOSED', 'CHANGES_REQUESTED', 'APPROVED', 'COMPLETED'] as const;
export const DOCUMENT_KINDS = ['ABSTRACT', 'REPORT', 'PRESENTATION', 'CODE_LINK', 'OTHER'] as const;
const EDIT_PERMISSIONS = ['acad_projects'];
const VIEW_PERMISSIONS = ['acad_projects', 'acad_projects_view'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_STUDENT = { in: ['Active', 'active', 'ACTIVE'] };
const MAX_DOCUMENTS = 30;

type Scope = { all: boolean; departmentId?: string };

const round2 = (n: number) => Math.round(n * 100) / 100;
const fullName = (p: any) => (p ? `${p.firstName} ${p.lastName || ''}`.trim() : '');

function parseDate(v: any): Date | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  const d = m ? new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]))) : new Date(s);
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`"${s}" is not a valid date. Use dd/mm/yyyy.`);
  return d;
}

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ============================================================
  // Who is asking
  // ============================================================
  private async actor(tenantId: string, user: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin)
      || (role === 'STAFF' && Boolean(user?.actingAsAdmin));
    const userId = user?.id || user?.userId || user?.sub || null;
    const staff = userId ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true, firstName: true, lastName: true, departmentId: true } }) : null;
    const hodDept = staff ? await this.prisma.department.findFirst({ where: { tenantId, headStaffId: staff.id }, select: { id: true, name: true } }) : null;
    return { role, isAdmin, userId, staff, hodDept };
  }

  /**
   * Admin or a college-wide permission: everything. HOD: own department. Others: refused.
   * write=true needs the edit permission (acad_projects); viewing also accepts acad_projects_view (Principal, IQAC).
   */
  async scope(tenantId: string, user: any, write = false): Promise<Scope> {
    const a = await this.actor(tenantId, user);
    if (a.isAdmin) return { all: true };
    if (a.role === 'FACULTY' || a.role === 'STAFF') {
      const ctx = a.userId ? await this.access.getContext(tenantId, a.userId) : null;
      const groupIds = (ctx?.groups || []).map((g: any) => g.id);
      if (groupIds.length) {
        const groups = await this.prisma.accessGroup.findMany({ where: { tenantId, id: { in: groupIds } }, select: { name: true, permissions: true, isAdminGroup: true } });
        const perms = write ? EDIT_PERMISSIONS : VIEW_PERMISSIONS;
        const wide = groups.some((g) => g.isAdminGroup || (g.name.trim().toLowerCase() !== HOD_GROUP_NAME.toLowerCase() && (g.permissions || []).some((p) => perms.includes(p))));
        if (wide) return { all: true };
      }
      if (a.hodDept) return { all: false, departmentId: a.hodDept.id };
    }
    throw new ForbiddenException(write ? 'Only the HOD and administrators can change projects.' : 'Projects are for the HOD, the Principal, IQAC and administrators.');
  }

  /** What the signed-in user may do on the projects page. */
  async userAccess(tenantId: string, user: any) {
    const view = await this.scope(tenantId, user, false);
    const edit = await this.scope(tenantId, user, true).catch(() => null);
    return { canView: true, canEdit: Boolean(edit), scope: view.all ? 'college' : 'department' };
  }

  private inScope(scope: Scope, departmentId: string | null | undefined) {
    return scope.all || (departmentId && departmentId === scope.departmentId);
  }

  private async loadCycle(tenantId: string, id: string) {
    const cycle = await this.prisma.projectCycle.findFirst({ where: { id, tenantId }, include: { stages: { orderBy: { sequence: 'asc' } } } });
    if (!cycle) throw new NotFoundException('Project cycle not found.');
    return cycle;
  }

  private async assertCycleScope(tenantId: string, user: any, cycle: { departmentId: string | null }, write = false) {
    const scope = await this.scope(tenantId, user, write);
    if (!this.inScope(scope, cycle.departmentId)) throw new ForbiddenException('This project cycle belongs to another department.');
    return scope;
  }

  // ============================================================
  // Cycles (HOD / admin)
  // ============================================================
  private validateStages(raw: any) {
    if (!Array.isArray(raw) || raw.length === 0) throw new BadRequestException('Add at least one review stage, for example "Review 1".');
    if (raw.length > 10) throw new BadRequestException('At most 10 review stages.');
    const stages = raw.map((s: any, i: number) => {
      const name = String(s?.name || '').trim();
      const maxMarks = Number(s?.maxMarks ?? 25);
      if (!name || name.length > 80) throw new BadRequestException(`Review stage ${i + 1} needs a name (up to 80 characters).`);
      if (!Number.isFinite(maxMarks) || maxMarks <= 0 || maxMarks > 1000) throw new BadRequestException(`"${name}" needs marks above 0.`);
      return { id: s?.id && UUID_RE.test(String(s.id)) ? String(s.id) : null, name, maxMarks: round2(maxMarks), reviewDate: parseDate(s?.reviewDate), isFinal: s?.isFinal === true || String(s?.isFinal) === 'true', sequence: i + 1 };
    });
    if (stages.filter((s) => s.isFinal).length > 1) throw new BadRequestException('Only one review stage can be the final review.');
    return stages;
  }

  private cycleFields(dto: any, partial: boolean) {
    const out: any = {};
    if (!partial || dto.name !== undefined) {
      const name = String(dto?.name || '').trim();
      if (!name || name.length > 150) throw new BadRequestException('Name is required (up to 150 characters).');
      out.name = name;
    }
    if (!partial || dto.type !== undefined) {
      const type = String(dto?.type || 'MINI').toUpperCase();
      if (!(PROJECT_TYPES as readonly string[]).includes(type)) throw new BadRequestException(`Type must be one of: ${PROJECT_TYPES.join(', ')}.`);
      out.type = type;
    }
    if (!partial || dto.teamSizeMax !== undefined) {
      const n = Number(dto?.teamSizeMax ?? 4);
      if (!Number.isInteger(n) || n < 1 || n > 10) throw new BadRequestException('Team size must be from 1 to 10.');
      out.teamSizeMax = n;
    }
    if (!partial || dto.guideMode !== undefined) {
      const mode = String(dto?.guideMode || 'ASSIGN').toUpperCase();
      if (!['ASSIGN', 'REQUEST'].includes(mode)) throw new BadRequestException('Guide mode must be ASSIGN (HOD assigns) or REQUEST (team asks a teacher).');
      out.guideMode = mode;
    }
    if (dto.semester !== undefined && dto.semester !== null && dto.semester !== '') {
      const n = Number(dto.semester);
      if (!Number.isInteger(n) || n < 1 || n > 20) throw new BadRequestException('Semester must be a number from 1 to 20.');
      out.semester = n;
    }
    if (dto.academicYear !== undefined) out.academicYear = dto.academicYear ? String(dto.academicYear).slice(0, 50) : null;
    if (partial && dto.status !== undefined) {
      const st = String(dto.status).toUpperCase();
      if (!['OPEN', 'CLOSED'].includes(st)) throw new BadRequestException('Status must be OPEN or CLOSED.');
      out.status = st;
    }
    return out;
  }

  async createCycle(tenantId: string, dto: any, user: any) {
    const cohortId = String(dto?.cohortId || '');
    if (!UUID_RE.test(cohortId)) throw new BadRequestException('Choose the batch (cohort).');
    const cohort = await this.prisma.cohort.findFirst({ where: { id: cohortId, tenantId }, select: { id: true, name: true, program: { select: { departmentId: true } } } });
    if (!cohort) throw new NotFoundException('Batch not found in this college.');
    const departmentId = cohort.program?.departmentId || null;
    const scope = await this.scope(tenantId, user, true);
    if (!this.inScope(scope, departmentId)) throw new ForbiddenException('You can create project cycles only for batches of your department.');
    const fields = this.cycleFields(dto, false);
    const stages = this.validateStages(dto?.stages);
    const a = await this.actor(tenantId, user);
    const cycle = await this.prisma.projectCycle.create({
      data: {
        tenantId,
        cohortId,
        departmentId,
        createdByUserId: a.userId,
        ...fields,
        stages: { create: stages.map((s) => ({ tenantId, name: s.name, sequence: s.sequence, reviewDate: s.reviewDate, maxMarks: s.maxMarks, isFinal: s.isFinal })) },
      },
      include: { stages: { orderBy: { sequence: 'asc' } } },
    });
    await this.audit(tenantId, user, 'CREATE', cycle.id, `Project cycle created: ${cycle.name} (${cohort.name})`);
    return this.decorateCycle(tenantId, cycle);
  }

  async updateCycle(tenantId: string, id: string, dto: any, user: any) {
    const cycle = await this.loadCycle(tenantId, id);
    await this.assertCycleScope(tenantId, user, cycle, true);
    const fields = this.cycleFields(dto || {}, true);
    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(fields).length) await tx.projectCycle.update({ where: { id }, data: fields });
      if (dto?.stages !== undefined) {
        const stages = this.validateStages(dto.stages);
        const keepIds = new Set(stages.map((s) => s.id).filter(Boolean) as string[]);
        const removed = cycle.stages.filter((s) => !keepIds.has(s.id));
        if (removed.length) {
          const used = await tx.projectReview.count({ where: { tenantId, stageId: { in: removed.map((s) => s.id) } } });
          if (used) throw new BadRequestException('A review stage that already has marks cannot be removed.');
          await tx.projectReviewStage.deleteMany({ where: { tenantId, id: { in: removed.map((s) => s.id) } } });
        }
        for (const s of stages) {
          const data = { name: s.name, sequence: s.sequence, reviewDate: s.reviewDate, maxMarks: s.maxMarks, isFinal: s.isFinal };
          if (s.id && cycle.stages.some((x) => x.id === s.id)) {
            const marksAbove = await tx.projectReview.count({ where: { tenantId, stageId: s.id, marks: { gt: s.maxMarks } } });
            if (marksAbove) throw new BadRequestException(`"${s.name}" already has marks above ${s.maxMarks}.`);
            await tx.projectReviewStage.update({ where: { id: s.id }, data });
          } else {
            await tx.projectReviewStage.create({ data: { tenantId, cycleId: id, ...data } });
          }
        }
      }
    });
    await this.audit(tenantId, user, 'UPDATE', id, `Project cycle updated: ${cycle.name}`);
    return this.getCycle(tenantId, id, user);
  }

  async deleteCycle(tenantId: string, id: string, user: any) {
    const cycle = await this.loadCycle(tenantId, id);
    await this.assertCycleScope(tenantId, user, cycle, true);
    const projects = await this.prisma.project.count({ where: { tenantId, cycleId: id } });
    if (projects) throw new BadRequestException(`This cycle has ${projects} project(s), so it cannot be deleted. Close it instead.`);
    await this.prisma.projectCycle.delete({ where: { id } });
    await this.audit(tenantId, user, 'DELETE', id, `Project cycle deleted: ${cycle.name}`);
    return { success: true };
  }

  private async decorateCycle(tenantId: string, cycle: any) {
    const [cohort, counts] = await Promise.all([
      this.prisma.cohort.findFirst({ where: { id: cycle.cohortId, tenantId }, select: { id: true, name: true, program: { select: { name: true, department: { select: { name: true } } } } } }),
      this.prisma.project.groupBy({ by: ['status'], where: { tenantId, cycleId: cycle.id }, _count: { _all: true } }),
    ]);
    const byStatus: Record<string, number> = {};
    counts.forEach((c: any) => { byStatus[c.status] = c._count._all; });
    return {
      id: cycle.id,
      name: cycle.name,
      type: cycle.type,
      cohortId: cycle.cohortId,
      cohortName: cohort?.name || '',
      programName: cohort?.program?.name || '',
      departmentName: cohort?.program?.department?.name || '',
      departmentId: cycle.departmentId,
      semester: cycle.semester,
      academicYear: cycle.academicYear,
      teamSizeMax: cycle.teamSizeMax,
      guideMode: cycle.guideMode,
      status: cycle.status,
      createdAt: cycle.createdAt,
      stages: (cycle.stages || []).map((s: any) => ({ id: s.id, name: s.name, sequence: s.sequence, reviewDate: s.reviewDate ? formatDateDDMMYYYY(s.reviewDate) : null, reviewDateIso: s.reviewDate, maxMarks: Number(s.maxMarks), isFinal: s.isFinal })),
      projectCount: Object.values(byStatus).reduce((a, b) => a + b, 0),
      byStatus,
    };
  }

  async listCycles(tenantId: string, user: any, q: { status?: string; cohortId?: string } = {}) {
    const scope = await this.scope(tenantId, user);
    const where: any = { tenantId };
    if (!scope.all) where.departmentId = scope.departmentId;
    if (q.status) where.status = String(q.status).toUpperCase();
    if (q.cohortId) where.cohortId = q.cohortId;
    const cycles = await this.prisma.projectCycle.findMany({ where, include: { stages: { orderBy: { sequence: 'asc' } } }, orderBy: { createdAt: 'desc' } });
    return Promise.all(cycles.map((c) => this.decorateCycle(tenantId, c)));
  }

  async getCycle(tenantId: string, id: string, user: any) {
    const cycle = await this.loadCycle(tenantId, id);
    await this.assertCycleScope(tenantId, user, cycle);
    return this.decorateCycle(tenantId, cycle);
  }

  // ============================================================
  // Projects: shared shaping
  // ============================================================
  private projectInclude = { members: true, reviews: true, documents: { orderBy: { createdAt: 'desc' as const } } };

  private async decorateProjects(tenantId: string, projects: any[], opts: { forStudentId?: string; viewerStaffId?: string } = {}) {
    if (!projects.length) return [];
    const cycleIds = Array.from(new Set(projects.map((p) => p.cycleId)));
    const studentIds = Array.from(new Set(projects.flatMap((p) => p.members.map((m: any) => m.studentId))));
    const staffIds = Array.from(new Set(projects.flatMap((p) => [p.guideStaffId, p.guideRequestStaffId, ...(p.panelStaffIds || []), ...p.reviews.map((r: any) => r.staffId)]).filter(Boolean)));
    const fileIds = Array.from(new Set(projects.flatMap((p) => p.documents.map((d: any) => d.fileId)).filter(Boolean)));
    const [cycles, students, staff, files] = await Promise.all([
      this.prisma.projectCycle.findMany({ where: { tenantId, id: { in: cycleIds } }, include: { stages: { orderBy: { sequence: 'asc' } } } }),
      this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: studentIds } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } }),
      staffIds.length ? this.prisma.staffProfile.findMany({ where: { tenantId, id: { in: staffIds as string[] } }, select: { id: true, firstName: true, lastName: true, designation: true } }) : Promise.resolve([] as any[]),
      fileIds.length ? this.prisma.storedFile.findMany({ where: { tenantId, id: { in: fileIds as string[] } }, select: { id: true, originalName: true } }) : Promise.resolve([] as any[]),
    ]);
    const cyc = new Map(cycles.map((c) => [c.id, c]));
    const st = new Map(students.map((s) => [s.id, s]));
    const sf = new Map(staff.map((s: any) => [s.id, s]));
    const fl = new Map(files.map((f: any) => [f.id, f]));
    return projects.map((p) => {
      const cycle: any = cyc.get(p.cycleId);
      const stages = (cycle?.stages || []) as any[];
      const members = p.members
        .map((m: any) => ({ studentId: m.studentId, isLeader: m.isLeader, rollNumber: st.get(m.studentId)?.rollNumber || '', name: fullName(st.get(m.studentId)) }))
        .sort((a: any, b: any) => Number(b.isLeader) - Number(a.isLeader) || String(a.rollNumber).localeCompare(String(b.rollNumber)));
      // Per student, per stage: the average of the entries made for that stage.
      const marks = members.map((m: any) => {
        const perStage = stages.map((s) => {
          const entries = p.reviews.filter((r: any) => r.stageId === s.id && r.studentId === m.studentId);
          const avg = entries.length ? round2(entries.reduce((t: number, r: any) => t + Number(r.marks), 0) / entries.length) : null;
          const mine = opts.viewerStaffId ? entries.find((r: any) => r.staffId === opts.viewerStaffId) : null;
          return { stageId: s.id, marks: avg, entries: entries.length, myMarks: mine ? Number(mine.marks) : null, myRemarks: mine?.remarks || null, remarks: !opts.viewerStaffId && entries.length === 1 ? entries[0].remarks : undefined };
        });
        const total = perStage.every((x) => x.marks === null) ? null : round2(perStage.reduce((t, x) => t + (x.marks || 0), 0));
        return { studentId: m.studentId, stages: perStage, total };
      });
      const visibleMarks = opts.forStudentId ? marks.filter((m: any) => m.studentId === opts.forStudentId) : marks;
      return {
        id: p.id,
        cycleId: p.cycleId,
        cycleName: cycle?.name || '',
        cycleType: cycle?.type || '',
        cycleStatus: cycle?.status || '',
        guideMode: cycle?.guideMode || 'ASSIGN',
        title: p.title,
        abstract: p.abstract,
        status: p.status,
        tagPbl: p.tagPbl,
        guide: p.guideStaffId ? { id: p.guideStaffId, name: fullName(sf.get(p.guideStaffId)), designation: sf.get(p.guideStaffId)?.designation || '' } : null,
        guideRequest: p.guideRequestStaffId ? { id: p.guideRequestStaffId, name: fullName(sf.get(p.guideRequestStaffId)) } : null,
        guideComment: p.guideComment,
        panel: (p.panelStaffIds || []).map((id: string) => ({ id, name: fullName(sf.get(id)) })),
        members,
        stages: stages.map((s) => ({ id: s.id, name: s.name, maxMarks: Number(s.maxMarks), isFinal: s.isFinal, reviewDate: s.reviewDate ? formatDateDDMMYYYY(s.reviewDate) : null })),
        marks: visibleMarks,
        maxTotal: round2(stages.reduce((t, s) => t + Number(s.maxMarks), 0)),
        documents: p.documents.map((d: any) => ({
          id: d.id,
          kind: d.kind,
          title: d.title,
          stageId: d.stageId,
          url: d.url,
          fileId: d.fileId,
          fileName: d.fileId ? fl.get(d.fileId)?.originalName || 'file' : null,
          uploadedBy: d.uploadedByStudentId ? fullName(st.get(d.uploadedByStudentId)) : '',
          uploadedByStudentId: d.uploadedByStudentId,
          ...(opts.forStudentId ? { mine: d.uploadedByStudentId === opts.forStudentId } : {}),
          date: formatDateDDMMYYYY(d.createdAt),
        })),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      };
    });
  }

  private async loadProject(tenantId: string, id: string) {
    const p = await this.prisma.project.findFirst({ where: { id, tenantId }, include: { ...this.projectInclude, cycle: { include: { stages: true } } } });
    if (!p) throw new NotFoundException('Project not found.');
    return p;
  }

  private async assertStaff(tenantId: string, staffId: string, label: string) {
    if (!UUID_RE.test(staffId)) throw new BadRequestException(`Choose the ${label}.`);
    const s = await this.prisma.staffProfile.findFirst({ where: { id: staffId, tenantId, status: { in: ['active', 'Active', 'ACTIVE'] } }, select: { id: true, staffType: true } });
    if (!s) throw new BadRequestException(`The ${label} must be an active staff member of this college.`);
    return s;
  }

  /** Students must be active, in the cycle's batch, and not already in another project of the cycle. */
  private async assertTeam(tenantId: string, cycle: any, studentIds: string[], exceptProjectId?: string) {
    const ids = Array.from(new Set(studentIds.map(String)));
    if (!ids.length) throw new BadRequestException('A project needs at least one student.');
    if (ids.length > cycle.teamSizeMax) throw new BadRequestException(`A team can have at most ${cycle.teamSizeMax} student(s) in this cycle.`);
    const students = await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: ids }, cohortId: cycle.cohortId, status: ACTIVE_STUDENT }, select: { id: true } });
    if (students.length !== ids.length) throw new BadRequestException('Every team member must be an active student of this batch.');
    const taken = await this.prisma.projectMember.findMany({
      where: { tenantId, studentId: { in: ids }, project: { cycleId: cycle.id, ...(exceptProjectId ? { id: { not: exceptProjectId } } : {}) } },
      select: { studentId: true },
    });
    if (taken.length) {
      const names = await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: taken.map((t) => t.studentId) } }, select: { rollNumber: true } });
      throw new BadRequestException(`Already in a project of this cycle: ${names.map((n) => n.rollNumber).join(', ')}.`);
    }
    return ids;
  }

  // ============================================================
  // Projects (HOD / admin)
  // ============================================================
  async listProjects(tenantId: string, user: any, q: { cycleId?: string; status?: string; search?: string; noGuide?: string } = {}) {
    const scope = await this.scope(tenantId, user);
    const where: any = { tenantId };
    const cycleWhere: any = {};
    if (!scope.all) cycleWhere.departmentId = scope.departmentId;
    if (q.cycleId) where.cycleId = q.cycleId;
    if (Object.keys(cycleWhere).length) where.cycle = cycleWhere;
    if (q.status) where.status = String(q.status).toUpperCase();
    if (q.noGuide === 'true') where.guideStaffId = null;
    if (q.search) where.title = { contains: String(q.search).slice(0, 100), mode: 'insensitive' };
    const projects = await this.prisma.project.findMany({ where, include: this.projectInclude, orderBy: [{ createdAt: 'desc' }] });
    return this.decorateProjects(tenantId, projects);
  }

  async summary(tenantId: string, user: any, cycleId?: string) {
    const list = await this.listProjects(tenantId, user, { cycleId });
    const byStatus: Record<string, number> = { PROPOSED: 0, CHANGES_REQUESTED: 0, APPROVED: 0, COMPLETED: 0 };
    list.forEach((p) => { byStatus[p.status] = (byStatus[p.status] || 0) + 1; });
    return {
      projects: list.length,
      students: list.reduce((t, p) => t + p.members.length, 0),
      withoutGuide: list.filter((p) => !p.guide).length,
      pendingGuideRequests: list.filter((p) => !p.guide && p.guideRequest).length,
      byStatus,
    };
  }

  async adminCreateProject(tenantId: string, dto: any, user: any) {
    const cycle = await this.loadCycle(tenantId, String(dto?.cycleId || ''));
    await this.assertCycleScope(tenantId, user, cycle, true);
    const title = String(dto?.title || '').trim();
    if (!title || title.length > 255) throw new BadRequestException('Project title is required (up to 255 characters).');
    const ids = await this.assertTeam(tenantId, cycle, Array.isArray(dto?.studentIds) ? dto.studentIds : []);
    const leader = dto?.leaderStudentId && ids.includes(String(dto.leaderStudentId)) ? String(dto.leaderStudentId) : ids[0];
    if (dto?.guideStaffId) await this.assertStaff(tenantId, String(dto.guideStaffId), 'guide');
    const p = await this.prisma.project.create({
      data: {
        tenantId,
        cycleId: cycle.id,
        title,
        abstract: dto?.abstract ? String(dto.abstract).slice(0, 5000) : null,
        guideStaffId: dto?.guideStaffId ? String(dto.guideStaffId) : null,
        tagPbl: dto?.tagPbl === undefined ? true : Boolean(dto.tagPbl),
        members: { create: ids.map((sid) => ({ tenantId, studentId: sid, isLeader: sid === leader })) },
      },
      include: this.projectInclude,
    });
    await this.audit(tenantId, user, 'CREATE', p.id, `Project team formed: ${title} (${ids.length} student(s))`);
    return (await this.decorateProjects(tenantId, [p]))[0];
  }

  async adminUpdateProject(tenantId: string, id: string, dto: any, user: any) {
    const p = await this.loadProject(tenantId, id);
    await this.assertCycleScope(tenantId, user, p.cycle, true);
    const data: any = {};
    if (dto?.title !== undefined) {
      const title = String(dto.title || '').trim();
      if (!title || title.length > 255) throw new BadRequestException('Project title is required (up to 255 characters).');
      data.title = title;
    }
    if (dto?.abstract !== undefined) data.abstract = dto.abstract ? String(dto.abstract).slice(0, 5000) : null;
    if (dto?.guideStaffId !== undefined) {
      if (dto.guideStaffId) await this.assertStaff(tenantId, String(dto.guideStaffId), 'guide');
      data.guideStaffId = dto.guideStaffId ? String(dto.guideStaffId) : null;
      data.guideRequestStaffId = null;
    }
    if (dto?.panelStaffIds !== undefined) {
      const ids = Array.from(new Set((Array.isArray(dto.panelStaffIds) ? dto.panelStaffIds : []).map(String))) as string[];
      if (ids.length > 6) throw new BadRequestException('A review panel can have at most 6 members.');
      for (const sid of ids) await this.assertStaff(tenantId, sid, 'panel member');
      data.panelStaffIds = ids;
    }
    if (dto?.status !== undefined) {
      const st = String(dto.status).toUpperCase();
      if (!(PROJECT_STATUSES as readonly string[]).includes(st)) throw new BadRequestException(`Status must be one of: ${PROJECT_STATUSES.join(', ')}.`);
      data.status = st;
    }
    if (dto?.tagPbl !== undefined) data.tagPbl = Boolean(dto.tagPbl);
    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(data).length) await tx.project.update({ where: { id }, data });
      if (dto?.studentIds !== undefined) {
        const ids = await this.assertTeam(tenantId, p.cycle, Array.isArray(dto.studentIds) ? dto.studentIds : [], id);
        const removed = p.members.filter((m) => !ids.includes(m.studentId)).map((m) => m.studentId);
        if (removed.length) {
          const marked = await tx.projectReview.count({ where: { tenantId, projectId: id, studentId: { in: removed } } });
          if (marked) throw new BadRequestException('A student who already has review marks cannot be removed from the team.');
          await tx.projectMember.deleteMany({ where: { tenantId, projectId: id, studentId: { in: removed } } });
        }
        const existing = new Set(p.members.map((m) => m.studentId));
        const added = ids.filter((x) => !existing.has(x));
        if (added.length) await tx.projectMember.createMany({ data: added.map((sid) => ({ tenantId, projectId: id, studentId: sid, isLeader: false })) });
        const leader = dto?.leaderStudentId && ids.includes(String(dto.leaderStudentId)) ? String(dto.leaderStudentId) : null;
        if (leader) {
          await tx.projectMember.updateMany({ where: { tenantId, projectId: id }, data: { isLeader: false } });
          await tx.projectMember.updateMany({ where: { tenantId, projectId: id, studentId: leader }, data: { isLeader: true } });
        } else if (!(await tx.projectMember.count({ where: { tenantId, projectId: id, isLeader: true } }))) {
          await tx.projectMember.updateMany({ where: { tenantId, projectId: id, studentId: ids[0] }, data: { isLeader: true } });
        }
      }
    });
    await this.audit(tenantId, user, 'UPDATE', id, `Project updated: ${p.title}${data.guideStaffId !== undefined ? ' (guide set)' : ''}${data.panelStaffIds ? ' (panel set)' : ''}`);
    const fresh = await this.prisma.project.findFirst({ where: { id, tenantId }, include: this.projectInclude });
    return (await this.decorateProjects(tenantId, [fresh]))[0];
  }

  async adminDeleteProject(tenantId: string, id: string, user: any) {
    const p = await this.loadProject(tenantId, id);
    await this.assertCycleScope(tenantId, user, p.cycle, true);
    if (p.reviews.length) throw new BadRequestException('This project already has review marks, so it cannot be deleted.');
    await this.prisma.project.delete({ where: { id } });
    await this.audit(tenantId, user, 'DELETE', id, `Project deleted: ${p.title}`);
    return { success: true };
  }

  /** One row per student: stage marks and total, for the marks sheet export. */
  async marksSheet(tenantId: string, cycleId: string, user: any) {
    const cycle = await this.loadCycle(tenantId, cycleId);
    await this.assertCycleScope(tenantId, user, cycle);
    const projects = await this.prisma.project.findMany({ where: { tenantId, cycleId }, include: this.projectInclude, orderBy: { title: 'asc' } });
    const list = await this.decorateProjects(tenantId, projects);
    const rows: any[] = [];
    list.forEach((p) => p.members.forEach((m: any) => {
      const mk = p.marks.find((x: any) => x.studentId === m.studentId);
      const row: any = { rollNumber: m.rollNumber, name: m.name, title: p.title, status: p.status, guide: p.guide?.name || '', total: mk?.total ?? '' };
      cycle.stages.forEach((s, i) => { row[`stage${i}`] = mk?.stages.find((x: any) => x.stageId === s.id)?.marks ?? ''; });
      rows.push(row);
    }));
    rows.sort((a, b) => String(a.rollNumber).localeCompare(String(b.rollNumber)));
    return { cycle, rows, maxTotal: round2(cycle.stages.reduce((t, s) => t + Number(s.maxMarks), 0)) };
  }

  /** NAAC 1.3.2-style list: students who did project work, with project, guide and year. */
  async naacRows(tenantId: string, user: any, q: { academicYear?: string; cycleId?: string } = {}) {
    let scope: Scope;
    try {
      scope = await this.scope(tenantId, user);
    } catch (e) {
      // IQAC (teaching report permission) may export this list too, college-wide and read-only.
      const ctxUser = user?.permissions || [];
      if (!Array.isArray(ctxUser) || !ctxUser.includes('acad_teaching_report')) throw e;
      scope = { all: true };
    }
    const where: any = { tenantId };
    const cw: any = {};
    if (!scope.all) cw.departmentId = scope.departmentId;
    if (q.academicYear) cw.academicYear = String(q.academicYear);
    if (Object.keys(cw).length) where.cycle = cw;
    if (q.cycleId) where.cycleId = q.cycleId;
    const projects = await this.prisma.project.findMany({ where, include: { ...this.projectInclude, cycle: { select: { name: true, type: true, academicYear: true, cohortId: true } } }, orderBy: { title: 'asc' } });
    const list = await this.decorateProjects(tenantId, projects);
    const cohortIds = Array.from(new Set(projects.map((p: any) => p.cycle.cohortId)));
    const cohorts = await this.prisma.cohort.findMany({ where: { tenantId, id: { in: cohortIds } }, select: { id: true, name: true, program: { select: { name: true } } } });
    const coh = new Map(cohorts.map((c) => [c.id, c]));
    const rows: any[] = [];
    list.forEach((p, i) => {
      const raw: any = projects[i];
      p.members.forEach((m: any) => rows.push({
        academicYear: raw.cycle.academicYear || '',
        program: coh.get(raw.cycle.cohortId)?.program?.name || '',
        batch: coh.get(raw.cycle.cohortId)?.name || '',
        cycle: raw.cycle.name,
        type: raw.cycle.type,
        title: p.title,
        rollNumber: m.rollNumber,
        name: m.name,
        guide: p.guide?.name || '',
        status: p.status,
        pbl: p.tagPbl ? 'Yes' : 'No',
      }));
    });
    return rows;
  }

  // ============================================================
  // Guide / panel (faculty)
  // ============================================================
  async myGuideProjects(tenantId: string, user: any) {
    const a = await this.actor(tenantId, user);
    if (!a.staff) throw new ForbiddenException('Staff profile required.');
    const sid = a.staff.id;
    const projects = await this.prisma.project.findMany({
      where: { tenantId, OR: [{ guideStaffId: sid }, { panelStaffIds: { has: sid } }, { guideRequestStaffId: sid, guideStaffId: null }] },
      include: this.projectInclude,
      orderBy: { createdAt: 'desc' },
    });
    const list = await this.decorateProjects(tenantId, projects, { viewerStaffId: sid });
    return list.map((p) => ({ ...p, myRole: p.guide?.id === sid ? 'GUIDE' : p.panel.some((x: any) => x.id === sid) ? 'PANEL' : 'REQUESTED' }));
  }

  async respondGuideRequest(tenantId: string, projectId: string, dto: any, user: any) {
    const a = await this.actor(tenantId, user);
    const p = await this.loadProject(tenantId, projectId);
    if (!a.staff || p.guideRequestStaffId !== a.staff.id || p.guideStaffId) throw new ForbiddenException('This team did not ask you to be their guide.');
    const accept = dto?.accept === true || String(dto?.accept) === 'true';
    const comment = dto?.comment ? String(dto.comment).trim().slice(0, 2000) : null;
    await this.prisma.project.update({
      where: { id: projectId },
      data: accept ? { guideStaffId: a.staff.id, guideRequestStaffId: null, guideComment: comment } : { guideRequestStaffId: null, guideComment: comment || 'The teacher could not take this project. Please ask another teacher.' },
    });
    await this.audit(tenantId, user, 'UPDATE', projectId, `Guide request ${accept ? 'accepted' : 'declined'}: ${p.title}`);
    return (await this.myGuideProjects(tenantId, user)).find((x) => x.id === projectId) || { success: true, accepted: accept };
  }

  async guideDecision(tenantId: string, projectId: string, dto: any, user: any) {
    const a = await this.actor(tenantId, user);
    const p = await this.loadProject(tenantId, projectId);
    const isGuide = Boolean(a.staff && p.guideStaffId === a.staff.id);
    if (!isGuide) {
      const scope = await this.scope(tenantId, user, true).catch(() => null);
      if (!scope || !this.inScope(scope, p.cycle.departmentId)) throw new ForbiddenException('Only the guide, the HOD or an administrator can approve this project.');
    }
    const decision = String(dto?.decision || '').toUpperCase();
    const comment = dto?.comment ? String(dto.comment).trim().slice(0, 2000) : null;
    const next = decision === 'APPROVE' ? 'APPROVED' : decision === 'CHANGES' ? 'CHANGES_REQUESTED' : decision === 'COMPLETE' ? 'COMPLETED' : null;
    if (!next) throw new BadRequestException('Decision must be APPROVE, CHANGES or COMPLETE.');
    if (next === 'CHANGES_REQUESTED' && !comment) throw new BadRequestException('Tell the team what to change.');
    if (next === 'COMPLETED' && p.status !== 'APPROVED') throw new BadRequestException('Only an approved project can be marked completed.');
    await this.prisma.project.update({ where: { id: projectId }, data: { status: next, guideComment: comment ?? p.guideComment } });
    await this.audit(tenantId, user, 'UPDATE', projectId, `Project ${next.toLowerCase().replace('_', ' ')}: ${p.title}`);
    return { success: true, status: next };
  }

  async enterReviews(tenantId: string, projectId: string, dto: any, user: any) {
    const a = await this.actor(tenantId, user);
    if (!a.staff) throw new ForbiddenException('Staff profile required.');
    const p = await this.loadProject(tenantId, projectId);
    if (p.cycle.status !== 'OPEN') throw new BadRequestException('This project cycle is closed.');
    if (!['APPROVED', 'COMPLETED'].includes(p.status)) throw new BadRequestException('Review marks can be entered only after the project is approved.');
    const stage = p.cycle.stages.find((s) => s.id === String(dto?.stageId || ''));
    if (!stage) throw new BadRequestException('Choose a review stage of this project cycle.');
    const isGuide = p.guideStaffId === a.staff.id;
    const isPanel = (p.panelStaffIds || []).includes(a.staff.id);
    if (stage.isFinal ? !(isGuide || isPanel) : !isGuide) {
      throw new ForbiddenException(stage.isFinal ? 'Only the guide and the review panel can mark the final review.' : 'Only the guide can mark this review.');
    }
    const list = Array.isArray(dto?.marks) ? dto.marks : null;
    if (!list || !list.length) throw new BadRequestException('Send marks for the team members.');
    const memberIds = new Set(p.members.map((m) => m.studentId));
    const max = Number(stage.maxMarks);
    const rows = list.map((r: any) => {
      const sid = String(r?.studentId || '');
      const marks = Number(r?.marks);
      if (!memberIds.has(sid)) throw new BadRequestException('Marks can be given only to members of this team.');
      if (!Number.isFinite(marks) || marks < 0 || marks > max) throw new BadRequestException(`Marks for "${stage.name}" must be between 0 and ${max}.`);
      return { sid, marks: round2(marks), remarks: r?.remarks ? String(r.remarks).trim().slice(0, 1000) : null };
    });
    await this.prisma.$transaction(rows.map((r: any) => this.prisma.projectReview.upsert({
      where: { projectId_stageId_studentId_staffId: { projectId, stageId: stage.id, studentId: r.sid, staffId: a.staff!.id } },
      update: { marks: r.marks, remarks: r.remarks },
      create: { tenantId, projectId, stageId: stage.id, studentId: r.sid, staffId: a.staff!.id, marks: r.marks, remarks: r.remarks },
    })));
    await this.audit(tenantId, user, 'UPDATE', projectId, `Review marks entered: ${p.title} · ${stage.name} (${rows.length} student(s))`, 'Project Reviews');
    return (await this.myGuideProjects(tenantId, user)).find((x) => x.id === projectId);
  }

  // ============================================================
  // Student
  // ============================================================
  private async studentProfile(tenantId: string, studentId: string) {
    const s = await this.prisma.studentProfile.findFirst({ where: { id: studentId, tenantId }, select: { id: true, cohortId: true, sectionId: true, program: { select: { departmentId: true } } } });
    if (!s) throw new ForbiddenException('Student profile not found.');
    return s;
  }

  async studentOverview(tenantId: string, studentId: string) {
    const s = await this.studentProfile(tenantId, studentId);
    const cycles = s.cohortId
      ? await this.prisma.projectCycle.findMany({ where: { tenantId, cohortId: s.cohortId }, include: { stages: { orderBy: { sequence: 'asc' } } }, orderBy: { createdAt: 'desc' } })
      : [];
    const projects = await this.prisma.project.findMany({ where: { tenantId, members: { some: { studentId } } }, include: this.projectInclude });
    const decorated = await this.decorateProjects(tenantId, projects, { forStudentId: studentId });
    return {
      cycles: cycles.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        status: c.status,
        teamSizeMax: c.teamSizeMax,
        guideMode: c.guideMode,
        academicYear: c.academicYear,
        stages: c.stages.map((x) => ({ id: x.id, name: x.name, maxMarks: Number(x.maxMarks), isFinal: x.isFinal, reviewDate: x.reviewDate ? formatDateDDMMYYYY(x.reviewDate) : null })),
        project: decorated.find((p) => p.cycleId === c.id) || null,
      })),
    };
  }

  /** Classmates in the same batch who are free in this cycle, for picking team members. */
  async classmates(tenantId: string, studentId: string, cycleId: string) {
    const s = await this.studentProfile(tenantId, studentId);
    const cycle = await this.loadCycle(tenantId, cycleId);
    if (cycle.cohortId !== s.cohortId) throw new ForbiddenException('This project cycle is for another batch.');
    const taken = await this.prisma.projectMember.findMany({ where: { tenantId, project: { cycleId } }, select: { studentId: true } });
    const takenIds = new Set(taken.map((t) => t.studentId));
    const list = await this.prisma.studentProfile.findMany({
      where: { tenantId, cohortId: cycle.cohortId, status: ACTIVE_STUDENT, id: { not: studentId } },
      select: { id: true, rollNumber: true, firstName: true, lastName: true, sectionId: true },
      orderBy: { rollNumber: 'asc' },
    });
    return list.map((x) => ({ id: x.id, rollNumber: x.rollNumber, name: fullName(x), sameSection: x.sectionId === s.sectionId, available: !takenIds.has(x.id) }));
  }

  /** Teachers of the batch's department, for a guide request. */
  async guideOptions(tenantId: string, studentId: string, cycleId: string) {
    const s = await this.studentProfile(tenantId, studentId);
    const cycle = await this.loadCycle(tenantId, cycleId);
    if (cycle.cohortId !== s.cohortId) throw new ForbiddenException('This project cycle is for another batch.');
    const staff = await this.prisma.staffProfile.findMany({
      where: { tenantId, status: { in: ['active', 'Active', 'ACTIVE'] }, staffType: { in: ['Teaching', 'teaching', 'TEACHING', 'Faculty'] }, ...(cycle.departmentId ? { departmentId: cycle.departmentId } : {}) },
      select: { id: true, firstName: true, lastName: true, designation: true },
      orderBy: { firstName: 'asc' },
    });
    const load = await this.prisma.project.groupBy({ by: ['guideStaffId'], where: { tenantId, cycleId, guideStaffId: { in: staff.map((x) => x.id) } }, _count: { _all: true } });
    const n = new Map(load.map((l: any) => [l.guideStaffId, l._count._all]));
    return staff.map((x) => ({ id: x.id, name: fullName(x), designation: x.designation, projects: n.get(x.id) || 0 }));
  }

  async studentCreate(tenantId: string, studentId: string, dto: any) {
    const s = await this.studentProfile(tenantId, studentId);
    const cycle = await this.loadCycle(tenantId, String(dto?.cycleId || ''));
    if (cycle.cohortId !== s.cohortId) throw new ForbiddenException('This project cycle is for another batch.');
    if (cycle.status !== 'OPEN') throw new BadRequestException('This project cycle is closed.');
    const title = String(dto?.title || '').trim();
    if (!title || title.length > 255) throw new BadRequestException('Project title is required (up to 255 characters).');
    const ids = await this.assertTeam(tenantId, cycle, [studentId, ...(Array.isArray(dto?.memberIds) ? dto.memberIds : [])]);
    let guideRequestStaffId: string | null = null;
    if (dto?.guideRequestStaffId) {
      if (cycle.guideMode !== 'REQUEST') throw new BadRequestException('In this cycle the HOD assigns the guide.');
      const options = await this.guideOptions(tenantId, studentId, cycle.id);
      if (!options.some((o) => o.id === String(dto.guideRequestStaffId))) throw new BadRequestException('Choose a teacher from the list.');
      guideRequestStaffId = String(dto.guideRequestStaffId);
    }
    const p = await this.prisma.project.create({
      data: {
        tenantId,
        cycleId: cycle.id,
        title,
        abstract: dto?.abstract ? String(dto.abstract).slice(0, 5000) : null,
        guideRequestStaffId,
        createdByStudentId: studentId,
        members: { create: ids.map((sid) => ({ tenantId, studentId: sid, isLeader: sid === studentId })) },
      },
      include: this.projectInclude,
    });
    return (await this.decorateProjects(tenantId, [p], { forStudentId: studentId }))[0];
  }

  private async assertMember(tenantId: string, projectId: string, studentId: string) {
    const p = await this.loadProject(tenantId, projectId);
    if (!p.members.some((m) => m.studentId === studentId)) throw new ForbiddenException('You are not a member of this project.');
    return p;
  }

  async studentUpdate(tenantId: string, studentId: string, projectId: string, dto: any) {
    const p = await this.assertMember(tenantId, projectId, studentId);
    if (!['PROPOSED', 'CHANGES_REQUESTED'].includes(p.status)) throw new BadRequestException('The title and abstract are fixed once the guide approves the project.');
    const data: any = {};
    if (dto?.title !== undefined) {
      const title = String(dto.title || '').trim();
      if (!title || title.length > 255) throw new BadRequestException('Project title is required (up to 255 characters).');
      data.title = title;
    }
    if (dto?.abstract !== undefined) data.abstract = dto.abstract ? String(dto.abstract).slice(0, 5000) : null;
    if (dto?.guideRequestStaffId !== undefined && !p.guideStaffId) {
      if (p.cycle.guideMode !== 'REQUEST') throw new BadRequestException('In this cycle the HOD assigns the guide.');
      if (dto.guideRequestStaffId) {
        const options = await this.guideOptions(tenantId, studentId, p.cycleId);
        if (!options.some((o) => o.id === String(dto.guideRequestStaffId))) throw new BadRequestException('Choose a teacher from the list.');
      }
      data.guideRequestStaffId = dto.guideRequestStaffId ? String(dto.guideRequestStaffId) : null;
    }
    if (p.status === 'CHANGES_REQUESTED' && (data.title || data.abstract !== undefined)) data.status = 'PROPOSED';
    await this.prisma.project.update({ where: { id: projectId }, data });
    const fresh = await this.prisma.project.findFirst({ where: { id: projectId, tenantId }, include: this.projectInclude });
    return (await this.decorateProjects(tenantId, [fresh], { forStudentId: studentId }))[0];
  }

  async addDocument(tenantId: string, studentId: string, projectId: string, dto: any, user: any) {
    const p = await this.assertMember(tenantId, projectId, studentId);
    const kind = String(dto?.kind || 'OTHER').toUpperCase();
    if (!(DOCUMENT_KINDS as readonly string[]).includes(kind)) throw new BadRequestException(`Kind must be one of: ${DOCUMENT_KINDS.join(', ')}.`);
    const title = String(dto?.title || '').trim();
    if (!title || title.length > 255) throw new BadRequestException('Give the document a title.');
    const fileId = dto?.fileId ? String(dto.fileId) : null;
    const url = dto?.url ? String(dto.url).trim() : null;
    if (!fileId && !url) throw new BadRequestException('Attach a file or paste a link.');
    if (url && (!/^https?:\/\//i.test(url) || url.length > 500)) throw new BadRequestException('The link must start with http:// or https://');
    if (fileId) {
      const userId = user?.id || user?.userId || user?.sub;
      const f = await this.prisma.storedFile.findFirst({ where: { id: fileId, tenantId }, select: { purpose: true, uploadedByUserId: true } });
      if (!f || f.purpose !== 'project' || f.uploadedByUserId !== userId) throw new BadRequestException('Upload the file again from this page.');
    }
    if (dto?.stageId && !p.cycle.stages.some((s) => s.id === String(dto.stageId))) throw new BadRequestException('Review stage not found in this cycle.');
    if (p.documents.length >= MAX_DOCUMENTS) throw new BadRequestException(`A project can have at most ${MAX_DOCUMENTS} documents.`);
    await this.prisma.projectDocument.create({
      data: { tenantId, projectId, kind, title, fileId, url, stageId: dto?.stageId ? String(dto.stageId) : null, uploadedByStudentId: studentId },
    });
    const fresh = await this.prisma.project.findFirst({ where: { id: projectId, tenantId }, include: this.projectInclude });
    return (await this.decorateProjects(tenantId, [fresh], { forStudentId: studentId }))[0];
  }

  async deleteDocument(tenantId: string, studentId: string, projectId: string, docId: string) {
    const p = await this.assertMember(tenantId, projectId, studentId);
    const d = p.documents.find((x) => x.id === docId);
    if (!d) throw new NotFoundException('Document not found.');
    if (d.uploadedByStudentId !== studentId) throw new ForbiddenException('You can remove only documents you added.');
    await this.prisma.projectDocument.delete({ where: { id: docId } });
    return { success: true };
  }

  /** Guide, panel, HOD/admin: one project in full. */
  async staffGetProject(tenantId: string, projectId: string, user: any) {
    const a = await this.actor(tenantId, user);
    const p = await this.loadProject(tenantId, projectId);
    const involved = a.staff && (p.guideStaffId === a.staff.id || (p.panelStaffIds || []).includes(a.staff.id) || p.guideRequestStaffId === a.staff.id);
    if (!involved) {
      const scope = await this.scope(tenantId, user).catch(() => null);
      if (!scope || !this.inScope(scope, p.cycle.departmentId)) throw new ForbiddenException('You are not the guide or a panel member of this project.');
    }
    return (await this.decorateProjects(tenantId, [p], { viewerStaffId: a.staff?.id }))[0];
  }

  /** Teachers who can be a guide or panel member (HOD: own department first, then the rest of the college). */
  async staffOptions(tenantId: string, user: any) {
    const scope = await this.scope(tenantId, user);
    const staff = await this.prisma.staffProfile.findMany({
      where: { tenantId, status: { in: ['active', 'Active', 'ACTIVE'] }, staffType: { in: ['Teaching', 'teaching', 'TEACHING', 'Faculty'] } },
      select: { id: true, firstName: true, lastName: true, designation: true, departmentId: true, department: { select: { name: true } } },
      orderBy: { firstName: 'asc' },
    });
    const mineFirst = (x: any) => (scope.all || x.departmentId === scope.departmentId ? 0 : 1);
    return staff
      .sort((a, b) => mineFirst(a) - mineFirst(b) || fullName(a).localeCompare(fullName(b)))
      .map((x) => ({ id: x.id, name: fullName(x), designation: x.designation, department: (x as any).department?.name || '', ownDepartment: mineFirst(x) === 0 }));
  }

  /** Students of a cycle's batch, with the project each is already in (for forming teams). */
  async cycleStudents(tenantId: string, cycleId: string, user: any) {
    const cycle = await this.loadCycle(tenantId, cycleId);
    await this.assertCycleScope(tenantId, user, cycle);
    const [students, members] = await Promise.all([
      this.prisma.studentProfile.findMany({ where: { tenantId, cohortId: cycle.cohortId, status: ACTIVE_STUDENT }, select: { id: true, rollNumber: true, firstName: true, lastName: true, section: { select: { name: true } } }, orderBy: { rollNumber: 'asc' } }),
      this.prisma.projectMember.findMany({ where: { tenantId, project: { cycleId } }, select: { studentId: true, project: { select: { id: true, title: true } } } }),
    ]);
    const inProject = new Map(members.map((m) => [m.studentId, m.project]));
    return students.map((x) => ({ id: x.id, rollNumber: x.rollNumber, name: fullName(x), section: x.section?.name || '', project: inProject.get(x.id) || null }));
  }

  /** Project counts for the teaching methods (NAAC 2.3.1) report: projects tagged as project-based learning. */
  async pblCounts(tenantId: string, departmentId?: string | null) {
    const where: any = { tenantId, tagPbl: true, ...(departmentId ? { cycle: { departmentId } } : {}) };
    const [projects, students] = await Promise.all([
      this.prisma.project.count({ where }),
      this.prisma.projectMember.count({ where: { tenantId, project: where } }),
    ]);
    return { projects, students };
  }

  private async audit(tenantId: string, user: any, action: string, recordId: string, label: string, subModule = 'Projects') {
    await this.auditService?.log({ tenantId, module: 'Academics', subModule, action, recordId, recordLabel: label, performedBy: user?.name || user?.email } as any);
  }
}
