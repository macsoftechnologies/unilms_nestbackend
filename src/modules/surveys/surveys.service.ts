import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';

const ALLOWED_AUDIENCES = new Set(['STUDENT', 'FACULTY', 'PARENT', 'ALUMNI', 'EMPLOYER']);
const ALLOWED_Q_TYPES = new Set(['RATING_5', 'CHOICE', 'TEXT']);

@Injectable()
export class SurveysService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  private hashValue(raw: string): string {
    return crypto.createHash('sha256').update(raw).digest('hex');
  }

  private hmacRespondent(raw: string): string {
    const secret = process.env.SURVEY_SECRET || process.env.JWT_SECRET || 'unilms-survey-hmac-secret';
    return crypto.createHmac('sha256', secret).update(raw).digest('hex');
  }

  private isAdminOrHod(user: any): { isAdmin: boolean; isHod: boolean } {
    const baseRole = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const effectiveRole = String(user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin =
      baseRole === 'SUPER_ADMIN' ||
      baseRole === 'CAMPUS_ADMIN' ||
      Boolean(user?.isOrgAdmin) ||
      Boolean(user?.actingAsAdmin) ||
      (effectiveRole === 'CAMPUS_ADMIN' && baseRole === 'STAFF');
    const isHod = Boolean(user?.isHod) || String(user?.persona || '').toLowerCase() === 'hod';
    return { isAdmin, isHod };
  }

  private async resolveHodFlag(tenantId: string, user: any): Promise<boolean> {
    const { isAdmin, isHod } = this.isAdminOrHod(user);
    if (isAdmin || isHod) return true;
    const userId = user?.id || user?.userId || user?.sub;
    if (!userId) return false;
    const staff = await this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { id: true },
    });
    if (!staff) return false;
    const dept = await this.prisma.department.findFirst({
      where: { tenantId, headStaffId: staff.id },
      select: { id: true },
    });
    return Boolean(dept);
  }

  async findAll(tenantId: string, query: any) {
    const where: any = { tenantId };
    if (query?.audience) where.audience = String(query.audience).toUpperCase();
    if (query?.status) where.status = String(query.status).toUpperCase();
    if (query?.academicYear) where.academicYear = String(query.academicYear);
    if (query?.search && String(query.search).trim()) {
      where.title = { contains: String(query.search).trim(), mode: 'insensitive' };
    }

    const paged = isPagedRequest(query);
    const { page, pageSize, skip, take } = parsePaging(query, ['createdAt', 'title'], 'createdAt:desc');

    const [rows, total] = await Promise.all([
      this.prisma.survey.findMany({
        where,
        include: {
          _count: { select: { questions: true, responses: true, tokens: true } },
        },
        orderBy: { createdAt: 'desc' },
        ...(paged ? { skip, take } : {}),
      }),
      this.prisma.survey.count({ where }),
    ]);

    const items = rows.map((s) => ({
      ...s,
      questionCount: s._count.questions,
      responseCount: s._count.responses,
      tokenCount: s._count.tokens,
    }));

    return paged ? pagedResult(items, total, page, pageSize) : items;
  }

  async findOne(tenantId: string, id: string) {
    const survey = await this.prisma.survey.findFirst({
      where: { id, tenantId },
      include: {
        questions: { orderBy: { order: 'asc' } },
        tokens: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            recipientName: true,
            recipientEmail: true,
            expiresAt: true,
            usedAt: true,
            createdAt: true,
          },
        },
        _count: { select: { responses: true } },
      },
    });
    if (!survey) throw new NotFoundException('Survey not found.');
    return {
      ...survey,
      responseCount: survey._count.responses,
    };
  }

  private validateQuestions(questions: any[]) {
    if (!Array.isArray(questions)) return [];
    return questions.map((q, idx) => {
      const text = String(q?.text || '').trim();
      if (!text) throw new BadRequestException(`Question #${idx + 1} text is required.`);
      const type = String(q?.type || 'RATING_5').toUpperCase();
      if (!ALLOWED_Q_TYPES.has(type)) {
        throw new BadRequestException(`Question #${idx + 1} has invalid type.`);
      }
      const options =
        type === 'CHOICE' && Array.isArray(q?.options)
          ? q.options.map((o: any) => String(o).trim()).filter(Boolean)
          : null;
      if (type === 'CHOICE' && (!options || options.length < 2)) {
        throw new BadRequestException(`Choice question "${text}" needs at least 2 options.`);
      }
      return {
        order: Number(q?.order) || idx + 1,
        text,
        type,
        coCode: q?.coCode ? String(q.coCode).trim() : null,
        outcomeCodesJson: Array.isArray(q?.outcomeCodesJson)
          ? q.outcomeCodesJson.map((c: any) => String(c).trim().toUpperCase()).filter(Boolean)
          : undefined,
        options,
        subjectWise: Boolean(q?.subjectWise),
      };
    });
  }

  async create(tenantId: string, body: any) {
    const title = String(body?.title || '').trim();
    if (!title) throw new BadRequestException('Survey title is required.');
    const audience = String(body?.audience || 'STUDENT').toUpperCase();
    if (!ALLOWED_AUDIENCES.has(audience)) {
      throw new BadRequestException('Invalid survey audience.');
    }
    const academicYear = String(body?.academicYear || '').trim();
    if (!academicYear) throw new BadRequestException('Academic year is required.');

    const questions = this.validateQuestions(body?.questions || []);

    const created = await this.prisma.survey.create({
      data: {
        tenantId,
        title,
        description: body?.description ? String(body.description).trim() : null,
        audience,
        kind: body?.kind ? String(body.kind).toUpperCase() : 'GENERAL',
        subjectId: body?.subjectId || null,
        programId: body?.programId || null,
        cohortId: body?.cohortId || null,
        targetJson: body?.targetJson || null,
        academicYear,
        opensAt: body?.opensAt ? new Date(body.opensAt) : null,
        closesAt: body?.closesAt ? new Date(body.closesAt) : null,
        anonymous: body?.anonymous !== undefined ? Boolean(body.anonymous) : true,
        status: 'DRAFT',
        questions: questions.length > 0 ? { create: questions } : undefined,
      },
      include: { questions: { orderBy: { order: 'asc' } } },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Surveys',
      subModule: 'Survey',
      action: 'CREATE',
      recordId: created.id,
      newValue: { title: created.title, audience: created.audience, kind: created.kind, academicYear: created.academicYear },
    });
    return created;
  }

  async update(tenantId: string, id: string, body: any) {
    const existing = await this.prisma.survey.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Survey not found.');

    const data: any = {};
    if (body?.title !== undefined) {
      const title = String(body.title).trim();
      if (!title) throw new BadRequestException('Survey title cannot be empty.');
      data.title = title;
    }
    if (body?.description !== undefined) {
      data.description = body.description ? String(body.description).trim() : null;
    }
    if (body?.audience !== undefined) {
      const audience = String(body.audience).toUpperCase();
      if (!ALLOWED_AUDIENCES.has(audience)) throw new BadRequestException('Invalid audience.');
      data.audience = audience;
    }
    if (body?.academicYear !== undefined) {
      data.academicYear = String(body.academicYear).trim();
    }
    if (body?.kind !== undefined) data.kind = String(body.kind).toUpperCase();
    if (body?.subjectId !== undefined) data.subjectId = body.subjectId || null;
    if (body?.programId !== undefined) data.programId = body.programId || null;
    if (body?.cohortId !== undefined) data.cohortId = body.cohortId || null;
    if (body?.targetJson !== undefined) data.targetJson = body.targetJson;
    if (body?.opensAt !== undefined) data.opensAt = body.opensAt ? new Date(body.opensAt) : null;
    if (body?.closesAt !== undefined) data.closesAt = body.closesAt ? new Date(body.closesAt) : null;
    if (body?.anonymous !== undefined) data.anonymous = Boolean(body.anonymous);

    if (Array.isArray(body?.questions)) {
      if (existing.status !== 'DRAFT') {
        throw new BadRequestException('Questions can only be modified while the survey is in DRAFT status.');
      }
      const questions = this.validateQuestions(body.questions);
      return this.prisma.$transaction(async (tx) => {
        await tx.surveyQuestion.deleteMany({ where: { surveyId: id } });
        return tx.survey.update({
          where: { id },
          data: {
            ...data,
            questions: { create: questions },
          },
          include: { questions: { orderBy: { order: 'asc' } } },
        });
      });
    }

    return this.prisma.survey.update({
      where: { id },
      data,
      include: { questions: { orderBy: { order: 'asc' } } },
    });
  }

  async remove(tenantId: string, id: string) {
    const existing = await this.prisma.survey.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Survey not found.');
    await this.prisma.survey.delete({ where: { id } });
    return { deleted: true };
  }

  async openSurvey(tenantId: string, id: string) {
    const survey = await this.prisma.survey.findFirst({
      where: { id, tenantId },
      include: { _count: { select: { questions: true } } },
    });
    if (!survey) throw new NotFoundException('Survey not found.');
    if (survey._count.questions === 0) {
      throw new BadRequestException('Add at least one question before opening the survey.');
    }
    return this.prisma.survey.update({
      where: { id },
      data: {
        status: 'OPEN',
        opensAt: survey.opensAt || new Date(),
      },
    });
  }

  async closeSurvey(tenantId: string, id: string) {
    const survey = await this.prisma.survey.findFirst({ where: { id, tenantId } });
    if (!survey) throw new NotFoundException('Survey not found.');
    return this.prisma.survey.update({
      where: { id },
      data: {
        status: 'CLOSED',
        closesAt: new Date(),
      },
    });
  }

  async createExternalToken(tenantId: string, surveyId: string, body: any) {
    const survey = await this.prisma.survey.findFirst({ where: { id: surveyId, tenantId } });
    if (!survey) throw new NotFoundException('Survey not found.');
    if (!['ALUMNI', 'EMPLOYER'].includes(survey.audience)) {
      throw new BadRequestException('External invite links are only supported for ALUMNI or EMPLOYER surveys.');
    }

    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = this.hashValue(rawToken);
    const days = Math.min(90, Math.max(1, Number(body?.validDays) || 30));
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const record = await this.prisma.surveyExternalToken.create({
      data: {
        tenantId,
        surveyId,
        tokenHash,
        recipientName: body?.recipientName ? String(body.recipientName).trim() : null,
        recipientEmail: body?.recipientEmail ? String(body.recipientEmail).trim() : null,
        expiresAt,
      },
    });

    return {
      id: record.id,
      token: rawToken,
      expiresAt: record.expiresAt,
      recipientName: record.recipientName,
      recipientEmail: record.recipientEmail,
    };
  }

  async getMySurveys(tenantId: string, user: any) {
    const userId = user?.id || user?.userId || user?.sub;
    const role = String(user?.role || '').toUpperCase().replace(/-/g, '_');

    let audience = 'FACULTY';
    let studentProfile: any = null;
    if (role === 'STUDENT') {
      studentProfile = await this.prisma.studentProfile.findFirst({
        where: { tenantId, userId },
        select: { id: true, cohortId: true, sectionId: true, programId: true, status: true },
      });
      audience = studentProfile?.status === 'Graduated' ? 'ALUMNI' : 'STUDENT';
    } else if (role === 'PARENT') {
      audience = 'PARENT';
    }

    const now = new Date();
    const openSurveys = await this.prisma.survey.findMany({
      where: {
        tenantId,
        status: 'OPEN',
        audience,
        OR: [{ closesAt: null }, { closesAt: { gte: now } }],
      },
      include: {
        questions: { orderBy: { order: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const filtered = openSurveys.filter((s) => {
      if (audience !== 'STUDENT' || !studentProfile || !s.targetJson) return true;
      const target = s.targetJson as any;
      if (Array.isArray(target.cohortIds) && target.cohortIds.length > 0) {
        if (!target.cohortIds.includes(studentProfile.cohortId)) return false;
      }
      if (Array.isArray(target.sectionIds) && target.sectionIds.length > 0) {
        if (!target.sectionIds.includes(studentProfile.sectionId)) return false;
      }
      return true;
    });

    const surveyIds = filtered.map((s) => s.id);
    const anonKeys = surveyIds.map((sid) => this.hmacRespondent(`${tenantId}:${sid}:${userId}`));
    const directKey = `user:${userId}`;

    const existingResponses = surveyIds.length
      ? await this.prisma.surveyResponse.findMany({
          where: {
            surveyId: { in: surveyIds },
            respondentKey: { in: [...anonKeys, directKey] },
          },
          select: { surveyId: true, subjectKey: true },
        })
      : [];

    const submittedBySurvey = new Map<string, Set<string>>();
    for (const r of existingResponses) {
      const set = submittedBySurvey.get(r.surveyId) || new Set<string>();
      set.add(r.subjectKey || '');
      submittedBySurvey.set(r.surveyId, set);
    }

    // Load student's subjects if any survey has subjectWise questions
    let studentSubjects: any[] = [];
    const hasSubjectWise = filtered.some((s) => s.questions.some((q) => q.subjectWise));
    if (hasSubjectWise && studentProfile?.sectionId) {
      const allocs = await this.prisma.facultySubjectAllocation.findMany({
        where: { tenantId, sectionId: studentProfile.sectionId },
        include: {
          subject: { select: { id: true, code: true, name: true } },
          staff: { select: { id: true, firstName: true, lastName: true } },
        },
      });
      studentSubjects = allocs.map((a) => ({
        subjectId: a.subject.id,
        code: a.subject.code,
        name: a.subject.name,
        staffId: a.staff.id,
        staffName: `${a.staff.firstName} ${a.staff.lastName || ''}`.trim(),
      }));
    }

    return filtered.map((s) => {
      const submittedKeys = submittedBySurvey.get(s.id) || new Set<string>();
      const isSubjectWise = s.questions.some((q) => q.subjectWise);
      return {
        id: s.id,
        title: s.title,
        description: s.description,
        audience: s.audience,
        academicYear: s.academicYear,
        anonymous: s.anonymous,
        closesAt: s.closesAt,
        questions: s.questions,
        isSubjectWise,
        subjects: isSubjectWise ? studentSubjects : [],
        submittedSubjectKeys: Array.from(submittedKeys),
        alreadySubmitted: isSubjectWise
          ? studentSubjects.length > 0 && studentSubjects.every((sub) => submittedKeys.has(sub.subjectId))
          : submittedKeys.has(''),
      };
    });
  }

  async submitResponse(tenantId: string, surveyId: string, body: any, user: any) {
    const survey = await this.prisma.survey.findFirst({
      where: { id: surveyId, tenantId },
      include: { questions: true },
    });
    if (!survey) throw new NotFoundException('Survey not found.');
    if (survey.status !== 'OPEN') {
      throw new BadRequestException('This survey is not open for responses.');
    }
    if (survey.closesAt && new Date(survey.closesAt) < new Date()) {
      throw new BadRequestException('This survey has closed and no longer accepts responses.');
    }

    const userId = user?.id || user?.userId || user?.sub;
    const role = String(user?.role || '').toUpperCase().replace(/-/g, '_');

    let callerAudience = 'FACULTY';
    let studentProfile: any = null;
    if (role === 'STUDENT') {
      studentProfile = await this.prisma.studentProfile.findFirst({
        where: { tenantId, userId },
        select: { id: true, cohortId: true, sectionId: true, status: true },
      });
      callerAudience = studentProfile?.status === 'Graduated' ? 'ALUMNI' : 'STUDENT';
    } else if (role === 'PARENT') {
      callerAudience = 'PARENT';
    }

    if (survey.audience !== callerAudience) {
      throw new ForbiddenException(`This survey is only for ${survey.audience.toLowerCase()} respondents.`);
    }

    if (callerAudience === 'STUDENT' && studentProfile && survey.targetJson) {
      const target = survey.targetJson as any;
      if (Array.isArray(target.cohortIds) && target.cohortIds.length > 0 && !target.cohortIds.includes(studentProfile.cohortId)) {
        throw new ForbiddenException('This survey is not targeted to your batch.');
      }
      if (Array.isArray(target.sectionIds) && target.sectionIds.length > 0 && !target.sectionIds.includes(studentProfile.sectionId)) {
        throw new ForbiddenException('This survey is not targeted to your section.');
      }
    }

    const respondentKey = survey.anonymous
      ? this.hmacRespondent(`${tenantId}:${surveyId}:${userId}`)
      : `user:${userId}`;

    const subjectId = body?.subjectId ? String(body.subjectId) : null;
    const subjectKey = subjectId || '';
    const staffId = body?.staffId ? String(body.staffId) : null;

    if (callerAudience === 'STUDENT' && (subjectId || staffId)) {
      if (!studentProfile?.sectionId) {
        throw new BadRequestException('Your section is not assigned for subject-wise feedback.');
      }
      const alloc = await this.prisma.facultySubjectAllocation.findFirst({
        where: {
          tenantId,
          sectionId: studentProfile.sectionId,
          ...(subjectId ? { subjectId } : {}),
          ...(staffId ? { staffId } : {}),
        },
        select: { id: true },
      });
      if (!alloc) {
        throw new ForbiddenException('You can only submit feedback for your own section subjects and faculty.');
      }
    }

    const answers = body?.answers && typeof body.answers === 'object' ? body.answers : {};

    try {
      const created = await this.prisma.surveyResponse.create({
        data: {
          surveyId,
          respondentKey,
          subjectId,
          subjectKey,
          staffId,
          answers,
        },
      });
      return { submitted: true, id: created.id };
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictException('You have already submitted your response for this survey.');
      }
      throw err;
    }
  }

  async getExternalSurvey(rawToken: string) {
    const tokenHash = this.hashValue(String(rawToken || '').trim());
    const token = await this.prisma.surveyExternalToken.findUnique({
      where: { tokenHash },
      include: {
        survey: {
          include: { questions: { orderBy: { order: 'asc' } } },
        },
        tenant: { select: { name: true, code: true } },
      },
    });
    if (!token) throw new NotFoundException('Survey link is invalid.');
    if (token.usedAt) throw new BadRequestException('This survey link has already been submitted.');
    if (token.expiresAt < new Date()) throw new BadRequestException('This survey link has expired.');
    if (token.survey.status !== 'OPEN') {
      throw new BadRequestException('This survey is currently closed.');
    }

    return {
      institutionName: token.tenant?.name || 'Institution',
      recipientName: token.recipientName,
      survey: {
        id: token.survey.id,
        title: token.survey.title,
        description: token.survey.description,
        audience: token.survey.audience,
        academicYear: token.survey.academicYear,
        anonymous: token.survey.anonymous,
        questions: token.survey.questions,
      },
    };
  }

  async submitExternalResponse(rawToken: string, body: any) {
    const tokenHash = this.hashValue(String(rawToken || '').trim());
    const token = await this.prisma.surveyExternalToken.findUnique({
      where: { tokenHash },
      include: { survey: true },
    });
    if (!token) throw new NotFoundException('Survey link is invalid.');
    if (token.usedAt) throw new BadRequestException('This survey link has already been submitted.');
    if (token.expiresAt < new Date()) throw new BadRequestException('This survey link has expired.');
    if (token.survey.status !== 'OPEN') {
      throw new BadRequestException('This survey is currently closed.');
    }

    const answers = body?.answers && typeof body.answers === 'object' ? body.answers : {};
    const respondentKey = token.survey.anonymous
      ? this.hmacRespondent(`ext:${token.id}`)
      : `token:${token.id}`;

    await this.prisma.$transaction(async (tx) => {
      await tx.surveyResponse.create({
        data: {
          surveyId: token.surveyId,
          respondentKey,
          subjectKey: '',
          answers,
        },
      });
      await tx.surveyExternalToken.update({
        where: { id: token.id },
        data: { usedAt: new Date() },
      });
    });

    return { submitted: true };
  }

  private async estimateTargetCount(tenantId: string, survey: any): Promise<number> {
    if (survey.audience === 'STUDENT') {
      const target = (survey.targetJson || {}) as any;
      return this.prisma.studentProfile.count({
        where: {
          tenantId,
          status: 'Active',
          ...(Array.isArray(target.cohortIds) && target.cohortIds.length > 0
            ? { cohortId: { in: target.cohortIds } }
            : {}),
          ...(Array.isArray(target.sectionIds) && target.sectionIds.length > 0
            ? { sectionId: { in: target.sectionIds } }
            : {}),
        },
      });
    }
    if (survey.audience === 'FACULTY') {
      return this.prisma.staffProfile.count({ where: { tenantId, status: 'active' } });
    }
    if (survey.audience === 'PARENT') {
      return this.prisma.parentProfile.count({ where: { tenantId } });
    }
    if (survey.audience === 'ALUMNI' || survey.audience === 'EMPLOYER') {
      return this.prisma.surveyExternalToken.count({ where: { tenantId, surveyId: survey.id } });
    }
    return 0;
  }

  async getAnalysis(tenantId: string, id: string, user: any) {
    const survey = await this.prisma.survey.findFirst({
      where: { id, tenantId },
      include: {
        questions: { orderBy: { order: 'asc' } },
        responses: true,
      },
    });
    if (!survey) throw new NotFoundException('Survey not found.');

    const canSeeTeacherBreakdown = await this.resolveHodFlag(tenantId, user);
    const targetCount = await this.estimateTargetCount(tenantId, survey);
    const uniqueRespondents = new Set(survey.responses.map((r) => r.respondentKey)).size;
    const responseRatePct =
      targetCount > 0 ? Math.min(100, Math.round((uniqueRespondents / targetCount) * 1000) / 10) : null;

    const questionAnalytics = survey.questions.map((q) => {
      if (q.type === 'RATING_5') {
        const ratings: number[] = [];
        const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
        for (const r of survey.responses) {
          const val = Number((r.answers as any)?.[q.id]);
          if (Number.isFinite(val) && val >= 1 && val <= 5) {
            ratings.push(val);
            dist[Math.round(val)] = (dist[Math.round(val)] || 0) + 1;
          }
        }
        const avg = ratings.length > 0 ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 100) / 100 : null;
        return {
          questionId: q.id,
          order: q.order,
          text: q.text,
          type: q.type,
          count: ratings.length,
          average: avg,
          distribution: dist,
        };
      }
      if (q.type === 'CHOICE') {
        const counts: Record<string, number> = {};
        const opts = Array.isArray(q.options) ? (q.options as string[]) : [];
        for (const o of opts) counts[o] = 0;
        let answered = 0;
        for (const r of survey.responses) {
          const val = (r.answers as any)?.[q.id];
          if (val !== undefined && val !== null && String(val).trim() !== '') {
            const key = String(val);
            counts[key] = (counts[key] || 0) + 1;
            answered += 1;
          }
        }
        return {
          questionId: q.id,
          order: q.order,
          text: q.text,
          type: q.type,
          count: answered,
          optionCounts: counts,
        };
      }
      // TEXT — never return respondent identity
      const comments = survey.responses
        .map((r) => String((r.answers as any)?.[q.id] || '').trim())
        .filter(Boolean);
      return {
        questionId: q.id,
        order: q.order,
        text: q.text,
        type: q.type,
        count: comments.length,
        comments,
      };
    });

    const ratingQuestionIds = new Set(survey.questions.filter((q) => q.type === 'RATING_5').map((q) => q.id));

    // Subject-wise breakdown
    const subjectIds = Array.from(new Set(survey.responses.map((r) => r.subjectId).filter(Boolean) as string[]));
    const subjects = subjectIds.length
      ? await this.prisma.subject.findMany({
          where: { tenantId, id: { in: subjectIds } },
          select: { id: true, code: true, name: true },
        })
      : [];
    const subjectMap = new Map(subjects.map((s) => [s.id, s]));

    const subjectBuckets = new Map<string, number[]>();
    for (const r of survey.responses) {
      if (!r.subjectId) continue;
      const arr = subjectBuckets.get(r.subjectId) || [];
      for (const qId of ratingQuestionIds) {
        const val = Number((r.answers as any)?.[qId]);
        if (Number.isFinite(val) && val >= 1 && val <= 5) arr.push(val);
      }
      subjectBuckets.set(r.subjectId, arr);
    }

    const subjectBreakdown = Array.from(subjectBuckets.entries()).map(([sid, vals]) => {
      const sub = subjectMap.get(sid);
      return {
        subjectId: sid,
        code: sub?.code || '',
        name: sub?.name || 'Subject',
        average: vals.length > 0 ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null,
      };
    });

    // Teacher-wise breakdown: ONLY for HOD / Principal / Admin
    let teacherBreakdown: any[] | null = null;
    if (canSeeTeacherBreakdown) {
      const staffIds = Array.from(new Set(survey.responses.map((r) => r.staffId).filter(Boolean) as string[]));
      const staffRows = staffIds.length
        ? await this.prisma.staffProfile.findMany({
            where: { tenantId, id: { in: staffIds } },
            select: { id: true, firstName: true, lastName: true, employeeCode: true },
          })
        : [];
      const staffMap = new Map(staffRows.map((st) => [st.id, st]));
      const staffBuckets = new Map<string, { vals: number[]; responses: number }>();

      for (const r of survey.responses) {
        if (!r.staffId) continue;
        const bucket = staffBuckets.get(r.staffId) || { vals: [], responses: 0 };
        bucket.responses += 1;
        for (const qId of ratingQuestionIds) {
          const val = Number((r.answers as any)?.[qId]);
          if (Number.isFinite(val) && val >= 1 && val <= 5) bucket.vals.push(val);
        }
        staffBuckets.set(r.staffId, bucket);
      }

      teacherBreakdown = Array.from(staffBuckets.entries()).map(([stid, bucket]) => {
        const st = staffMap.get(stid);
        return {
          staffId: stid,
          name: st ? `${st.firstName} ${st.lastName || ''}`.trim() : 'Faculty',
          employeeCode: st?.employeeCode || '',
          responseCount: bucket.responses,
          average:
            bucket.vals.length > 0
              ? Math.round((bucket.vals.reduce((a, b) => a + b, 0) / bucket.vals.length) * 100) / 100
              : null,
        };
      });
    }

    return {
      survey: {
        id: survey.id,
        title: survey.title,
        audience: survey.audience,
        academicYear: survey.academicYear,
        status: survey.status,
        anonymous: survey.anonymous,
        actionTaken: survey.actionTaken,
      },
      totalResponses: survey.responses.length,
      uniqueRespondents,
      targetCount,
      responseRatePct,
      questionAnalytics,
      subjectBreakdown,
      teacherBreakdown,
    };
  }

  async saveActionTaken(tenantId: string, id: string, body: any) {
    const survey = await this.prisma.survey.findFirst({ where: { id, tenantId } });
    if (!survey) throw new NotFoundException('Survey not found.');
    const actionTaken = String(body?.actionTaken || '').trim();
    return this.prisma.survey.update({
      where: { id },
      data: { actionTaken },
    });
  }
}
