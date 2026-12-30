import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AccessService } from '../../common/access/access.service';
import { AuditService } from '../../common/audit/audit.service';
import { HOD_GROUP_NAME } from '../../common/constants/standard-access-groups';
import { formatDateDDMMYYYY, istDateRangeBounds } from '../../common/helpers/export.helper';
import {
  DEFAULT_METHOD_CODE,
  MAX_ACTIVITY_NOTE,
  MAX_EVIDENCE_FILES,
  PEER_METHOD_CODE,
  REPORT_PERMISSIONS,
  TEACHING_EDIT_WINDOW_DAYS,
  TEACHING_METHOD_CATEGORIES,
  seedTeachingMethodsForTenant,
} from './teaching-methods.constants';

export interface TeachingReportFilters {
  academicYear?: string;
  semester?: string | number;
  departmentId?: string;
  programId?: string;
  staffId?: string;
  subjectId?: string;
  from?: string;
  to?: string;
}

export interface TeachingFieldsInput {
  teachingMethodCodes?: any;
  activityNote?: any;
  evidenceFileIds?: any;
  peerTeacherStudentIds?: any;
}

type ReportScope = { all: true; departmentId?: undefined; departmentName?: undefined } | { all: false; departmentId: string; departmentName: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class TeachingMethodsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ============================================================
  // Settings: the college can switch the feature off (fields are then hidden and ignored).
  // ============================================================
  async isEnabled(tenantId: string): Promise<boolean> {
    const row = await this.prisma.platformSetting
      .findUnique({ where: { key: `${tenantId}:teaching_methods_enabled` } })
      .catch(() => null);
    const v: any = row?.value;
    return v?.enabled !== false;
  }

  async getSettings(tenantId: string) {
    return { enabled: await this.isEnabled(tenantId) };
  }

  async setSettings(tenantId: string, enabled: any, user?: any) {
    const on = !(enabled === false || String(enabled) === 'false');
    const key = `${tenantId}:teaching_methods_enabled`;
    await this.prisma.platformSetting.upsert({
      where: { key },
      update: { value: { enabled: on } as any },
      create: { key, value: { enabled: on } as any },
    });
    await this.audit(tenantId, user, 'UPDATE', key, `Teaching methods switched ${on ? 'on' : 'off'}`);
    return { enabled: on };
  }

  // ============================================================
  // Methods list
  // ============================================================
  async ensureDefaults(tenantId: string) {
    await seedTeachingMethodsForTenant(this.prisma, tenantId);
  }

  private async usageCounts(tenantId: string): Promise<Map<string, number>> {
    const rows: { code: string; n: bigint | number }[] = await this.prisma.$queryRaw(
      Prisma.sql`SELECT code, COUNT(*) AS n FROM (
        SELECT unnest("teachingMethodCodes") AS code FROM "class_sessions" WHERE "tenantId" = ${tenantId}::uuid
        UNION ALL
        SELECT unnest("plannedMethodCodes") AS code FROM "lesson_plans" WHERE "tenantId" = ${tenantId}::uuid
      ) t GROUP BY code`,
    );
    return new Map(rows.map((r) => [String(r.code), Number(r.n)]));
  }

  async list(tenantId: string, includeInactive = false) {
    await this.ensureDefaults(tenantId);
    const methods = await this.prisma.teachingMethod.findMany({
      where: { tenantId, ...(includeInactive ? {} : { isActive: true }) },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    if (!includeInactive) return methods;
    const used = await this.usageCounts(tenantId);
    return methods.map((m) => ({ ...m, usedCount: used.get(m.code) || 0 }));
  }

  private cleanMethodInput(dto: any, partial: boolean) {
    const out: any = {};
    if (!partial || dto.code !== undefined) {
      const code = String(dto.code || '').trim().toUpperCase();
      if (!/^[A-Z0-9_]{2,30}$/.test(code)) {
        throw new BadRequestException('Code must be 2 to 30 letters, digits or underscores (e.g. FLIPPED).');
      }
      out.code = code;
    }
    if (!partial || dto.name !== undefined) {
      const name = String(dto.name || '').trim();
      if (!name || name.length > 100) throw new BadRequestException('Name is required (up to 100 characters).');
      out.name = name;
    }
    if (!partial || dto.category !== undefined) {
      const category = String(dto.category || '').trim().toUpperCase();
      if (!(TEACHING_METHOD_CATEGORIES as readonly string[]).includes(category)) {
        throw new BadRequestException(`Category must be one of: ${TEACHING_METHOD_CATEGORIES.join(', ')}.`);
      }
      out.category = category;
    }
    if (dto.isStudentCentric !== undefined) out.isStudentCentric = dto.isStudentCentric === true || String(dto.isStudentCentric) === 'true';
    else if (!partial) out.isStudentCentric = out.category !== 'LECTURE';
    if (dto.sortOrder !== undefined) {
      const n = Number(dto.sortOrder);
      if (!Number.isInteger(n) || n < 0 || n > 10000) throw new BadRequestException('Sort order must be a whole number.');
      out.sortOrder = n;
    }
    if (partial && dto.isActive !== undefined) out.isActive = dto.isActive === true || String(dto.isActive) === 'true';
    return out;
  }

  async create(tenantId: string, dto: any, user?: any) {
    await this.ensureDefaults(tenantId);
    const data = this.cleanMethodInput(dto || {}, false);
    const dup = await this.prisma.teachingMethod.findFirst({ where: { tenantId, code: data.code } });
    if (dup) throw new ConflictException(`A teaching method with code ${data.code} already exists.`);
    if (data.sortOrder === undefined) {
      const last = await this.prisma.teachingMethod.findFirst({ where: { tenantId }, orderBy: { sortOrder: 'desc' } });
      data.sortOrder = (last?.sortOrder || 0) + 1;
    }
    const created = await this.prisma.teachingMethod.create({ data: { tenantId, ...data, isActive: true } });
    await this.audit(tenantId, user, 'CREATE', created.id, `Teaching method added: ${created.name} (${created.code})`);
    return created;
  }

  async update(tenantId: string, id: string, dto: any, user?: any) {
    const existing = await this.prisma.teachingMethod.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Teaching method not found.');
    const data = this.cleanMethodInput(dto || {}, true);
    if (data.code && data.code !== existing.code) {
      const used = (await this.usageCounts(tenantId)).get(existing.code) || 0;
      if (used > 0) throw new BadRequestException('This method is already used on classes or lesson plans, so its code cannot change. Rename it instead.');
      const dup = await this.prisma.teachingMethod.findFirst({ where: { tenantId, code: data.code } });
      if (dup) throw new ConflictException(`A teaching method with code ${data.code} already exists.`);
    }
    const updated = await this.prisma.teachingMethod.update({ where: { id }, data });
    await this.audit(tenantId, user, 'UPDATE', id, `Teaching method updated: ${updated.name} (${updated.code})${data.isActive === false ? ', hidden' : data.isActive === true ? ', shown' : ''}`);
    return updated;
  }

  async reorder(tenantId: string, ids: any, user?: any) {
    if (!Array.isArray(ids) || ids.length === 0) throw new BadRequestException('ids must be a list of method ids.');
    const clean = Array.from(new Set(ids.map((x: any) => String(x))));
    const found = await this.prisma.teachingMethod.findMany({ where: { tenantId, id: { in: clean } }, select: { id: true } });
    if (found.length !== clean.length) throw new BadRequestException('Some methods were not found in this college.');
    await this.prisma.$transaction(clean.map((id, i) => this.prisma.teachingMethod.update({ where: { id }, data: { sortOrder: i + 1 } })));
    await this.audit(tenantId, user, 'UPDATE', 'reorder', 'Teaching methods re-ordered');
    return this.list(tenantId, true);
  }

  async remove(tenantId: string, id: string, user?: any) {
    const existing = await this.prisma.teachingMethod.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Teaching method not found.');
    const used = (await this.usageCounts(tenantId)).get(existing.code) || 0;
    if (used > 0) throw new BadRequestException(`"${existing.name}" is already used on ${used} class(es) or lesson plan(s). Hide it instead.`);
    await this.prisma.teachingMethod.delete({ where: { id } });
    await this.audit(tenantId, user, 'DELETE', id, `Teaching method deleted: ${existing.name} (${existing.code})`);
    return { success: true };
  }

  // ============================================================
  // Validation of the optional fields on classes and lesson plans
  // ============================================================
  /** Codes must be active methods of this college. Returns the cleaned, de-duplicated list. */
  async validateCodes(tenantId: string, raw: any, label = 'Teaching method'): Promise<string[]> {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new BadRequestException(`${label}: send a list of method codes.`);
    const codes = Array.from(new Set(raw.map((c: any) => String(c || '').trim().toUpperCase()).filter(Boolean)));
    if (codes.length === 0) return [];
    if (codes.length > 12) throw new BadRequestException(`${label}: choose at most 12 methods.`);
    await this.ensureDefaults(tenantId);
    const active = await this.prisma.teachingMethod.findMany({
      where: { tenantId, code: { in: codes }, isActive: true },
      select: { code: true },
    });
    const ok = new Set(active.map((a) => a.code));
    const bad = codes.filter((c) => !ok.has(c));
    if (bad.length) throw new BadRequestException(`${label}: ${bad.join(', ')} is not an active teaching method of this college.`);
    return codes;
  }

  /**
   * Validates whichever of the four class fields were sent. Fields not sent are left out of the
   * result, so a request without them behaves exactly as before (old web build, mobile app).
   */
  async validateSessionFields(tenantId: string, sectionId: string | null, input: TeachingFieldsInput, existingCodes?: string[]) {
    const out: { teachingMethodCodes?: string[]; activityNote?: string | null; evidenceFileIds?: string[]; peerTeacherStudentIds?: string[] } = {};
    if (input.teachingMethodCodes !== undefined) {
      out.teachingMethodCodes = await this.validateCodes(tenantId, input.teachingMethodCodes);
    }
    if (input.activityNote !== undefined) {
      const note = input.activityNote === null ? '' : String(input.activityNote).trim();
      if (note.length > MAX_ACTIVITY_NOTE) throw new BadRequestException(`Activity note can be up to ${MAX_ACTIVITY_NOTE} characters.`);
      out.activityNote = note || null;
    }
    if (input.evidenceFileIds !== undefined) {
      if (!Array.isArray(input.evidenceFileIds)) throw new BadRequestException('Evidence: send a list of file ids.');
      const ids = Array.from(new Set(input.evidenceFileIds.map((x: any) => String(x || '').trim()).filter(Boolean)));
      if (ids.length > MAX_EVIDENCE_FILES) throw new BadRequestException(`Evidence: up to ${MAX_EVIDENCE_FILES} photos or files.`);
      if (ids.some((x) => !UUID_RE.test(x))) throw new BadRequestException('Evidence: invalid file id.');
      if (ids.length) {
        const found = await this.prisma.storedFile.count({ where: { tenantId, id: { in: ids } } });
        if (found !== ids.length) throw new BadRequestException('Evidence: a file was not found in this college.');
      }
      out.evidenceFileIds = ids;
    }
    const codesAfter = out.teachingMethodCodes ?? existingCodes ?? [];
    if (input.peerTeacherStudentIds !== undefined) {
      if (!Array.isArray(input.peerTeacherStudentIds)) throw new BadRequestException('Peer teachers: send a list of student ids.');
      const ids = Array.from(new Set(input.peerTeacherStudentIds.map((x: any) => String(x || '').trim()).filter(Boolean)));
      if (ids.length && !codesAfter.includes(PEER_METHOD_CODE)) {
        throw new BadRequestException('Peer teachers can be picked only when Peer teaching is one of the methods.');
      }
      if (ids.length > 30) throw new BadRequestException('Peer teachers: pick at most 30 students.');
      if (ids.some((x) => !UUID_RE.test(x))) throw new BadRequestException('Peer teachers: invalid student id.');
      if (ids.length) {
        if (!sectionId) throw new BadRequestException('Peer teachers need a class with a section.');
        const inSection = await this.prisma.studentProfile.count({ where: { tenantId, id: { in: ids }, sectionId } });
        if (inSection !== ids.length) throw new BadRequestException('Peer teachers must be students of this section.');
      }
      out.peerTeacherStudentIds = ids;
    } else if (out.teachingMethodCodes && !out.teachingMethodCodes.includes(PEER_METHOD_CODE)) {
      // Peer teaching was removed: its students go too.
      out.peerTeacherStudentIds = [];
    }
    return out;
  }

  // ============================================================
  // Changing the method on a class after it was saved
  // ============================================================
  private async actor(tenantId: string, user: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin)
      || (role === 'STAFF' && Boolean(user?.actingAsAdmin));
    const userId = user?.id || user?.userId || user?.sub || null;
    const staff = userId
      ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true, firstName: true, lastName: true } })
      : null;
    const hodDept = staff
      ? await this.prisma.department.findFirst({ where: { tenantId, headStaffId: staff.id }, select: { id: true, name: true } })
      : null;
    return { role, isAdmin, userId, staff, hodDept };
  }

  async updateSessionTeaching(tenantId: string, sessionId: string, dto: TeachingFieldsInput, user: any) {
    if (!(await this.isEnabled(tenantId))) throw new BadRequestException('Teaching methods are switched off for this college.');
    const session = await this.prisma.classSession.findFirst({
      where: { id: sessionId, tenantId },
      include: { subject: { select: { code: true, departmentId: true } } },
    });
    if (!session) throw new NotFoundException('Class session not found.');
    const a = await this.actor(tenantId, user);
    const isHodOfSubject = Boolean(a.hodDept && session.subject?.departmentId === a.hodDept.id);
    if (!a.isAdmin && !isHodOfSubject) {
      if (!a.staff || session.staffId !== a.staff.id) {
        throw new ForbiddenException('You can only change the teaching method of your own classes.');
      }
      const days = this.daysSince(session.sessionDate);
      if (days > TEACHING_EDIT_WINDOW_DAYS) {
        throw new ForbiddenException(
          `The teaching method can be changed for ${TEACHING_EDIT_WINDOW_DAYS} days after the class. Ask your HOD to change it.`,
        );
      }
    }
    const data = await this.validateSessionFields(tenantId, session.sectionId, dto, session.teachingMethodCodes || []);
    if (Object.keys(data).length === 0) throw new BadRequestException('Nothing to change.');
    const updated = await this.prisma.classSession.update({ where: { id: sessionId }, data });
    await this.audit(
      tenantId,
      user,
      'UPDATE',
      sessionId,
      `Teaching method on ${session.subject?.code || ''} class of ${formatDateDDMMYYYY(session.sessionDate)}: ${(updated.teachingMethodCodes || []).join(', ') || 'Not recorded'}`,
      'Class Sessions',
    );
    return this.decorateSessions(tenantId, [updated]).then((r) => r[0]);
  }

  /** Whole calendar days (India time) between the class and today. */
  private daysSince(d: Date): number {
    const ist = (x: Date) => {
      const s = new Date(x.getTime() + 330 * 60000).toISOString().slice(0, 10);
      return Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
    };
    return Math.floor((ist(new Date()) - ist(new Date(d))) / 86400000);
  }

  /** Adds method names, evidence file names and peer teacher names to sessions. */
  async decorateSessions<T extends { teachingMethodCodes?: string[]; evidenceFileIds?: string[]; peerTeacherStudentIds?: string[]; tenantId?: string }>(
    tenantId: string,
    sessions: T[],
    opts: { withFiles?: boolean; withPeers?: boolean } = { withFiles: true, withPeers: true },
  ) {
    if (!sessions.length) return sessions as any[];
    const methods = await this.prisma.teachingMethod.findMany({ where: { tenantId }, select: { code: true, name: true, isStudentCentric: true } });
    const byCode = new Map(methods.map((m) => [m.code, m]));
    const fileIds = opts.withFiles ? Array.from(new Set(sessions.flatMap((s) => s.evidenceFileIds || []))) : [];
    const peerIds = opts.withPeers ? Array.from(new Set(sessions.flatMap((s) => s.peerTeacherStudentIds || []))) : [];
    const [files, peers] = await Promise.all([
      fileIds.length
        ? this.prisma.storedFile.findMany({ where: { tenantId, id: { in: fileIds } }, select: { id: true, originalName: true, mimeType: true } })
        : Promise.resolve([] as any[]),
      peerIds.length
        ? this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: peerIds } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } })
        : Promise.resolve([] as any[]),
    ]);
    const fileById = new Map(files.map((f: any) => [f.id, f]));
    const peerById = new Map(peers.map((p: any) => [p.id, p]));
    return sessions.map((s) => ({
      ...s,
      teachingMethods: (s.teachingMethodCodes || []).map((c) => ({
        code: c,
        name: byCode.get(c)?.name || c,
        isStudentCentric: byCode.get(c)?.isStudentCentric ?? false,
      })),
      ...(opts.withFiles ? { evidenceFiles: (s.evidenceFileIds || []).map((id) => fileById.get(id)).filter(Boolean) } : {}),
      ...(opts.withPeers
        ? {
            peerTeachers: (s.peerTeacherStudentIds || []).map((id) => {
              const p: any = peerById.get(id);
              return p ? { id: p.id, rollNumber: p.rollNumber, name: `${p.firstName} ${p.lastName || ''}`.trim() } : null;
            }).filter(Boolean),
          }
        : {}),
    }));
  }

  // ============================================================
  // Reports
  // ============================================================
  /** Admin, Principal, IQAC (or anyone given the report permission): whole college. HOD: own department. Others: refused. */
  async resolveReportScope(tenantId: string, user: any): Promise<ReportScope> {
    const a = await this.actor(tenantId, user);
    if (a.isAdmin) return { all: true };
    if (a.role === 'FACULTY') {
      // Permissions from groups other than the HOD group give the whole college (e.g. a teaching Principal).
      const ctx = a.userId ? await this.access.getContext(tenantId, a.userId) : null;
      const groupIds = (ctx?.groups || []).map((g) => g.id);
      if (groupIds.length) {
        const groups = await this.prisma.accessGroup.findMany({ where: { tenantId, id: { in: groupIds } }, select: { name: true, permissions: true, isAdminGroup: true } });
        const wide = groups.some(
          (g) => g.isAdminGroup || (g.name.trim().toLowerCase() !== HOD_GROUP_NAME.toLowerCase() && (g.permissions || []).some((p) => REPORT_PERMISSIONS.includes(p))),
        );
        if (wide) return { all: true };
      }
      if (a.hodDept) return { all: false, departmentId: a.hodDept.id, departmentName: a.hodDept.name };
    }
    throw new ForbiddenException('The teaching methods report is for the Principal, IQAC, HODs and administrators.');
  }

  private async sessionWhere(tenantId: string, f: TeachingReportFilters, scope: ReportScope): Promise<Prisma.ClassSessionWhereInput> {
    const where: Prisma.ClassSessionWhereInput = { tenantId };
    const and: Prisma.ClassSessionWhereInput[] = [];
    if (f.academicYear) {
      const ay = await this.prisma.academicYear.findFirst({
        where: { tenantId, OR: [{ name: String(f.academicYear) }, ...(UUID_RE.test(String(f.academicYear)) ? [{ id: String(f.academicYear) }] : [])] },
      });
      if (!ay) throw new BadRequestException('Academic year not found.');
      and.push({ sessionDate: { gte: ay.startDate, lte: ay.endDate } });
    }
    const range = istDateRangeBounds(f.from, f.to);
    if (range) and.push({ sessionDate: range });
    const subject: Prisma.SubjectWhereInput = {};
    if (f.semester !== undefined && f.semester !== '') {
      const n = Number(f.semester);
      if (!Number.isInteger(n) || n < 1 || n > 20) throw new BadRequestException('Semester must be a number.');
      subject.semester = n;
    }
    const dept = scope.all ? f.departmentId : scope.departmentId;
    if (dept) subject.departmentId = dept;
    if (f.programId) subject.programId = f.programId;
    if (Object.keys(subject).length) and.push({ subject });
    if (f.subjectId) and.push({ subjectId: f.subjectId });
    if (f.staffId) and.push({ staffId: f.staffId });
    if (and.length) where.AND = and;
    return where;
  }

  async report(tenantId: string, f: TeachingReportFilters, user: any) {
    const scope = await this.resolveReportScope(tenantId, user);
    await this.ensureDefaults(tenantId);
    const where = await this.sessionWhere(tenantId, f, scope);
    const [methods, sessions] = await Promise.all([
      this.prisma.teachingMethod.findMany({ where: { tenantId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.classSession.findMany({
        where,
        select: {
          id: true, staffId: true, subjectId: true, topicTaught: true, sessionDate: true,
          teachingMethodCodes: true, evidenceFileIds: true, peerTeacherStudentIds: true,
          subject: { select: { id: true, code: true, name: true } },
          staff: { select: { id: true, firstName: true, lastName: true } },
        },
        take: 50000,
      }),
    ]);
    const byCode = new Map(methods.map((m) => [m.code, m]));
    const isSC = (codes: string[]) => codes.some((c) => byCode.get(c)?.isStudentCentric);

    let recorded = 0; let studentCentric = 0; let peer = 0; let evidence = 0;
    const methodCounts = new Map<string, number>();
    const teacherSubject = new Map<string, any>();
    const actualBySubjectMethod = new Map<string, number>();
    for (const s of sessions) {
      const codes = s.teachingMethodCodes || [];
      const has = codes.length > 0;
      if (has) recorded += 1;
      if (has && isSC(codes)) studentCentric += 1;
      if (codes.includes(PEER_METHOD_CODE)) peer += 1;
      if ((s.evidenceFileIds || []).length) evidence += 1;
      for (const c of codes) {
        methodCounts.set(c, (methodCounts.get(c) || 0) + 1);
        const k = `${s.subjectId}|${c}`;
        actualBySubjectMethod.set(k, (actualBySubjectMethod.get(k) || 0) + 1);
      }
      const key = `${s.staffId}|${s.subjectId}`;
      const row = teacherSubject.get(key) || {
        staffId: s.staffId,
        staffName: s.staff ? `${s.staff.firstName} ${s.staff.lastName || ''}`.trim() : '',
        subjectId: s.subjectId,
        subjectCode: s.subject?.code || '',
        subjectName: s.subject?.name || '',
        classes: 0, recorded: 0, studentCentric: 0, methods: {} as Record<string, number>,
      };
      row.classes += 1;
      if (has) row.recorded += 1;
      if (has && isSC(codes)) row.studentCentric += 1;
      for (const c of codes) row.methods[c] = (row.methods[c] || 0) + 1;
      teacherSubject.set(key, row);
    }

    // Planned vs actual, per subject and method, from lesson plans of the same subjects.
    const subjectIds = Array.from(new Set(sessions.map((s) => s.subjectId)));
    const planWhere: Prisma.LessonPlanWhereInput = { tenantId };
    if (f.subjectId) planWhere.subjectId = f.subjectId;
    else planWhere.subjectId = { in: subjectIds };
    if (f.staffId) planWhere.staffId = f.staffId;
    const plans = await this.prisma.lessonPlan.findMany({
      where: planWhere,
      select: { subjectId: true, plannedSessions: true, plannedMethodCodes: true, subject: { select: { code: true, name: true } } },
    });
    const planned = new Map<string, { subjectId: string; subjectCode: string; subjectName: string; code: string; planned: number }>();
    for (const p of plans) {
      for (const c of p.plannedMethodCodes || []) {
        const k = `${p.subjectId}|${c}`;
        const row = planned.get(k) || { subjectId: p.subjectId, subjectCode: p.subject?.code || '', subjectName: p.subject?.name || '', code: c, planned: 0 };
        row.planned += p.plannedSessions || 1;
        planned.set(k, row);
      }
    }
    const subjectInfo = new Map(sessions.map((s) => [s.subjectId, s.subject]));
    const pvaKeys = new Set([...planned.keys(), ...Array.from(actualBySubjectMethod.keys()).filter((k) => byCode.get(k.split('|')[1])?.isStudentCentric)]);
    const plannedVsActual = Array.from(pvaKeys).map((k) => {
      const [subjectId, code] = k.split('|');
      const p = planned.get(k);
      const subj: any = subjectInfo.get(subjectId) || { code: p?.subjectCode, name: p?.subjectName };
      return {
        subjectId,
        subjectCode: subj?.code || '',
        subjectName: subj?.name || '',
        code,
        methodName: byCode.get(code)?.name || code,
        planned: p?.planned || 0,
        actual: actualBySubjectMethod.get(k) || 0,
      };
    }).sort((a, b) => a.subjectCode.localeCompare(b.subjectCode) || a.methodName.localeCompare(b.methodName));

    const knownCodes = new Set(methods.map((m) => m.code));
    const byMethod = [
      ...methods.map((m) => ({ code: m.code, name: m.name, category: m.category, isStudentCentric: m.isStudentCentric, isActive: m.isActive, classes: methodCounts.get(m.code) || 0 })),
      ...Array.from(methodCounts.keys()).filter((c) => !knownCodes.has(c)).map((c) => ({ code: c, name: c, category: '', isStudentCentric: false, isActive: false, classes: methodCounts.get(c) || 0 })),
    ];

    return {
      scope: scope.all ? { all: true } : { all: false, departmentId: scope.departmentId, departmentName: scope.departmentName },
      summary: {
        classesHeld: sessions.length,
        recorded,
        notRecorded: sessions.length - recorded,
        studentCentric,
        studentCentricShare: recorded ? Math.round((studentCentric / recorded) * 1000) / 10 : 0,
        peerTeachingSessions: peer,
        withEvidence: evidence,
      },
      byMethod,
      byTeacherSubject: Array.from(teacherSubject.values()).sort((a, b) => a.staffName.localeCompare(b.staffName) || a.subjectCode.localeCompare(b.subjectCode)),
      plannedVsActual,
      truncated: sessions.length >= 50000,
    };
  }

  async reportSessions(tenantId: string, f: TeachingReportFilters & { page?: any; limit?: any; sessionId?: string }, user: any) {
    const scope = await this.resolveReportScope(tenantId, user);
    const where = await this.sessionWhere(tenantId, f, scope);
    if (f.sessionId) {
      if (!UUID_RE.test(String(f.sessionId))) throw new BadRequestException('Invalid session id.');
      where.AND = [...((where.AND as Prisma.ClassSessionWhereInput[]) || []), { id: f.sessionId }];
    }
    const page = Math.max(1, Number(f.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(f.limit) || 25));
    const [total, rows] = await Promise.all([
      this.prisma.classSession.count({ where }),
      this.prisma.classSession.findMany({
        where,
        orderBy: [{ sessionDate: 'desc' }, { periodNumber: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          subject: { select: { code: true, name: true } },
          staff: { select: { firstName: true, lastName: true } },
          section: { select: { name: true } },
        },
      }),
    ]);
    const items = (await this.decorateSessions(tenantId, rows)).map((s: any) => this.sessionRow(s));
    return { items, total, page, limit };
  }

  private sessionRow(s: any) {
    return {
      id: s.id,
      sessionDate: s.sessionDate,
      date: formatDateDDMMYYYY(s.sessionDate),
      periodNumber: s.periodNumber,
      subjectCode: s.subject?.code || '',
      subjectName: s.subject?.name || '',
      section: s.cohortName || s.section?.name || '',
      teacher: s.staff ? `${s.staff.firstName} ${s.staff.lastName || ''}`.trim() : '',
      topicTaught: s.topicTaught,
      methods: s.teachingMethods || [],
      methodsLabel: (s.teachingMethods || []).map((m: any) => m.name).join(', ') || 'Not recorded',
      activityNote: s.activityNote || '',
      evidenceFiles: s.evidenceFiles || [],
      peerTeachers: s.peerTeachers || [],
    };
  }

  private evidenceLink(sessionId: string) {
    const base = String(process.env.FRONTEND_URL || '').replace(/\/+$/, '');
    return `${base}/unilms/org/academics/teaching_methods_report?session=${sessionId}`;
  }

  /** Session list for the Excel export (all matching rows). */
  async exportRows(tenantId: string, f: TeachingReportFilters, user: any) {
    const scope = await this.resolveReportScope(tenantId, user);
    const where = await this.sessionWhere(tenantId, f, scope);
    const rows = await this.prisma.classSession.findMany({
      where,
      orderBy: [{ sessionDate: 'desc' }, { periodNumber: 'asc' }],
      take: 50001,
      include: {
        subject: { select: { code: true, name: true } },
        staff: { select: { firstName: true, lastName: true } },
        section: { select: { name: true } },
      },
    });
    return (await this.decorateSessions(tenantId, rows)).map((s: any) => ({ ...this.sessionRow(s), evidenceLink: (s.evidenceFileIds || []).length ? this.evidenceLink(s.id) : '' }));
  }

  /** NAAC 2.3.1: each student-centric method with sessions, subjects, teachers, example topics and evidence links. */
  async naacRows(tenantId: string, f: TeachingReportFilters, user: any) {
    const scope = await this.resolveReportScope(tenantId, user);
    await this.ensureDefaults(tenantId);
    const where = await this.sessionWhere(tenantId, f, scope);
    const [methods, sessions] = await Promise.all([
      this.prisma.teachingMethod.findMany({ where: { tenantId, isStudentCentric: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.classSession.findMany({
        where: { ...where, NOT: { teachingMethodCodes: { isEmpty: true } } },
        orderBy: { sessionDate: 'desc' },
        take: 50000,
        select: {
          id: true, topicTaught: true, sessionDate: true, teachingMethodCodes: true, evidenceFileIds: true,
          subject: { select: { code: true, name: true } },
          staff: { select: { firstName: true, lastName: true } },
        },
      }),
    ]);
    const rows = methods.map((m) => {
      const list = sessions.filter((s) => (s.teachingMethodCodes || []).includes(m.code));
      const subjects = Array.from(new Set(list.map((s) => s.subject?.code).filter(Boolean)));
      const teachers = Array.from(new Set(list.map((s) => (s.staff ? `${s.staff.firstName} ${s.staff.lastName || ''}`.trim() : '')).filter(Boolean)));
      const topics = Array.from(new Set(list.map((s) => s.topicTaught).filter(Boolean))).slice(0, 5);
      const evidence = list.filter((s) => (s.evidenceFileIds || []).length).slice(0, 10).map((s) => ({
        sessionId: s.id,
        date: formatDateDDMMYYYY(s.sessionDate),
        subjectCode: s.subject?.code || '',
        link: this.evidenceLink(s.id),
      }));
      return {
        code: m.code,
        method: m.name,
        category: m.category,
        sessions: list.length,
        subjects,
        teachers,
        exampleTopics: topics,
        evidence,
        evidenceSessions: list.filter((s) => (s.evidenceFileIds || []).length).length,
      };
    }).filter((r) => r.sessions > 0);
    const total = await this.prisma.classSession.count({ where });
    const recorded = sessions.length;
    const sc = sessions.filter((s) => (s.teachingMethodCodes || []).some((c) => methods.some((m) => m.code === c))).length;
    const beyondClass = await this.beyondClassActivity(tenantId, f, scope);
    return {
      beyondClass,
      scope: scope.all ? 'Whole college' : `Department: ${scope.departmentName}`,
      period: [f.academicYear ? `Academic year ${f.academicYear}` : '', f.from ? `from ${formatDateDDMMYYYY(f.from)}` : '', f.to ? `to ${formatDateDDMMYYYY(f.to)}` : ''].filter(Boolean).join(' ') || 'All dates',
      generatedOn: formatDateDDMMYYYY(new Date()),
      classesHeld: total,
      classesRecorded: recorded,
      studentCentricClasses: sc,
      studentCentricShare: recorded ? Math.round((sc / recorded) * 1000) / 10 : 0,
      rows,
    };
  }

  /**
   * Phase 2 and 3 activity outside class sessions, for the NAAC 2.3.1 export:
   * group assignments, self-study tasks, problem sets, and projects tagged as project-based learning.
   */
  private async beyondClassActivity(tenantId: string, f: TeachingReportFilters, scope: ReportScope) {
    const dept = scope.all ? f.departmentId : scope.departmentId;
    const ay = f.academicYear
      ? await this.prisma.academicYear.findFirst({ where: { tenantId, OR: [{ name: String(f.academicYear) }, ...(UUID_RE.test(String(f.academicYear)) ? [{ id: String(f.academicYear) }] : [])] } })
      : null;
    const range = istDateRangeBounds(f.from, f.to);
    const created: any = range ? { createdAt: range } : ay ? { createdAt: { gte: ay.startDate, lte: ay.endDate } } : {};
    const subj: any = dept ? { subject: { departmentId: dept } } : {};
    const base = { tenantId, kind: 'ASSIGNMENT', ...created, ...subj };
    const [groupAssignments, selfStudy, problemSets] = await Promise.all([
      this.prisma.continuousAssessment.count({ where: { ...base, isGroupAssignment: true } }),
      this.prisma.continuousAssessment.count({ where: { ...base, activityType: 'SELF_STUDY' } }),
      this.prisma.continuousAssessment.count({ where: { ...base, activityType: 'PROBLEM_SET' } }),
    ]);
    const projWhere: any = { tenantId, tagPbl: true, ...created, ...(dept ? { cycle: { departmentId: dept } } : {}) };
    const [projects, projectStudents] = await Promise.all([
      this.prisma.project.count({ where: projWhere }),
      this.prisma.projectMember.count({ where: { tenantId, project: projWhere } }),
    ]);
    return { groupAssignments, selfStudyTasks: selfStudy, problemSets, pblProjects: projects, pblProjectStudents: projectStudents };
  }

  // ============================================================
  // Dashboards
  // ============================================================
  /** "This semester": the active semester containing today, else the current academic year, else the last 180 days. */
  private async currentPeriod(tenantId: string): Promise<{ from: Date; to: Date; label: string }> {
    const now = new Date();
    const sem = await this.prisma.semester.findFirst({
      where: { tenantId, startDate: { lte: now }, endDate: { gte: now } },
      orderBy: { startDate: 'desc' },
    }).catch(() => null);
    if (sem?.startDate && sem?.endDate) return { from: sem.startDate, to: sem.endDate, label: sem.name };
    const ay = await this.prisma.academicYear.findFirst({
      where: { tenantId, startDate: { lte: now }, endDate: { gte: now } },
      orderBy: { startDate: 'desc' },
    });
    if (ay) return { from: ay.startDate, to: ay.endDate, label: ay.name };
    return { from: new Date(now.getTime() - 180 * 86400000), to: now, label: 'Last 180 days' };
  }

  private async countShare(tenantId: string, where: Prisma.ClassSessionWhereInput) {
    const methods = await this.prisma.teachingMethod.findMany({ where: { tenantId, isStudentCentric: true }, select: { code: true } });
    const scCodes = methods.map((m) => m.code);
    const [classes, recorded, studentCentric] = await Promise.all([
      this.prisma.classSession.count({ where }),
      this.prisma.classSession.count({ where: { ...where, NOT: { teachingMethodCodes: { isEmpty: true } } } }),
      scCodes.length ? this.prisma.classSession.count({ where: { ...where, teachingMethodCodes: { hasSome: scCodes } } }) : Promise.resolve(0),
    ]);
    return { classes, recorded, studentCentric, share: recorded ? Math.round((studentCentric / recorded) * 1000) / 10 : 0 };
  }

  async mySummary(tenantId: string, user: any) {
    const enabled = await this.isEnabled(tenantId);
    await this.ensureDefaults(tenantId);
    const a = await this.actor(tenantId, user);
    const period = await this.currentPeriod(tenantId);
    const range = { sessionDate: { gte: period.from, lte: period.to } };
    const mine = a.staff ? await this.countShare(tenantId, { tenantId, staffId: a.staff.id, ...range }) : null;
    const department = a.hodDept
      ? { departmentId: a.hodDept.id, departmentName: a.hodDept.name, ...(await this.countShare(tenantId, { tenantId, subject: { departmentId: a.hodDept.id }, ...range })) }
      : null;
    return {
      enabled,
      period: { label: period.label, from: formatDateDDMMYYYY(period.from), to: formatDateDDMMYYYY(period.to) },
      mine,
      department,
    };
  }

  /** College-wide figure for the Principal / MIS dashboard tile (same scope rules as the report). */
  async collegeSummary(tenantId: string, user: any) {
    const scope = await this.resolveReportScope(tenantId, user);
    await this.ensureDefaults(tenantId);
    const period = await this.currentPeriod(tenantId);
    const where: Prisma.ClassSessionWhereInput = {
      tenantId,
      sessionDate: { gte: period.from, lte: period.to },
      ...(scope.all ? {} : { subject: { departmentId: scope.departmentId } }),
    };
    return {
      enabled: await this.isEnabled(tenantId),
      period: { label: period.label, from: formatDateDDMMYYYY(period.from), to: formatDateDDMMYYYY(period.to) },
      ...(await this.countShare(tenantId, where)),
    };
  }

  /** Default for the attendance form: the lesson plan's planned method for this topic, else Lecture. */
  static defaultCodes(planned?: string[] | null) {
    return planned && planned.length ? planned : [DEFAULT_METHOD_CODE];
  }

  private async audit(tenantId: string, user: any, action: string, recordId: string, label: string, subModule = 'Teaching Methods') {
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule,
      action,
      recordId,
      recordLabel: label,
      performedBy: user?.name || user?.email,
    } as any);
  }
}
