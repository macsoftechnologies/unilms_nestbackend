import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { getStudentCurrentSubjects } from '../../common/helpers/student-subjects.helper';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { formatDateDDMMYYYY } from '../../common/helpers/export.helper';

export const ACTIVITY_TYPES = ['STANDARD', 'SELF_STUDY', 'PROBLEM_SET'] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_STUDENT = { in: ['Active', 'active', 'ACTIVE'] };

export interface RubricCriterion { criterion: string; max: number }

/**
 * Teaching methods Phase 2: student groups, group assignments, rubrics, peer ratings,
 * self-study tasks and peer teaching. Marks stay one AssignmentSubmission and one
 * ContinuousAssessmentMark per student, so CIA, grade cards, OBE and exports are unchanged.
 */
@Injectable()
export class LearningActivitiesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ============================================================
  // Who is asking
  // ============================================================
  async actor(tenantId: string, user: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin)
      || (role === 'STAFF' && Boolean(user?.actingAsAdmin));
    const userId = user?.id || user?.userId || user?.sub || null;
    const staff = userId ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true, departmentId: true } }) : null;
    const hodDept = staff ? await this.prisma.department.findFirst({ where: { tenantId, headStaffId: staff.id }, select: { id: true } }) : null;
    const allocations = staff
      ? await this.prisma.facultySubjectAllocation.findMany({ where: { tenantId, staffId: staff.id }, select: { subjectId: true, sectionId: true, isClassTeacher: true } })
      : [];
    const classTeacherSections = allocations.filter((x) => x.isClassTeacher && x.sectionId).map((x) => x.sectionId as string);
    return { role, isAdmin, userId, staff, hodDeptId: hodDept?.id || null, allocations, classTeacherSections };
  }

  /** Teacher of this subject in this section, HOD of the subject's department, or admin. */
  async assertCanManage(tenantId: string, user: any, subjectId: string, sectionId: string) {
    const a = await this.actor(tenantId, user);
    if (a.isAdmin) return a;
    if (a.allocations.some((x) => x.subjectId === subjectId && x.sectionId === sectionId)) return a;
    if (a.hodDeptId) {
      const subj = await this.prisma.subject.findFirst({ where: { id: subjectId, tenantId }, select: { departmentId: true } });
      if (subj?.departmentId === a.hodDeptId) return a;
    }
    throw new ForbiddenException('Only the teacher of this subject and section, the HOD or an administrator can manage its groups.');
  }

  // ============================================================
  // Group sets
  // ============================================================
  private setInclude = {
    groups: {
      orderBy: [{ sortOrder: 'asc' as const }, { name: 'asc' as const }],
      include: { members: { select: { studentId: true } } },
    },
  };

  private async decorateSets(tenantId: string, sets: any[]) {
    const studentIds = Array.from(new Set(sets.flatMap((s) => s.groups.flatMap((g: any) => g.members.map((m: any) => m.studentId)))));
    const [students, subjects, sections, used] = await Promise.all([
      studentIds.length
        ? this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: studentIds } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } })
        : Promise.resolve([] as any[]),
      this.prisma.subject.findMany({ where: { tenantId, id: { in: Array.from(new Set(sets.map((s) => s.subjectId))) } }, select: { id: true, code: true, name: true } }),
      this.prisma.section.findMany({ where: { tenantId, id: { in: Array.from(new Set(sets.map((s) => s.sectionId))) } }, select: { id: true, name: true } }),
      sets.length
        ? this.prisma.continuousAssessment.groupBy({ by: ['groupSetId'], where: { tenantId, groupSetId: { in: sets.map((s) => s.id) } }, _count: { _all: true } })
        : Promise.resolve([] as any[]),
    ]);
    const st = new Map(students.map((x: any) => [x.id, { id: x.id, rollNumber: x.rollNumber, name: `${x.firstName} ${x.lastName || ''}`.trim() }]));
    const subj = new Map(subjects.map((x) => [x.id, x]));
    const sec = new Map(sections.map((x) => [x.id, x]));
    const usedBy = new Map(used.map((u: any) => [u.groupSetId, u._count._all]));
    return sets.map((s) => ({
      id: s.id,
      name: s.name,
      subjectId: s.subjectId,
      sectionId: s.sectionId,
      subject: subj.get(s.subjectId) || null,
      section: sec.get(s.sectionId) || null,
      academicYear: s.academicYear,
      createdAt: s.createdAt,
      usedByAssignments: usedBy.get(s.id) || 0,
      groups: s.groups.map((g: any) => ({
        id: g.id,
        name: g.name,
        sortOrder: g.sortOrder,
        members: g.members.map((m: any) => st.get(m.studentId)).filter(Boolean).sort((x: any, y: any) => String(x.rollNumber).localeCompare(String(y.rollNumber))),
      })),
    }));
  }

  async listGroupSets(tenantId: string, user: any, q: { subjectId?: string; sectionId?: string }) {
    const a = await this.actor(tenantId, user);
    const where: any = { tenantId };
    if (q.subjectId) where.subjectId = q.subjectId;
    if (q.sectionId) where.sectionId = q.sectionId;
    if (!a.isAdmin) {
      const or: any[] = a.allocations.filter((x) => x.sectionId).map((x) => ({ subjectId: x.subjectId, sectionId: x.sectionId }));
      if (a.hodDeptId) {
        const deptSubjects = await this.prisma.subject.findMany({ where: { tenantId, departmentId: a.hodDeptId }, select: { id: true } });
        if (deptSubjects.length) or.push({ subjectId: { in: deptSubjects.map((s) => s.id) } });
      }
      if (or.length === 0) return [];
      where.AND = [{ OR: or }];
    }
    const sets = await this.prisma.studentGroupSet.findMany({ where, include: this.setInclude, orderBy: { createdAt: 'desc' } });
    return this.decorateSets(tenantId, sets);
  }

  private async loadSet(tenantId: string, id: string) {
    const set = await this.prisma.studentGroupSet.findFirst({ where: { id, tenantId }, include: this.setInclude });
    if (!set) throw new NotFoundException('Group set not found.');
    return set;
  }

  async getGroupSet(tenantId: string, id: string, user: any) {
    const set = await this.loadSet(tenantId, id);
    await this.assertCanManage(tenantId, user, set.subjectId, set.sectionId);
    return (await this.decorateSets(tenantId, [set]))[0];
  }

  async createGroupSet(tenantId: string, dto: any, user: any) {
    const subjectId = String(dto?.subjectId || '');
    const sectionId = String(dto?.sectionId || '');
    const name = String(dto?.name || '').trim();
    if (!UUID_RE.test(subjectId) || !UUID_RE.test(sectionId)) throw new BadRequestException('Choose the subject and section.');
    if (!name || name.length > 120) throw new BadRequestException('Name is required (up to 120 characters).');
    const [subject, section] = await Promise.all([
      this.prisma.subject.findFirst({ where: { id: subjectId, tenantId }, select: { id: true } }),
      this.prisma.section.findFirst({ where: { id: sectionId, tenantId }, select: { id: true } }),
    ]);
    if (!subject || !section) throw new NotFoundException('Subject or section not found in this college.');
    const a = await this.assertCanManage(tenantId, user, subjectId, sectionId);
    const year = await getActiveAcademicYear(this.prisma, tenantId, true).catch(() => null);
    const created = await this.prisma.studentGroupSet.create({
      data: { tenantId, subjectId, sectionId, name, createdByStaffId: a.staff?.id || null, academicYear: (year as any)?.name ?? null },
      include: this.setInclude,
    });
    await this.audit(tenantId, user, 'CREATE', created.id, `Group set created: ${name}`);
    return (await this.decorateSets(tenantId, [created]))[0];
  }

  async renameGroupSet(tenantId: string, id: string, dto: any, user: any) {
    const set = await this.loadSet(tenantId, id);
    await this.assertCanManage(tenantId, user, set.subjectId, set.sectionId);
    const name = String(dto?.name || '').trim();
    if (!name || name.length > 120) throw new BadRequestException('Name is required (up to 120 characters).');
    await this.prisma.studentGroupSet.update({ where: { id }, data: { name } });
    return this.getGroupSet(tenantId, id, user);
  }

  async deleteGroupSet(tenantId: string, id: string, user: any) {
    const set = await this.loadSet(tenantId, id);
    await this.assertCanManage(tenantId, user, set.subjectId, set.sectionId);
    const used = await this.prisma.continuousAssessment.count({ where: { tenantId, groupSetId: id } });
    if (used > 0) throw new BadRequestException(`This group set is used by ${used} assignment(s), so it cannot be deleted.`);
    await this.prisma.studentGroupSet.delete({ where: { id } });
    await this.audit(tenantId, user, 'DELETE', id, `Group set deleted: ${set.name}`);
    return { success: true };
  }

  /** Groups cannot change once a group assignment using them has submissions (marks belong to those groups). */
  private async assertGroupsEditable(tenantId: string, groupSetId: string) {
    const locked = await this.prisma.assignmentSubmission.count({
      where: { tenantId, assessment: { groupSetId }, groupId: { not: null } },
    });
    if (locked > 0) throw new BadRequestException('Students have already submitted group work with these groups, so the groups cannot change. Make a new group set instead.');
  }

  private async sectionStudents(tenantId: string, sectionId: string) {
    return this.prisma.studentProfile.findMany({
      where: { tenantId, sectionId, status: ACTIVE_STUDENT },
      select: { id: true, rollNumber: true },
      orderBy: { rollNumber: 'asc' },
    });
  }

  private async replaceGroups(tenantId: string, setId: string, groups: { name: string; studentIds: string[] }[]) {
    await this.prisma.$transaction(async (tx) => {
      await tx.studentGroup.deleteMany({ where: { tenantId, groupSetId: setId } });
      for (let i = 0; i < groups.length; i += 1) {
        const g = await tx.studentGroup.create({ data: { tenantId, groupSetId: setId, name: groups[i].name, sortOrder: i + 1 } });
        if (groups[i].studentIds.length) {
          await tx.studentGroupMember.createMany({ data: groups[i].studentIds.map((studentId) => ({ tenantId, groupId: g.id, studentId })) });
        }
      }
    });
  }

  async autoGroups(tenantId: string, id: string, dto: any, user: any) {
    const set = await this.loadSet(tenantId, id);
    await this.assertCanManage(tenantId, user, set.subjectId, set.sectionId);
    await this.assertGroupsEditable(tenantId, id);
    const mode = String(dto?.mode || 'random').toLowerCase();
    if (!['random', 'roll'].includes(mode)) throw new BadRequestException('mode must be random or roll.');
    const size = Number(dto?.groupSize);
    if (!Number.isInteger(size) || size < 2 || size > 30) throw new BadRequestException('Group size must be a whole number from 2 to 30.');
    const students = await this.sectionStudents(tenantId, set.sectionId);
    if (students.length < 2) throw new BadRequestException('This section has fewer than 2 active students.');
    const ids = students.map((s) => s.id);
    if (mode === 'random') {
      for (let i = ids.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
    }
    const groups: { name: string; studentIds: string[] }[] = [];
    for (let i = 0; i < ids.length; i += size) groups.push({ name: `Group ${groups.length + 1}`, studentIds: ids.slice(i, i + size) });
    // A last group of one joins the group before it.
    if (groups.length > 1 && groups[groups.length - 1].studentIds.length === 1) {
      const lone = groups.pop()!;
      groups[groups.length - 1].studentIds.push(...lone.studentIds);
    }
    await this.replaceGroups(tenantId, id, groups);
    await this.audit(tenantId, user, 'UPDATE', id, `Groups made ${mode === 'random' ? 'at random' : 'by roll number'} (size ${size}) in ${set.name}`);
    return this.getGroupSet(tenantId, id, user);
  }

  async saveGroups(tenantId: string, id: string, dto: any, user: any) {
    const set = await this.loadSet(tenantId, id);
    await this.assertCanManage(tenantId, user, set.subjectId, set.sectionId);
    await this.assertGroupsEditable(tenantId, id);
    const raw = Array.isArray(dto?.groups) ? dto.groups : null;
    if (!raw) throw new BadRequestException('Send the groups as a list.');
    if (raw.length > 100) throw new BadRequestException('At most 100 groups.');
    const inSection = new Set((await this.sectionStudents(tenantId, set.sectionId)).map((s) => s.id));
    const seen = new Set<string>();
    const groups = raw.map((g: any, i: number) => {
      const name = String(g?.name || `Group ${i + 1}`).trim().slice(0, 80) || `Group ${i + 1}`;
      const studentIds = Array.from(new Set((Array.isArray(g?.studentIds) ? g.studentIds : []).map((x: any) => String(x))));
      for (const sid of studentIds as string[]) {
        if (!inSection.has(sid)) throw new BadRequestException('Group members must be active students of this section.');
        if (seen.has(sid)) throw new BadRequestException('A student can be in only one group of a set.');
        seen.add(sid);
      }
      return { name, studentIds: studentIds as string[] };
    });
    await this.replaceGroups(tenantId, id, groups);
    await this.audit(tenantId, user, 'UPDATE', id, `Groups saved in ${set.name}: ${groups.length} group(s)`);
    return this.getGroupSet(tenantId, id, user);
  }

  /** The student's groups, with members, for the portal. */
  async studentGroups(tenantId: string, studentId: string) {
    const memberships = await this.prisma.studentGroupMember.findMany({
      where: { tenantId, studentId },
      include: { group: { include: { groupSet: true, members: { select: { studentId: true } } } } },
    });
    if (!memberships.length) return [];
    const studentIds = Array.from(new Set(memberships.flatMap((m) => m.group.members.map((x) => x.studentId))));
    const [students, subjects] = await Promise.all([
      this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: studentIds } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } }),
      this.prisma.subject.findMany({ where: { tenantId, id: { in: memberships.map((m) => m.group.groupSet.subjectId) } }, select: { id: true, code: true, name: true } }),
    ]);
    const st = new Map(students.map((x) => [x.id, x]));
    const subj = new Map(subjects.map((x) => [x.id, x]));
    return memberships.map((m) => ({
      groupSetId: m.group.groupSetId,
      groupSetName: m.group.groupSet.name,
      subject: subj.get(m.group.groupSet.subjectId) || null,
      groupId: m.group.id,
      groupName: m.group.name,
      members: m.group.members.map((x) => st.get(x.studentId)).filter(Boolean)
        .map((x: any) => ({ id: x.id, rollNumber: x.rollNumber, name: `${x.firstName} ${x.lastName || ''}`.trim(), isMe: x.id === studentId }))
        .sort((a: any, b: any) => String(a.rollNumber).localeCompare(String(b.rollNumber))),
    }));
  }

  async findStudentGroup(tenantId: string, groupSetId: string, studentId: string) {
    const m = await this.prisma.studentGroupMember.findFirst({
      where: { tenantId, studentId, group: { groupSetId } },
      include: { group: { include: { members: { select: { studentId: true } } } } },
    });
    return m ? { id: m.group.id, name: m.group.name, memberIds: m.group.members.map((x) => x.studentId) } : null;
  }

  // ============================================================
  // Assignment settings (called from create / update assessment)
  // ============================================================
  validateRubric(raw: any): RubricCriterion[] | null {
    if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) return null;
    if (!Array.isArray(raw)) throw new BadRequestException('Rubric must be a list of criteria.');
    if (raw.length > 6) throw new BadRequestException('A rubric can have up to 6 criteria.');
    return raw.map((c: any, i: number) => {
      const criterion = String(c?.criterion || '').trim();
      const max = Number(c?.max);
      if (!criterion || criterion.length > 80) throw new BadRequestException(`Rubric criterion ${i + 1} needs a name (up to 80 characters).`);
      if (!Number.isFinite(max) || max <= 0 || max > 1000) throw new BadRequestException(`Rubric criterion "${criterion}" needs marks above 0.`);
      return { criterion, max: Math.round(max * 100) / 100 };
    });
  }

  /**
   * Validates the optional Phase 2 fields of an assignment. Returns only the fields that were sent
   * (plus maxMarks when a rubric or a self-study task decides it).
   */
  async assignmentFields(
    tenantId: string,
    dto: any,
    ctx: { subjectId: string; sectionId: string | null; kind: string; existing?: any; hasSubmissions?: boolean; maxMarksSent?: boolean; maxMarks?: number },
  ) {
    const out: any = {};
    const sent = (k: string) => dto?.[k] !== undefined;
    if (!['isGroupAssignment', 'groupSetId', 'peerRatingEnabled', 'rubricJson', 'activityType'].some(sent)) return out;
    if (ctx.kind !== 'ASSIGNMENT') throw new BadRequestException('Group work, rubrics and activity types apply to assignments only.');

    if (sent('activityType')) {
      const t = String(dto.activityType || 'STANDARD').toUpperCase();
      if (!(ACTIVITY_TYPES as readonly string[]).includes(t)) throw new BadRequestException(`Activity type must be one of: ${ACTIVITY_TYPES.join(', ')}.`);
      out.activityType = t;
    }
    const groupOn = sent('isGroupAssignment') ? dto.isGroupAssignment === true || String(dto.isGroupAssignment) === 'true' : Boolean(ctx.existing?.isGroupAssignment);
    const changesGroup = sent('isGroupAssignment') || sent('groupSetId');
    if (changesGroup && ctx.hasSubmissions) {
      const before = { on: Boolean(ctx.existing?.isGroupAssignment), set: ctx.existing?.groupSetId || null };
      const after = { on: groupOn, set: groupOn ? (sent('groupSetId') ? dto.groupSetId || null : before.set) : null };
      if (before.on !== after.on || before.set !== after.set) throw new BadRequestException('Students have already submitted, so group settings cannot change.');
    }
    if (sent('isGroupAssignment')) out.isGroupAssignment = groupOn;
    if (groupOn) {
      const setId = sent('groupSetId') ? String(dto.groupSetId || '') : ctx.existing?.groupSetId;
      if (!setId || !UUID_RE.test(setId)) throw new BadRequestException('Choose the group set for this group assignment.');
      const set = await this.prisma.studentGroupSet.findFirst({ where: { id: setId, tenantId }, select: { subjectId: true, sectionId: true } });
      if (!set) throw new BadRequestException('Group set not found in this college.');
      if (set.subjectId !== ctx.subjectId || (ctx.sectionId && set.sectionId !== ctx.sectionId)) {
        throw new BadRequestException('The group set must belong to the same subject and section as the assignment.');
      }
      out.groupSetId = setId;
    } else if (sent('isGroupAssignment')) {
      out.groupSetId = null;
      out.peerRatingEnabled = false;
    }
    if (sent('peerRatingEnabled')) {
      const on = dto.peerRatingEnabled === true || String(dto.peerRatingEnabled) === 'true';
      if (on && !groupOn) throw new BadRequestException('Peer rating is only for group assignments.');
      out.peerRatingEnabled = on;
    }
    if (sent('rubricJson')) {
      const rubric = this.validateRubric(dto.rubricJson);
      out.rubricJson = rubric;
      if (rubric) {
        const total = rubric.reduce((s, c) => s + c.max, 0);
        if (ctx.maxMarksSent && Math.abs(total - Number(ctx.maxMarks)) > 0.001) {
          throw new BadRequestException(`The rubric adds up to ${total}, but Max marks is ${ctx.maxMarks}. Make them match.`);
        }
        out.maxMarks = total;
      }
    }
    return out;
  }

  /** Score from rubric ticks: every criterion within its max; the total becomes the score. */
  scoreFromRubric(rubric: any, raw: any): { score: number; scores: { criterion: string; max: number; score: number }[] } {
    const list: RubricCriterion[] = Array.isArray(rubric) ? rubric : [];
    if (!list.length) throw new BadRequestException('This assignment has no rubric.');
    if (!Array.isArray(raw)) throw new BadRequestException('Send a score for each rubric criterion.');
    const byName = new Map(raw.map((r: any) => [String(r?.criterion || '').trim(), Number(r?.score)]));
    const scores = list.map((c) => {
      const v = byName.get(c.criterion);
      if (v === undefined || !Number.isFinite(v) || v < 0 || v > c.max) throw new BadRequestException(`"${c.criterion}" must be between 0 and ${c.max}.`);
      return { criterion: c.criterion, max: c.max, score: Math.round(v * 100) / 100 };
    });
    return { score: Math.round(scores.reduce((s, x) => s + x.score, 0) * 100) / 100, scores };
  }

  // ============================================================
  // Group submission and grading
  // ============================================================
  /** Saves the same submission for every member of the student's group. */
  async submitForGroup(tenantId: string, assessment: any, studentId: string, payload: { text: string | null; fileId: string | null; isLate: boolean; now: Date }) {
    const group = await this.findStudentGroup(tenantId, assessment.groupSetId, studentId);
    if (!group) throw new ForbiddenException('You are not in a group for this group assignment. Ask your teacher to add you.');
    const graded = await this.prisma.assignmentSubmission.count({
      where: { tenantId, assessmentId: assessment.id, studentId: { in: group.memberIds }, status: 'GRADED' },
    });
    if (graded > 0) throw new BadRequestException('Your group\'s work has already been graded and cannot be resubmitted.');
    await this.prisma.$transaction(
      group.memberIds.map((sid) =>
        this.prisma.assignmentSubmission.upsert({
          where: { assessmentId_studentId: { assessmentId: assessment.id, studentId: sid } },
          update: { text: payload.text, fileId: payload.fileId, submittedAt: payload.now, isLate: payload.isLate, status: 'SUBMITTED', groupId: group.id, submittedByStudentId: studentId },
          create: { tenantId, assessmentId: assessment.id, studentId: sid, text: payload.text, fileId: payload.fileId, submittedAt: payload.now, isLate: payload.isLate, status: 'SUBMITTED', groupId: group.id, submittedByStudentId: studentId },
        }),
      ),
    );
    const submission = await this.prisma.assignmentSubmission.findUnique({
      where: { assessmentId_studentId: { assessmentId: assessment.id, studentId } },
      include: { file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } } },
    });
    return { success: true, submission, group: { id: group.id, name: group.name, members: group.memberIds.length } };
  }

  /** Same ownership rule as grading one submission: the assignment's teacher, the teacher of the allocation, or admin. */
  private async assertCanGrade(tenantId: string, user: any, assessment: any) {
    const a = await this.actor(tenantId, user);
    if (a.isAdmin) return a;
    if (!a.staff) throw new ForbiddenException('Only the allocated faculty member can grade this assignment.');
    const owns = assessment.createdByStaffId === a.staff.id
      || a.allocations.some((x) => x.subjectId === assessment.subjectId && (!assessment.sectionId || x.sectionId === assessment.sectionId));
    if (!owns) throw new ForbiddenException('Only the faculty member whose allocation owns this assignment can grade it.');
    return a;
  }

  async gradeGroup(tenantId: string, assessmentId: string, dto: any, user: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({ where: { id: assessmentId, tenantId } });
    if (!assessment) throw new NotFoundException('Assignment not found.');
    if (!assessment.isGroupAssignment || !assessment.groupSetId) throw new BadRequestException('This is not a group assignment.');
    const a = await this.assertCanGrade(tenantId, user, assessment);
    const groupId = String(dto?.groupId || '');
    const group = await this.prisma.studentGroup.findFirst({
      where: { id: groupId, tenantId, groupSetId: assessment.groupSetId },
      include: { members: { select: { studentId: true } } },
    });
    if (!group) throw new BadRequestException('Group not found in this assignment\'s group set.');
    const maxMarks = Number(assessment.maxMarks || 0);
    let score: number;
    let rubricScores: any = undefined;
    if (dto?.rubricScores !== undefined && Array.isArray(assessment.rubricJson) && (assessment.rubricJson as any[]).length) {
      const r = this.scoreFromRubric(assessment.rubricJson, dto.rubricScores);
      score = r.score;
      rubricScores = r.scores;
    } else {
      score = Number(dto?.score);
    }
    if (!Number.isFinite(score) || score < 0 || score > maxMarks) throw new BadRequestException(`Score must be between 0 and ${maxMarks}.`);
    const feedback = dto?.feedback !== undefined ? String(dto.feedback || '').trim().slice(0, 5000) || null : null;
    const memberIds = group.members.map((m) => m.studentId);
    const subs = await this.prisma.assignmentSubmission.findMany({ where: { tenantId, assessmentId, studentId: { in: memberIds } } });
    if (!subs.some((s) => s.groupId === group.id)) throw new BadRequestException('This group has not submitted yet.');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      for (const sid of memberIds) {
        await tx.assignmentSubmission.upsert({
          where: { assessmentId_studentId: { assessmentId, studentId: sid } },
          update: { score, feedback, status: 'GRADED', gradedByStaffId: a.staff?.id || null, gradedAt: now, groupId: group.id, ...(rubricScores ? { rubricScoresJson: rubricScores } : {}) },
          create: { tenantId, assessmentId, studentId: sid, status: 'GRADED', score, feedback, gradedByStaffId: a.staff?.id || null, gradedAt: now, groupId: group.id, ...(rubricScores ? { rubricScoresJson: rubricScores } : {}) },
        });
        await tx.continuousAssessmentMark.upsert({
          where: { tenantId_assessmentId_studentId: { tenantId, assessmentId, studentId: sid } },
          update: { score, remarks: feedback || 'Graded (group)' },
          create: { tenantId, assessmentId, studentId: sid, score, remarks: feedback || 'Graded (group)' },
        });
      }
    });
    await this.audit(tenantId, user, 'UPDATE', assessmentId, `Group graded: ${group.name} in ${assessment.name}: ${score}/${maxMarks} for ${memberIds.length} member(s)`, 'Assignment Grading');
    return { success: true, groupId: group.id, groupName: group.name, score, members: memberIds.length };
  }

  /** Group name, who submitted, and peer-rating averages for the teacher's submissions list. */
  async submissionExtras(tenantId: string, assessment: any) {
    if (!assessment.isGroupAssignment || !assessment.groupSetId) return null;
    const groups = await this.prisma.studentGroup.findMany({
      where: { tenantId, groupSetId: assessment.groupSetId },
      include: { members: { select: { studentId: true } } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    const groupOf = new Map<string, { id: string; name: string }>();
    groups.forEach((g) => g.members.forEach((m) => groupOf.set(m.studentId, { id: g.id, name: g.name })));
    const ratings = assessment.peerRatingEnabled
      ? await this.prisma.assignmentPeerRating.groupBy({ by: ['rateeStudentId'], where: { tenantId, assessmentId: assessment.id }, _avg: { rating: true }, _count: { _all: true } })
      : [];
    const avg = new Map(ratings.map((r: any) => [r.rateeStudentId, { average: Math.round((r._avg.rating || 0) * 10) / 10, count: r._count._all }]));
    return { groups: groups.map((g) => ({ id: g.id, name: g.name, memberIds: g.members.map((m) => m.studentId) })), groupOf, avg };
  }

  // ============================================================
  // Peer ratings
  // ============================================================
  async ratePeers(tenantId: string, assessmentId: string, studentId: string, dto: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({ where: { id: assessmentId, tenantId } });
    if (!assessment) throw new NotFoundException('Assignment not found.');
    if (!assessment.isGroupAssignment || !assessment.peerRatingEnabled || !assessment.groupSetId) throw new BadRequestException('Peer rating is not switched on for this assignment.');
    const group = await this.findStudentGroup(tenantId, assessment.groupSetId, studentId);
    if (!group) throw new ForbiddenException('You are not in a group for this assignment.');
    const list = Array.isArray(dto?.ratings) ? dto.ratings : null;
    if (!list || !list.length) throw new BadRequestException('Send a rating for your group members.');
    const rows = list.map((r: any) => {
      const ratee = String(r?.studentId || '');
      const rating = Number(r?.rating);
      if (ratee === studentId) throw new BadRequestException('You cannot rate yourself.');
      if (!group.memberIds.includes(ratee)) throw new BadRequestException('You can only rate members of your own group.');
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new BadRequestException('Ratings are whole numbers from 1 to 5.');
      return { ratee, rating, comment: r?.comment ? String(r.comment).trim().slice(0, 500) : null };
    });
    await this.prisma.$transaction(rows.map((r: any) => this.prisma.assignmentPeerRating.upsert({
      where: { assessmentId_raterStudentId_rateeStudentId: { assessmentId, raterStudentId: studentId, rateeStudentId: r.ratee } },
      update: { rating: r.rating, comment: r.comment, groupId: group.id },
      create: { tenantId, assessmentId, groupId: group.id, raterStudentId: studentId, rateeStudentId: r.ratee, rating: r.rating, comment: r.comment },
    })));
    return this.myPeerRatings(tenantId, assessmentId, studentId);
  }

  /** A student sees only the ratings they gave, never what others gave them. */
  async myPeerRatings(tenantId: string, assessmentId: string, studentId: string) {
    const assessment = await this.prisma.continuousAssessment.findFirst({ where: { id: assessmentId, tenantId }, select: { groupSetId: true, peerRatingEnabled: true } });
    if (!assessment) throw new NotFoundException('Assignment not found.');
    const group = assessment.groupSetId ? await this.findStudentGroup(tenantId, assessment.groupSetId, studentId) : null;
    const given = await this.prisma.assignmentPeerRating.findMany({ where: { tenantId, assessmentId, raterStudentId: studentId }, select: { rateeStudentId: true, rating: true, comment: true } });
    const members = group
      ? await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: group.memberIds.filter((x) => x !== studentId) } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } })
      : [];
    return {
      enabled: Boolean(assessment.peerRatingEnabled),
      group: group ? { id: group.id, name: group.name } : null,
      members: members.map((m) => ({ id: m.id, rollNumber: m.rollNumber, name: `${m.firstName} ${m.lastName || ''}`.trim(), myRating: given.find((g) => g.rateeStudentId === m.id)?.rating ?? null })),
    };
  }

  async peerRatingAverages(tenantId: string, assessmentId: string, user: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({ where: { id: assessmentId, tenantId } });
    if (!assessment) throw new NotFoundException('Assignment not found.');
    await this.assertCanGrade(tenantId, user, assessment);
    const extras = await this.submissionExtras(tenantId, assessment);
    if (!extras) return { groups: [] };
    const ids = extras.groups.flatMap((g) => g.memberIds);
    const students = await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } });
    const st = new Map(students.map((s) => [s.id, s]));
    return {
      enabled: Boolean(assessment.peerRatingEnabled),
      groups: extras.groups.map((g) => ({
        id: g.id,
        name: g.name,
        members: g.memberIds.map((sid) => {
          const s: any = st.get(sid);
          return { studentId: sid, rollNumber: s?.rollNumber, name: s ? `${s.firstName} ${s.lastName || ''}`.trim() : '', ...(extras.avg.get(sid) || { average: null, count: 0 }) };
        }),
      })),
    };
  }

  // ============================================================
  // Self-study tasks
  // ============================================================
  async assertEligible(tenantId: string, assessment: any, studentId: string) {
    const { student, subjects } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
    if (!student) throw new ForbiddenException('Student profile not found.');
    if (!subjects.some((s: any) => s.id === assessment.subjectId)) throw new ForbiddenException('This task is not part of your current subjects.');
    if (assessment.sectionId && assessment.sectionId !== student.sectionId) throw new ForbiddenException('This task belongs to a different class section.');
    if (!assessment.sectionId && assessment.cohortId && assessment.cohortId !== student.cohortId) throw new ForbiddenException('This task belongs to a different batch.');
    return student;
  }

  async selfStudyDone(tenantId: string, assessmentId: string, studentId: string) {
    const assessment = await this.prisma.continuousAssessment.findFirst({ where: { id: assessmentId, tenantId } });
    if (!assessment) throw new NotFoundException('Task not found.');
    if (assessment.activityType !== 'SELF_STUDY') throw new BadRequestException('Only self-study tasks can be marked done.');
    if (String(assessment.status || '').toUpperCase() !== 'ACTIVE') throw new BadRequestException('This task is closed.');
    if (assessment.submissionType === 'CBT_QUIZ') throw new BadRequestException('This task is done when you submit its quiz.');
    await this.assertEligible(tenantId, assessment, studentId);
    const now = new Date();
    const isLate = Boolean(assessment.dueAt && now > assessment.dueAt);
    const existing = await this.prisma.assignmentSubmission.findUnique({ where: { assessmentId_studentId: { assessmentId, studentId } } });
    if (existing?.status === 'GRADED') return { success: true, submission: existing };
    const submission = await this.prisma.assignmentSubmission.upsert({
      where: { assessmentId_studentId: { assessmentId, studentId } },
      update: { status: 'SUBMITTED', submittedAt: now, isLate, text: existing?.text || 'Marked done' },
      create: { tenantId, assessmentId, studentId, status: 'SUBMITTED', submittedAt: now, isLate, text: 'Marked done' },
    });
    return { success: true, submission };
  }

  // ============================================================
  // Peer teaching on the student profile
  // ============================================================
  async peerTeaching(tenantId: string, studentId: string) {
    const sessions = await this.prisma.classSession.findMany({
      where: { tenantId, peerTeacherStudentIds: { has: studentId } },
      orderBy: { sessionDate: 'desc' },
      select: { id: true, sessionDate: true, topicTaught: true, subject: { select: { code: true, name: true } } },
    });
    return {
      count: sessions.length,
      sessions: sessions.map((s) => ({ id: s.id, date: formatDateDDMMYYYY(s.sessionDate), topic: s.topicTaught, subjectCode: s.subject?.code || '', subjectName: s.subject?.name || '' })),
    };
  }

  async assertCanViewStudent(tenantId: string, user: any, studentId: string) {
    const a = await this.actor(tenantId, user);
    const st = await this.prisma.studentProfile.findFirst({ where: { id: studentId, tenantId }, select: { id: true, sectionId: true, program: { select: { departmentId: true } } } });
    if (!st) throw new NotFoundException('Student not found.');
    if (a.isAdmin) return;
    if (st.sectionId && (a.classTeacherSections.includes(st.sectionId) || a.allocations.some((x) => x.sectionId === st.sectionId))) return;
    if (a.hodDeptId && st.program?.departmentId === a.hodDeptId) return;
    throw new ForbiddenException('You can see peer teaching only for students you teach, your department or your class.');
  }

  /** Class teacher and HOD: peer teachers of a section with how often each taught. */
  async sectionPeerTeachers(tenantId: string, sectionId: string, user: any) {
    const a = await this.actor(tenantId, user);
    const section = await this.prisma.section.findFirst({ where: { id: sectionId, tenantId }, select: { id: true, name: true, cohort: { select: { program: { select: { departmentId: true } } } } } });
    if (!section) throw new NotFoundException('Section not found.');
    const dept = (section as any).cohort?.program?.departmentId;
    const allowed = a.isAdmin || a.classTeacherSections.includes(sectionId) || Boolean(a.hodDeptId && dept === a.hodDeptId);
    if (!allowed) throw new ForbiddenException('Only the class teacher, the HOD or an administrator can see this list.');
    const sessions = await this.prisma.classSession.findMany({
      where: { tenantId, sectionId, NOT: { peerTeacherStudentIds: { isEmpty: true } } },
      select: { peerTeacherStudentIds: true, sessionDate: true },
    });
    const counts = new Map<string, { n: number; last: Date }>();
    sessions.forEach((s) => (s.peerTeacherStudentIds || []).forEach((id) => {
      const c = counts.get(id) || { n: 0, last: s.sessionDate };
      c.n += 1;
      if (s.sessionDate > c.last) c.last = s.sessionDate;
      counts.set(id, c);
    }));
    const students = counts.size
      ? await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: Array.from(counts.keys()) } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } })
      : [];
    return {
      section: { id: section.id, name: (section as any).name },
      students: students
        .map((s) => ({ studentId: s.id, rollNumber: s.rollNumber, name: `${s.firstName} ${s.lastName || ''}`.trim(), sessions: counts.get(s.id)!.n, lastDate: formatDateDDMMYYYY(counts.get(s.id)!.last) }))
        .sort((x, y) => y.sessions - x.sessions || String(x.rollNumber).localeCompare(String(y.rollNumber))),
    };
  }

  private async audit(tenantId: string, user: any, action: string, recordId: string, label: string, subModule = 'Student Groups') {
    await this.auditService?.log({ tenantId, module: 'Academics', subModule, action, recordId, recordLabel: label, performedBy: user?.name || user?.email } as any);
  }
}
