import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { isLmsFeatureOn } from '../../common/constants/lms-features';
import {
  DEFAULT_DOMAINS,
  InterviewDomainConfig,
  resolveDomainFromProgram,
} from './interview.defaults';
import {
  extractProfileSkills,
  pickInterviewQuestions,
} from './interview.picker';
import { INTERVIEW_CSV_HEADER, parseInterviewCsv } from './interview.csv';

const DOMAINS_SETTING_KEY = 'interview_domains';

@Injectable()
export class InterviewService {
  constructor(private readonly prisma: PrismaService) {}

  toPublicQuestion(q: any) {
    if (!q) return null;
    return {
      id: q.id,
      domain: q.domain,
      targetRoles: q.targetRoles || [],
      skillTags: q.skillTags || [],
      type: q.type,
      difficulty: q.difficulty,
      questionText: q.questionText,
      options: q.options || null,
    };
  }

  async getDomains(): Promise<InterviewDomainConfig[]> {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: DOMAINS_SETTING_KEY },
    });
    if (row?.value && Array.isArray(row.value)) {
      return row.value as unknown as InterviewDomainConfig[];
    }
    return DEFAULT_DOMAINS;
  }

  async saveDomains(domains: InterviewDomainConfig[]) {
    if (!Array.isArray(domains) || domains.length === 0) {
      throw new BadRequestException('Domains list must be a non-empty array.');
    }
    const cleaned = domains.map((d) => ({
      key: String(d.key || '').trim().toUpperCase(),
      label: String(d.label || d.key || '').trim(),
      programMatch: Array.isArray(d.programMatch)
        ? d.programMatch.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
        : [],
      roles: Array.isArray(d.roles)
        ? d.roles.map((r) => String(r).trim()).filter(Boolean)
        : [],
    }));
    await this.prisma.platformSetting.upsert({
      where: { key: DOMAINS_SETTING_KEY },
      update: { value: cleaned as any },
      create: { key: DOMAINS_SETTING_KEY, value: cleaned as any },
    });
    return cleaned;
  }

  async getStudentInterviewProfile(tenantId: string, studentId: string) {
    const [student, careerProfile, domains] = await Promise.all([
      this.prisma.studentProfile.findFirst({
        where: { id: studentId, tenantId },
        include: {
          program: { include: { department: true } },
        },
      }),
      this.prisma.studentCareerProfile.findFirst({
        where: { studentId, tenantId },
      }),
      this.getDomains(),
    ]);
    if (!student) throw new NotFoundException('Student profile not found.');

    const domainCfg = resolveDomainFromProgram(
      domains,
      student.program?.code,
      student.program?.name,
      student.program?.department?.name,
    );
    const skills = extractProfileSkills(careerProfile);

    return {
      studentId: student.id,
      domain: domainCfg.key,
      domainLabel: domainCfg.label,
      programCode: student.program?.code || null,
      programName: student.program?.name || 'General Program',
      departmentId: student.program?.departmentId || null,
      departmentName: student.program?.department?.name || null,
      semester: student.currentSemester || 1,
      skills,
      hasSkills: skills.length > 0,
      roles: domainCfg.roles || [],
    };
  }

  async createSession(
    tenantId: string,
    studentId: string,
    dto: {
      targetRole?: string;
      type?: 'TECHNICAL' | 'HR' | 'MIXED';
      length?: number;
      difficulty?: 'AUTO' | 'EASY' | 'MEDIUM' | 'HARD';
      departmentId?: string;
    },
  ) {
    const baseProfile = await this.getStudentInterviewProfile(tenantId, studentId);
    // Question set: the student's own department, or another department when the college allows it.
    const practice = await this.resolvePracticeDepartment(tenantId, baseProfile, dto?.departmentId);
    const profile = { ...baseProfile, domain: practice.domain, domainLabel: practice.domainLabel, roles: practice.roles, departmentId: practice.departmentId };
    const targetRole = String(dto?.targetRole || profile.roles[0] || 'Graduate Trainee').trim();
    const type = (['TECHNICAL', 'HR', 'MIXED'].includes(String(dto?.type || '').toUpperCase())
      ? String(dto.type).toUpperCase()
      : 'TECHNICAL') as 'TECHNICAL' | 'HR' | 'MIXED';
    const length = Number(dto?.length) === 20 ? 20 : 10;
    const difficulty = (['AUTO', 'EASY', 'MEDIUM', 'HARD'].includes(
      String(dto?.difficulty || '').toUpperCase(),
    )
      ? String(dto.difficulty).toUpperCase()
      : 'AUTO') as 'AUTO' | 'EASY' | 'MEDIUM' | 'HARD';

    const [recentSessions, pool] = await Promise.all([
      this.prisma.interviewSession.findMany({
        where: { tenantId, studentId },
        orderBy: { startedAt: 'desc' },
        take: 3,
        select: { questionIds: true },
      }),
      this.prisma.interviewQuestion.findMany({
        where: {
          isActive: true,
          OR: [
            // Shared questions (all colleges), by subject area.
            { tenantId: null, OR: [{ domain: profile.domain }, { domain: 'GENERAL' }] },
            // Older college questions added without a content creator, by subject area.
            { tenantId, creatorId: null, targetDepartmentIds: { isEmpty: true }, OR: [{ domain: profile.domain }, { domain: 'GENERAL' }] },
            // Content creator questions sent to every department of this college.
            { tenantId, creatorId: { not: null }, targetDepartmentIds: { isEmpty: true } },
            // Content creator questions sent to the student's department.
            ...(profile.departmentId ? [{ tenantId, targetDepartmentIds: { has: profile.departmentId } }] : []),
          ],
        },
        select: {
          id: true,
          tenantId: true,
          creatorId: true,
          targetDepartmentIds: true,
          domain: true,
          targetRoles: true,
          skillTags: true,
          type: true,
          difficulty: true,
        },
      }),
    ]);

    const recentQuestionIds = recentSessions.flatMap((s) => s.questionIds || []);
    // A question the college sent to this student's department (or to all departments) counts
    // as a question for the student's own subject area when picking.
    const poolForPicker = pool.map((q) =>
      q.tenantId && (q.creatorId || (q.targetDepartmentIds || []).length > 0) ? { ...q, domain: profile.domain } : q,
    );
    const picked = pickInterviewQuestions({
      domain: profile.domain,
      semester: profile.semester,
      skills: profile.skills,
      targetRole,
      type,
      length,
      difficulty,
      recentQuestionIds,
      pool: poolForPicker,
    });

    if (picked.questionIds.length === 0) {
      throw new BadRequestException(
        `No practice questions are available yet for ${practice.departmentName || profile.domainLabel}${type === 'HR' ? ' (HR)' : ''}. Try another type or ask your college to add questions.`,
      );
    }

    const sessionId = crypto.randomUUID();
    const session = await this.prisma.interviewSession.create({
      data: {
        id: sessionId,
        tenantId,
        studentId,
        domain: profile.domain,
        targetRole,
        type,
        difficulty,
        questionIds: picked.questionIds,
        practiceDepartmentId: practice.departmentId,
        practiceDepartmentName: practice.departmentName,
        profileSnapshot: {
          programName: profile.programName,
          semester: profile.semester,
          skills: profile.skills,
          gaps: picked.gaps,
          resolvedDifficulty: picked.resolvedDifficulty,
        },
        status: 'IN_PROGRESS',
      },
    });

    const firstQ = await this.prisma.interviewQuestion.findUnique({
      where: { id: picked.questionIds[0] },
    });

    return {
      sessionId: session.id,
      totalQuestions: picked.questionIds.length,
      currentIndex: 1,
      question: this.toPublicQuestion(firstQ),
    };
  }

  private async getOwnedSession(tenantId: string, studentId: string, sessionId: string) {
    const session = await this.prisma.interviewSession.findFirst({
      where: { id: sessionId, tenantId, studentId },
      include: { answers: true },
    });
    if (!session) throw new NotFoundException('Practice session not found.');
    return session;
  }

  async getSessionQuestion(tenantId: string, studentId: string, sessionId: string, n: number) {
    const session = await this.getOwnedSession(tenantId, studentId, sessionId);
    const total = session.questionIds.length;
    if (!Number.isFinite(n) || n < 1 || n > total) {
      throw new BadRequestException(`Question index must be between 1 and ${total}.`);
    }
    const qId = session.questionIds[n - 1];
    const [question, existingAnswer] = await Promise.all([
      this.prisma.interviewQuestion.findUnique({ where: { id: qId } }),
      this.prisma.interviewAnswer.findUnique({
        where: { sessionId_questionId: { sessionId, questionId: qId } },
      }),
    ]);

    const answeredSet = new Set((session.answers || []).map((a) => a.questionId));
    let nextUnansweredIndex = total;
    for (let i = 0; i < total; i++) {
      if (!answeredSet.has(session.questionIds[i])) {
        nextUnansweredIndex = i + 1;
        break;
      }
    }

    return {
      sessionId: session.id,
      status: session.status,
      targetRole: session.targetRole,
      type: session.type,
      totalQuestions: total,
      currentIndex: n,
      nextUnansweredIndex,
      answeredCount: answeredSet.size,
      alreadyAnswered: Boolean(existingAnswer),
      question: this.toPublicQuestion(question),
    };
  }

  async submitAnswer(
    tenantId: string,
    studentId: string,
    sessionId: string,
    dto: {
      questionId: string;
      selectedOptionIndex?: number;
      answerText?: string;
      timeTakenSeconds?: number;
    },
  ) {
    const session = await this.getOwnedSession(tenantId, studentId, sessionId);
    if (session.status !== 'IN_PROGRESS') {
      throw new BadRequestException('This practice session is already closed.');
    }
    if (!dto?.questionId || !session.questionIds.includes(dto.questionId)) {
      throw new BadRequestException('Question does not belong to this session.');
    }

    const existing = await this.prisma.interviewAnswer.findUnique({
      where: { sessionId_questionId: { sessionId, questionId: dto.questionId } },
    });
    if (existing) {
      throw new ConflictException('This question has already been answered.');
    }

    const question = await this.prisma.interviewQuestion.findUnique({
      where: { id: dto.questionId },
    });
    if (!question) throw new NotFoundException('Question not found.');

    let isCorrect: boolean | null = null;
    let selectedOptionIndex: number | null = null;
    let answerText: string | null = null;

    if (question.type === 'MCQ') {
      if (dto.selectedOptionIndex === undefined || dto.selectedOptionIndex === null) {
        throw new BadRequestException('Please select an option.');
      }
      selectedOptionIndex = Number(dto.selectedOptionIndex);
      isCorrect = selectedOptionIndex === question.correctOptionIndex;
    } else {
      const txt = String(dto.answerText || '').trim();
      if (txt.length < 30) {
        throw new BadRequestException('Please write at least 30 characters for your answer.');
      }
      answerText = txt;
    }

    let answer: any;
    try {
      answer = await this.prisma.interviewAnswer.create({
        data: {
          id: crypto.randomUUID(),
          sessionId,
          questionId: question.id,
          selectedOptionIndex,
          answerText,
          isCorrect,
          timeTakenSeconds:
            dto.timeTakenSeconds !== undefined ? Math.max(0, Math.round(Number(dto.timeTakenSeconds))) : null,
        },
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictException('This question has already been answered.');
      }
      throw err;
    }

    // Never return correctOptionIndex/explanation for MCQ here; for SHORT_ANSWER/HR return modelAnswer after saving.
    return {
      id: answer.id,
      questionId: question.id,
      saved: true,
      ...(question.type !== 'MCQ' ? { modelAnswer: question.modelAnswer } : {}),
    };
  }

  async rateAnswer(
    tenantId: string,
    studentId: string,
    sessionId: string,
    questionId: string,
    selfRating: number,
  ) {
    await this.getOwnedSession(tenantId, studentId, sessionId);
    const rating = Math.round(Number(selfRating));
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      throw new BadRequestException('Self rating must be between 1 and 5.');
    }
    const existing = await this.prisma.interviewAnswer.findUnique({
      where: { sessionId_questionId: { sessionId, questionId } },
    });
    if (!existing) throw new NotFoundException('Answer not found for this question.');

    return this.prisma.interviewAnswer.update({
      where: { id: existing.id },
      data: { selfRating: rating },
    });
  }

  async completeSession(tenantId: string, studentId: string, sessionId: string) {
    const session = await this.getOwnedSession(tenantId, studentId, sessionId);
    if (session.status === 'COMPLETED') {
      return this.getSessionResult(tenantId, studentId, sessionId);
    }

    const questions = await this.prisma.interviewQuestion.findMany({
      where: { id: { in: session.questionIds } },
    });
    const qMap = new Map(questions.map((q) => [q.id, q]));

    let mcqScore = 0;
    let mcqTotal = 0;
    const skillBreakdown: Record<string, { correct: number; total: number }> = {};

    for (const ans of session.answers || []) {
      const q = qMap.get(ans.questionId);
      if (!q) continue;
      if (q.type === 'MCQ') {
        mcqTotal++;
        if (ans.isCorrect) mcqScore++;
        for (const tag of q.skillTags || []) {
          const k = String(tag).toLowerCase();
          if (!skillBreakdown[k]) skillBreakdown[k] = { correct: 0, total: 0 };
          skillBreakdown[k].total++;
          if (ans.isCorrect) skillBreakdown[k].correct++;
        }
      }
    }

    await this.prisma.interviewSession.update({
      where: { id: session.id },
      data: {
        status: 'COMPLETED',
        mcqScore,
        mcqTotal,
        skillBreakdown: skillBreakdown as any,
        completedAt: new Date(),
      },
    });

    return this.getSessionResult(tenantId, studentId, sessionId);
  }

  async abandonSession(tenantId: string, studentId: string, sessionId: string) {
    const session = await this.getOwnedSession(tenantId, studentId, sessionId);
    if (session.status === 'IN_PROGRESS') {
      await this.prisma.interviewSession.update({
        where: { id: session.id },
        data: { status: 'ABANDONED', completedAt: new Date() },
      });
    }
    return { status: 'ABANDONED' };
  }

  async getSessionResult(tenantId: string, studentId: string, sessionId: string) {
    const session = await this.getOwnedSession(tenantId, studentId, sessionId);
    if (session.status !== 'COMPLETED') {
      throw new ForbiddenException('Results are available once the session is completed.');
    }

    const questions = await this.prisma.interviewQuestion.findMany({
      where: { id: { in: session.questionIds } },
    });
    const qMap = new Map(questions.map((q) => [q.id, q]));
    const ansMap = new Map((session.answers || []).map((a) => [a.questionId, a]));

    const items = session.questionIds
      .map((qId) => {
        const q = qMap.get(qId);
        if (!q) return null;
        const a = ansMap.get(qId);
        return {
          questionId: q.id,
          type: q.type,
          difficulty: q.difficulty,
          skillTags: q.skillTags || [],
          questionText: q.questionText,
          options: q.options || null,
          correctOptionIndex: q.correctOptionIndex,
          modelAnswer: q.modelAnswer,
          explanation: q.explanation,
          selectedOptionIndex: a?.selectedOptionIndex ?? null,
          answerText: a?.answerText ?? null,
          isCorrect: a?.isCorrect ?? null,
          selfRating: a?.selfRating ?? null,
          timeTakenSeconds: a?.timeTakenSeconds ?? null,
        };
      })
      .filter(Boolean);

    const totalTimeSeconds = (session.answers || []).reduce(
      (s, a) => s + Number(a.timeTakenSeconds || 0),
      0,
    );

    const skillBreakdown = (session.skillBreakdown as Record<string, { correct: number; total: number }>) || {};
    const weakSkills = Object.entries(skillBreakdown)
      .filter(([, v]) => v.total > 0 && v.correct / v.total < 0.7)
      .map(([k]) => k);

    let recommendedCourses: any[] = [];
    if (weakSkills.length > 0) {
      const tenant = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { lmsEnabled: true, lmsFeatures: true },
      });
      const includeCreatorCourses = isLmsFeatureOn(tenant, 'creatorContent');
      const scopeOr: any[] = [{ tenantId }];
      if (includeCreatorCourses) {
        scopeOr.push({ licenses: { some: { tenantId, status: 'Active' } }, status: 'Published' });
      }
      const candidates = await this.prisma.lmsCourse.findMany({
        where: {
          isPublished: true,
          OR: scopeOr,
        },
        select: { id: true, title: true, category: true, description: true },
      });
      const lowerWeak = weakSkills.map((w) => w.toLowerCase());
      recommendedCourses = candidates
        .filter((c) => {
          const hay = `${c.title || ''} ${c.category || ''} ${c.description || ''}`.toLowerCase();
          return lowerWeak.some((w) => hay.includes(w));
        })
        .slice(0, 4)
        .map(({ id: cid, title, category }) => ({ id: cid, title, category }));
    }

    return {
      sessionId: session.id,
      domain: session.domain,
      practiceDepartmentName: session.practiceDepartmentName || null,
      targetRole: session.targetRole,
      type: session.type,
      difficulty: session.difficulty,
      status: session.status,
      mcqScore: session.mcqScore,
      mcqTotal: session.mcqTotal,
      scorePct: session.mcqTotal > 0 ? Math.round((session.mcqScore / session.mcqTotal) * 100) : null,
      totalTimeSeconds,
      skillBreakdown,
      weakSkills,
      gaps: (session.profileSnapshot as any)?.gaps || [],
      startedAt: session.startedAt,
      completedAt: session.completedAt,
      items,
      recommendedCourses,
    };
  }

  async getMySessions(tenantId: string, studentId: string) {
    const sessions = await this.prisma.interviewSession.findMany({
      where: { tenantId, studentId, status: 'COMPLETED' },
      orderBy: { completedAt: 'desc' },
      take: 30,
    });

    const pcts = sessions
      .filter((s) => s.mcqTotal > 0)
      .map((s) => Math.round((s.mcqScore / s.mcqTotal) * 100));
    const avgScorePct = pcts.length > 0 ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null;

    const aggSkills: Record<string, { correct: number; total: number }> = {};
    for (const s of sessions) {
      const sb = (s.skillBreakdown as Record<string, { correct: number; total: number }>) || {};
      for (const [k, v] of Object.entries(sb)) {
        if (!aggSkills[k]) aggSkills[k] = { correct: 0, total: 0 };
        aggSkills[k].correct += v.correct || 0;
        aggSkills[k].total += v.total || 0;
      }
    }

    const skillEntries = Object.entries(aggSkills)
      .filter(([, v]) => v.total > 0)
      .map(([skill, v]) => ({
        skill,
        pct: Math.round((v.correct / v.total) * 100),
        total: v.total,
      }));
    const strongestSkills = [...skillEntries].sort((a, b) => b.pct - a.pct).slice(0, 3);
    const weakestSkills = [...skillEntries].sort((a, b) => a.pct - b.pct).slice(0, 3);

    return {
      totalSessions: sessions.length,
      avgScorePct,
      strongestSkills,
      weakestSkills,
      sessions: sessions.map((s) => ({
        id: s.id,
        date: s.completedAt || s.startedAt,
        practiceDepartmentName: s.practiceDepartmentName || null,
        targetRole: s.targetRole,
        type: s.type,
        mcqScore: s.mcqScore,
        mcqTotal: s.mcqTotal,
        scorePct: s.mcqTotal > 0 ? Math.round((s.mcqScore / s.mcqTotal) * 100) : null,
      })),
    };
  }


  // ============================================================
  // Question sets by department (student cards) + college switch
  // ============================================================
  private settingsKey(tenantId: string) {
    return `${tenantId}:interview_settings`;
  }

  async getCollegeSettings(tenantId: string) {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: this.settingsKey(tenantId) } });
    const v: any = row?.value || {};
    return { allowOtherDepartments: v.allowOtherDepartments !== false, updatedAt: v.updatedAt || null, updatedBy: v.updatedBy || null };
  }

  async saveCollegeSettings(tenantId: string, dto: any, user: any) {
    const value = {
      allowOtherDepartments: dto?.allowOtherDepartments !== false,
      updatedAt: new Date().toISOString(),
      updatedBy: user?.name || user?.email || 'College Admin',
    };
    await this.prisma.platformSetting.upsert({
      where: { key: this.settingsKey(tenantId) },
      update: { value: value as any },
      create: { key: this.settingsKey(tenantId), value: value as any },
    });
    return value;
  }

  /** Subject area for a department (used for shared questions when a student explores another department). */
  private async domainForDepartment(dept: { code?: string | null; name?: string | null }) {
    const domains = await this.getDomains();
    return resolveDomainFromProgram(domains, dept.code || null, null, dept.name || null);
  }

  private async resolvePracticeDepartment(tenantId: string, profile: any, requested?: string) {
    const own = {
      departmentId: profile.departmentId as string | null,
      departmentName: profile.departmentName as string | null,
      domain: profile.domain as string,
      domainLabel: profile.domainLabel as string,
      roles: profile.roles as string[],
    };
    const wanted = String(requested || '').trim();
    if (!wanted || wanted === profile.departmentId) return own;
    const settings = await this.getCollegeSettings(tenantId);
    if (!settings.allowOtherDepartments) {
      throw new ForbiddenException("Your college lets you practise only your own department's questions.");
    }
    const dept = await this.prisma.department.findFirst({ where: { id: wanted, tenantId }, select: { id: true, code: true, name: true } });
    if (!dept) throw new BadRequestException('Choose a department of your college.');
    const d = await this.domainForDepartment(dept);
    return { departmentId: dept.id, departmentName: dept.name, domain: d.key, domainLabel: d.label, roles: d.roles || [] };
  }

  /** Cards for the student: own department first, then the others that have questions (if the college allows it). */
  async getPracticeDepartments(tenantId: string, studentId: string) {
    const profile: any = await this.getStudentInterviewProfile(tenantId, studentId);
    const settings = await this.getCollegeSettings(tenantId);
    const [depts, targeted, domains] = await Promise.all([
      this.prisma.department.findMany({
        where: { tenantId, status: { in: ['active', 'Active', 'ACTIVE'] } },
        select: { id: true, code: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.interviewQuestion.findMany({
        where: { tenantId, isActive: true, NOT: { targetDepartmentIds: { isEmpty: true } } },
        select: { targetDepartmentIds: true, type: true },
      }),
      this.getDomains(),
    ]);
    const tally = new Map<string, { technical: number; hr: number }>();
    for (const q of targeted) {
      for (const id of q.targetDepartmentIds || []) {
        const t = tally.get(id) || { technical: 0, hr: 0 };
        if (q.type === 'HR') t.hr++; else t.technical++;
        tally.set(id, t);
      }
    }
    // Questions every card includes: this college's all-department questions + shared questions for that card's subject area.
    const commonFor = async (domain: string) => {
      const rows = await this.prisma.interviewQuestion.findMany({
        where: {
          isActive: true,
          OR: [
            { tenantId: null, OR: [{ domain }, { domain: 'GENERAL' }] },
            { tenantId, creatorId: null, targetDepartmentIds: { isEmpty: true }, OR: [{ domain }, { domain: 'GENERAL' }] },
            { tenantId, creatorId: { not: null }, targetDepartmentIds: { isEmpty: true } },
          ],
        },
        select: { type: true, domain: true, tenantId: true, creatorId: true },
      });
      let technical = 0; let hr = 0;
      for (const q of rows) {
        if (q.type === 'HR') hr++;
        // Shared GENERAL technical questions are not used for a technical interview (same rule as the picker).
        else if (q.domain === domain || (q.tenantId && q.creatorId)) technical++;
      }
      return { technical, hr };
    };
    const cards: any[] = [];
    const commonCache = new Map<string, { technical: number; hr: number }>();
    for (const d of depts) {
      const isMine = d.id === profile.departmentId;
      if (!isMine && !settings.allowOtherDepartments) continue;
      const dom = isMine ? { key: profile.domain, label: profile.domainLabel, roles: profile.roles } : resolveDomainFromProgram(domains, d.code, null, d.name);
      if (!commonCache.has(dom.key)) commonCache.set(dom.key, await commonFor(dom.key));
      const own = tally.get(d.id) || { technical: 0, hr: 0 };
      const common = commonCache.get(dom.key)!;
      cards.push({
        id: d.id,
        code: d.code,
        name: d.name,
        isMine,
        subjectArea: dom.label,
        roles: dom.roles || [],
        departmentQuestions: own,
        commonQuestions: common,
        totalQuestions: own.technical + own.hr + common.technical + common.hr,
      });
    }
    cards.sort((a, b) => (a.isMine === b.isMine ? a.name.localeCompare(b.name) : a.isMine ? -1 : 1));
    return {
      allowOtherDepartments: settings.allowOtherDepartments,
      myDepartmentId: profile.departmentId,
      myDepartmentName: profile.departmentName,
      cards,
    };
  }

  // --- ADMIN / SUPER ADMIN QUESTION BANK ---
  async listQuestions(
    actorTenantId: string | null,
    isSuperAdmin: boolean,
    query: {
      domain?: string;
      role?: string;
      skill?: string;
      type?: string;
      difficulty?: string;
      active?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const where: any = {};
    if (!isSuperAdmin) {
      where.OR = [{ tenantId: null }, { tenantId: actorTenantId }];
    }
    if (query.domain && query.domain !== 'ALL') where.domain = query.domain.toUpperCase();
    if (query.type && query.type !== 'ALL') where.type = query.type.toUpperCase();
    if (query.difficulty && query.difficulty !== 'ALL') where.difficulty = query.difficulty.toUpperCase();
    if (query.active === 'true') where.isActive = true;
    else if (query.active === 'false') where.isActive = false;
    if (query.role) where.targetRoles = { has: query.role };
    if (query.skill) where.skillTags = { has: query.skill.toLowerCase() };

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));

    const [items, total] = await Promise.all([
      this.prisma.interviewQuestion.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.interviewQuestion.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  async createQuestion(actorTenantId: string | null, isSuperAdmin: boolean, dto: any, createdBy?: string) {
    const domain = String(dto.domain || '').trim().toUpperCase();
    const type = String(dto.type || 'MCQ').trim().toUpperCase();
    const difficulty = String(dto.difficulty || 'MEDIUM').trim().toUpperCase();
    const questionText = String(dto.questionText || '').trim();
    if (!domain || !questionText) {
      throw new BadRequestException('Domain and question text are required.');
    }
    if (!['MCQ', 'SHORT_ANSWER', 'HR'].includes(type)) {
      throw new BadRequestException('Invalid question type.');
    }
    if (type === 'MCQ' && (!Array.isArray(dto.options) || dto.options.length < 2)) {
      throw new BadRequestException('MCQ requires at least 2 options.');
    }

    return this.prisma.interviewQuestion.create({
      data: {
        id: crypto.randomUUID(),
        tenantId: isSuperAdmin ? null : actorTenantId,
        domain,
        targetRoles: Array.isArray(dto.targetRoles) ? dto.targetRoles.map((r: any) => String(r).trim()).filter(Boolean) : [],
        skillTags: Array.isArray(dto.skillTags) ? dto.skillTags.map((s: any) => String(s).trim().toLowerCase()).filter(Boolean) : [],
        type,
        difficulty,
        questionText,
        options: type === 'MCQ' ? dto.options : null,
        correctOptionIndex: type === 'MCQ' ? Number(dto.correctOptionIndex ?? 0) : null,
        modelAnswer: dto.modelAnswer || null,
        explanation: dto.explanation || null,
        isActive: dto.isActive !== false,
        createdBy: createdBy || null,
      },
    });
  }

  async updateQuestion(actorTenantId: string | null, isSuperAdmin: boolean, id: string, dto: any) {
    const existing = await this.prisma.interviewQuestion.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Question not found.');
    if (!isSuperAdmin && existing.tenantId !== actorTenantId) {
      throw new ForbiddenException('You can only edit your own institution questions.');
    }
    const data: any = {};
    if (dto.domain !== undefined) data.domain = String(dto.domain).trim().toUpperCase();
    if (dto.type !== undefined) data.type = String(dto.type).trim().toUpperCase();
    if (dto.difficulty !== undefined) data.difficulty = String(dto.difficulty).trim().toUpperCase();
    if (dto.questionText !== undefined) data.questionText = String(dto.questionText).trim();
    if (dto.targetRoles !== undefined) data.targetRoles = dto.targetRoles;
    if (dto.skillTags !== undefined) {
      data.skillTags = Array.isArray(dto.skillTags)
        ? dto.skillTags.map((s: any) => String(s).trim().toLowerCase()).filter(Boolean)
        : [];
    }
    if (dto.options !== undefined) data.options = dto.options;
    if (dto.correctOptionIndex !== undefined) data.correctOptionIndex = Number(dto.correctOptionIndex);
    if (dto.modelAnswer !== undefined) data.modelAnswer = dto.modelAnswer;
    if (dto.explanation !== undefined) data.explanation = dto.explanation;
    if (dto.isActive !== undefined) data.isActive = Boolean(dto.isActive);

    return this.prisma.interviewQuestion.update({ where: { id }, data });
  }

  async toggleQuestionActive(actorTenantId: string | null, isSuperAdmin: boolean, id: string, isActive: boolean) {
    return this.updateQuestion(actorTenantId, isSuperAdmin, id, { isActive });
  }

  async importQuestionsCsv(
    actorTenantId: string | null,
    isSuperAdmin: boolean,
    csvText: string,
    partial = false,
    createdBy?: string,
  ) {
    const { rows, errors } = parseInterviewCsv(csvText);
    if (errors.length > 0 && !partial) {
      return { imported: 0, errors };
    }
    if (rows.length === 0) {
      return { imported: 0, errors };
    }
    await this.prisma.interviewQuestion.createMany({
      data: rows.map((r) => ({
        id: crypto.randomUUID(),
        tenantId: isSuperAdmin ? null : actorTenantId,
        domain: r.domain,
        targetRoles: r.targetRoles,
        skillTags: r.skillTags,
        type: r.type,
        difficulty: r.difficulty,
        questionText: r.questionText,
        options: r.options as any,
        correctOptionIndex: r.correctOptionIndex,
        modelAnswer: r.modelAnswer,
        explanation: r.explanation,
        isActive: true,
        createdBy: createdBy || null,
      })),
    });
    return { imported: rows.length, errors };
  }

  getCsvTemplate() {
    return `${INTERVIEW_CSV_HEADER}\nPHARMACY,Quality Control Analyst|Quality Assurance,hplc|gmp,MCQ,MEDIUM,"Which detector is most commonly used in routine HPLC analysis?",UV-Vis Detector,Flame Ionization Detector,Thermal Conductivity Detector,Mass Filter Only,A,,"UV-Vis is the standard routine detector in pharmaceutical HPLC."`;
  }

  async getBatchReport(tenantId: string, cohortId?: string) {
    const whereStu: any = { tenantId, status: 'Active' };
    if (cohortId) whereStu.cohortId = cohortId;

    const students = await this.prisma.studentProfile.findMany({
      where: whereStu,
      select: {
        id: true,
        rollNumber: true,
        firstName: true,
        lastName: true,
        interviewSessions: {
          where: { status: 'COMPLETED' },
          select: { mcqScore: true, mcqTotal: true, skillBreakdown: true },
        },
      },
      orderBy: { rollNumber: 'asc' },
    });

    return students.map((st) => {
      const sess = st.interviewSessions || [];
      const pcts = sess.filter((s) => s.mcqTotal > 0).map((s) => Math.round((s.mcqScore / s.mcqTotal) * 100));
      const avgPct = pcts.length > 0 ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null;
      const skillAgg: Record<string, { correct: number; total: number }> = {};
      for (const s of sess) {
        const sb = (s.skillBreakdown as Record<string, { correct: number; total: number }>) || {};
        for (const [k, v] of Object.entries(sb)) {
          if (!skillAgg[k]) skillAgg[k] = { correct: 0, total: 0 };
          skillAgg[k].correct += v.correct || 0;
          skillAgg[k].total += v.total || 0;
        }
      }
      const weakSkills = Object.entries(skillAgg)
        .filter(([, v]) => v.total > 0 && v.correct / v.total < 0.7)
        .map(([k]) => k);
      return {
        studentId: st.id,
        rollNumber: st.rollNumber,
        studentName: `${st.firstName} ${st.lastName || ''}`.trim(),
        sessionsCount: sess.length,
        avgScorePct: avgPct,
        weakSkills,
      };
    });
  }

  // ============================================================
  // Content creators: write interview questions and send them to departments
  // ============================================================
  /** College creator → their college's departments. Platform creator → shared bank (by subject area) or one college's departments. */
  private async resolveCreator(user: any) {
    const role = String(user?.role || '').toUpperCase();
    if (role !== 'CREATOR' || user?.tenantId) throw new ForbiddenException('Only content creators can manage interview questions here.');
    const id = user?.creatorId || user?.userId || user?.id || user?.sub;
    const c = await this.prisma.contentCreator.findUnique({
      where: { id },
      select: { id: true, name: true, email: true, status: true, tenantId: true, tenant: { select: { id: true, name: true, code: true, lmsEnabled: true, lmsFeatures: true } } },
    });
    if (!c || String(c.status).toLowerCase() !== 'active') throw new ForbiddenException('Your creator account is not active.');
    return c;
  }

  private async departmentsOf(tenantId: string) {
    return this.prisma.department.findMany({
      where: { tenantId, status: { in: ['active', 'Active', 'ACTIVE'] } },
      select: { id: true, code: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  async creatorContext(user: any) {
    const c = await this.resolveCreator(user);
    const domains = await this.getDomains();
    if (c.tenantId && c.tenant) {
      return {
        scope: 'COLLEGE',
        creatorName: c.name,
        college: { id: c.tenant.id, name: c.tenant.name, code: c.tenant.code, interviewPrepOn: isLmsFeatureOn(c.tenant, 'interviewPrep') },
        departments: await this.departmentsOf(c.tenantId),
        domains,
      };
    }
    const colleges = await this.prisma.tenant.findMany({
      where: { lmsEnabled: true },
      select: { id: true, name: true, code: true, lmsEnabled: true, lmsFeatures: true },
      orderBy: { name: 'asc' },
    });
    return {
      scope: 'PLATFORM',
      creatorName: c.name,
      colleges: colleges.map((t) => ({ id: t.id, name: t.name, code: t.code, interviewPrepOn: isLmsFeatureOn(t, 'interviewPrep') })),
      domains,
    };
  }

  async creatorCollegeDepartments(user: any, tenantId: string) {
    const c = await this.resolveCreator(user);
    if (c.tenantId && c.tenantId !== tenantId) throw new ForbiddenException('You can only send questions to your own college.');
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, lmsEnabled: true } });
    if (!t?.lmsEnabled) throw new BadRequestException('This college does not have the LMS.');
    return this.departmentsOf(tenantId);
  }

  /** Works out where a question goes: { tenantId, domain, targetDepartmentIds }. */
  private async creatorAudience(c: { tenantId: string | null }, dto: any) {
    const wantsShared = !c.tenantId && String(dto?.audience || '').toUpperCase() === 'ALL_COLLEGES';
    if (wantsShared) {
      const domain = String(dto?.domain || '').trim().toUpperCase();
      const domains = await this.getDomains();
      if (!domains.some((d) => d.key === domain)) throw new BadRequestException('Choose the subject area for questions shared with all colleges.');
      return { tenantId: null as string | null, domain, targetDepartmentIds: [] as string[] };
    }
    const tenantId = c.tenantId || String(dto?.tenantId || '').trim();
    if (!tenantId) throw new BadRequestException('Choose the college that receives these questions.');
    if (!c.tenantId) {
      const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { lmsEnabled: true } });
      if (!t?.lmsEnabled) throw new BadRequestException('This college does not have the LMS.');
    }
    const ids: string[] = Array.from(new Set((Array.isArray(dto?.departmentIds) ? dto.departmentIds : []).map((x: any) => String(x))));
    if (ids.length) {
      const found = await this.prisma.department.count({ where: { tenantId, id: { in: ids } } });
      if (found !== ids.length) throw new BadRequestException('One or more departments do not belong to this college.');
    }
    return { tenantId, domain: 'GENERAL', targetDepartmentIds: ids };
  }

  private questionBody(dto: any) {
    const type = String(dto?.type || 'MCQ').trim().toUpperCase();
    const difficulty = String(dto?.difficulty || 'MEDIUM').trim().toUpperCase();
    const questionText = String(dto?.questionText || '').trim();
    if (!questionText) throw new BadRequestException('Enter the question.');
    if (!['MCQ', 'SHORT_ANSWER', 'HR'].includes(type)) throw new BadRequestException('Question type must be MCQ, Short answer or HR.');
    if (!['EASY', 'MEDIUM', 'HARD'].includes(difficulty)) throw new BadRequestException('Difficulty must be Easy, Medium or Hard.');
    let options: string[] | null = null;
    let correctOptionIndex: number | null = null;
    if (type === 'MCQ') {
      options = (Array.isArray(dto?.options) ? dto.options : []).map((o: any) => String(o ?? '').trim()).filter(Boolean);
      if (options.length < 2) throw new BadRequestException('An MCQ needs at least 2 options.');
      correctOptionIndex = Number(dto?.correctOptionIndex ?? 0);
      if (!Number.isInteger(correctOptionIndex) || correctOptionIndex < 0 || correctOptionIndex >= options.length) {
        throw new BadRequestException('Choose which option is correct.');
      }
    }
    const list = (v: any, lower = false) =>
      (Array.isArray(v) ? v : String(v || '').split(/[|,]/)).map((x: any) => String(x).trim()).map((x: string) => (lower ? x.toLowerCase() : x)).filter(Boolean);
    return {
      type,
      difficulty,
      questionText,
      options: options as any,
      correctOptionIndex,
      targetRoles: list(dto?.targetRoles),
      skillTags: list(dto?.skillTags, true),
      modelAnswer: String(dto?.modelAnswer || '').trim() || null,
      explanation: String(dto?.explanation || '').trim() || null,
    };
  }

  /** Questions a creator may see and change. */
  private creatorScopeWhere(c: { id: string; tenantId: string | null }) {
    return c.tenantId ? { tenantId: c.tenantId } : { OR: [{ tenantId: null }, { creatorId: c.id }] };
  }

  private async decorateForCreator(items: any[]) {
    const deptIds = Array.from(new Set(items.flatMap((q) => q.targetDepartmentIds || [])));
    const tenantIds = Array.from(new Set(items.map((q) => q.tenantId).filter(Boolean)));
    const depts: { id: string; name: string }[] = deptIds.length
      ? await this.prisma.department.findMany({ where: { id: { in: deptIds as string[] } }, select: { id: true, name: true } })
      : [];
    const tenants: { id: string; name: string; code: string }[] = tenantIds.length
      ? await this.prisma.tenant.findMany({ where: { id: { in: tenantIds as string[] } }, select: { id: true, name: true, code: true } })
      : [];
    const dn = new Map<string, string>(depts.map((d) => [d.id, d.name]));
    const tn = new Map<string, { id: string; name: string; code: string }>(tenants.map((t) => [t.id, t]));
    return items.map((q) => ({
      ...q,
      collegeName: q.tenantId ? tn.get(q.tenantId)?.name || '' : null,
      audienceLabel: !q.tenantId
        ? `All colleges · ${q.domain}`
        : (q.targetDepartmentIds || []).length
          ? (q.targetDepartmentIds as string[]).map((id) => dn.get(id) || 'Removed department').join(', ')
          : 'All departments',
    }));
  }

  async creatorListQuestions(user: any, query: any) {
    const c = await this.resolveCreator(user);
    const and: any[] = [this.creatorScopeWhere(c)];
    if (query?.tenantId && !c.tenantId) and.push({ tenantId: String(query.tenantId) });
    if (query?.shared === 'true' && !c.tenantId) and.push({ tenantId: null });
    if (query?.departmentId) and.push({ OR: [{ targetDepartmentIds: { has: String(query.departmentId) } }, { targetDepartmentIds: { isEmpty: true }, tenantId: { not: null } }] });
    if (query?.domain && query.domain !== 'ALL') and.push({ domain: String(query.domain).toUpperCase() });
    if (query?.type && query.type !== 'ALL') and.push({ type: String(query.type).toUpperCase() });
    if (query?.difficulty && query.difficulty !== 'ALL') and.push({ difficulty: String(query.difficulty).toUpperCase() });
    if (query?.active === 'true') and.push({ isActive: true });
    if (query?.active === 'false') and.push({ isActive: false });
    if (query?.search) and.push({ questionText: { contains: String(query.search), mode: 'insensitive' } });
    const where = { AND: and };
    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query?.limit) || 25));
    const [items, total] = await Promise.all([
      this.prisma.interviewQuestion.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
      this.prisma.interviewQuestion.count({ where }),
    ]);
    return { items: await this.decorateForCreator(items), total, page, limit };
  }

  async creatorCreateQuestion(user: any, dto: any) {
    const c = await this.resolveCreator(user);
    const audience = await this.creatorAudience(c, dto);
    const body = this.questionBody(dto);
    const q = await this.prisma.interviewQuestion.create({
      data: { id: crypto.randomUUID(), ...audience, ...body, isActive: true, creatorId: c.id, createdBy: c.name || c.email },
    });
    return (await this.decorateForCreator([q]))[0];
  }

  private async creatorOwned(c: { id: string; tenantId: string | null }, id: string) {
    const q = await this.prisma.interviewQuestion.findFirst({ where: { AND: [{ id }, this.creatorScopeWhere(c)] } });
    if (!q) throw new NotFoundException('Question not found.');
    return q;
  }

  async creatorUpdateQuestion(user: any, id: string, dto: any) {
    const c = await this.resolveCreator(user);
    const existing = await this.creatorOwned(c, id);
    const body = this.questionBody({ ...existing, ...dto });
    const data: any = { ...body };
    if (existing.tenantId) {
      if (dto?.departmentIds !== undefined) {
        data.targetDepartmentIds = (await this.creatorAudience({ tenantId: existing.tenantId }, { departmentIds: dto.departmentIds })).targetDepartmentIds;
      }
    } else if (dto?.domain !== undefined) {
      data.domain = (await this.creatorAudience({ tenantId: null }, { audience: 'ALL_COLLEGES', domain: dto.domain })).domain;
    }
    const q = await this.prisma.interviewQuestion.update({ where: { id }, data });
    return (await this.decorateForCreator([q]))[0];
  }

  async creatorSetActive(user: any, id: string, isActive: boolean) {
    const c = await this.resolveCreator(user);
    await this.creatorOwned(c, id);
    const q = await this.prisma.interviewQuestion.update({ where: { id }, data: { isActive: Boolean(isActive) } });
    return (await this.decorateForCreator([q]))[0];
  }

  /** CSV upload: every row goes to the same place (departments, or all colleges by subject area). */
  async creatorImportCsv(user: any, dto: any) {
    const c = await this.resolveCreator(user);
    // Shared questions (platform creator, all colleges) without a subject area on the form take it from each row.
    const perRow = !c.tenantId && String(dto?.audience || '').toUpperCase() === 'ALL_COLLEGES' && !String(dto?.domain || '').trim();
    const audience = perRow ? null : await this.creatorAudience(c, dto);
    const sharedPerRow = audience === null;
    const { rows, errors } = parseInterviewCsv(String(dto?.csvText || ''), sharedPerRow ? undefined : audience!.domain);
    if (sharedPerRow) {
      const keys = new Set((await this.getDomains()).map((d) => d.key));
      for (let i = rows.length - 1; i >= 0; i--) {
        if (!keys.has(rows[i].domain)) { errors.push({ row: i + 2, message: `Unknown subject area "${rows[i].domain}"` }); rows.splice(i, 1); }
      }
    }
    if (errors.length && dto?.partial !== true) return { imported: 0, errors };
    if (!rows.length) return { imported: 0, errors };
    await this.prisma.interviewQuestion.createMany({
      data: rows.map((r) => ({
        id: crypto.randomUUID(),
        tenantId: sharedPerRow ? null : audience!.tenantId,
        domain: sharedPerRow ? r.domain : audience!.domain,
        targetDepartmentIds: sharedPerRow ? [] : audience!.targetDepartmentIds,
        targetRoles: r.targetRoles,
        skillTags: r.skillTags,
        type: r.type,
        difficulty: r.difficulty,
        questionText: r.questionText,
        options: r.options as any,
        correctOptionIndex: r.correctOptionIndex,
        modelAnswer: r.modelAnswer,
        explanation: r.explanation,
        isActive: true,
        creatorId: c.id,
        createdBy: c.name || c.email,
      })),
    });
    return { imported: rows.length, errors };
  }

  /** Subject areas (used for shared questions and to match students to them): platform creators keep this list. */
  async creatorSaveDomains(user: any, domains: any) {
    const c = await this.resolveCreator(user);
    if (c.tenantId) throw new ForbiddenException('Only platform content creators can change subject areas.');
    return this.saveDomains(domains);
  }
}
