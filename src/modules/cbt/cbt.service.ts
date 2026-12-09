import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { assertSameTenant } from '../../common/tenant-scope';

/** Seconds after the time limit during which a late submit is still accepted (network delay). */
const SUBMIT_GRACE_SECONDS = 60;

/** Parses a stored options list (JSON string or array). */
export function parseOptions(raw: any): string[] {
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(arr)) return [];
    return arr.map((o: any) => (typeof o === 'object' && o !== null ? String(o.text ?? o.label ?? '') : String(o)));
  } catch {
    return [];
  }
}

/** Converts a submitted answer (0-based index, "1"-style string, or letter a/b/c...) to a 0-based index. */
export function answerToIndex(value: any): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  const str = String(value).trim().toLowerCase();
  if (/^[a-z]$/.test(str)) return str.charCodeAt(0) - 97;
  if (/^\d+$/.test(str)) return parseInt(str, 10);
  return null;
}

/**
 * Scores an attempt ONLY against the questions of its own quiz.
 * Answers are keyed by question id. Returns marks and percentage.
 */
export function scoreAttempt(
  questions: Array<{ id: string; correctOption: number; points: any }>,
  answers: Record<string, any>,
) {
  let marksObtained = 0;
  let maxMarks = 0;
  let correct = 0;
  let attempted = 0;
  for (const q of questions) {
    const pts = Number(q.points) || 0;
    maxMarks += pts;
    const idx = answerToIndex(answers?.[q.id]);
    if (idx === null) continue;
    attempted++;
    if (idx === Number(q.correctOption)) {
      marksObtained += pts;
      correct++;
    }
  }
  const percentage = maxMarks > 0 ? Math.round((marksObtained / maxMarks) * 10000) / 100 : 0;
  return { marksObtained, maxMarks, percentage, correct, attempted, totalQuestions: questions.length };
}

@Injectable()
export class CbtService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ==========================================
  // CBT EXAM SESSION (PHASE 8 PLAYER)
  // ==========================================
  private isStudent(user?: any) {
    return String(user?.role || '').toUpperCase() === 'STUDENT';
  }

  /** Questions as a student may see them: no correct answer, no explanation. */
  private studentQuestions(questions: any[]) {
    return (questions || []).map((q: any) => ({
      id: q.id,
      questionText: q.questionText,
      options: parseOptions(q.optionsJson),
      points: Number(q.points) || 0,
      order: q.order,
    }));
  }

  /** Remaining time computed on the server from the attempt start (never trusted from the browser). */
  private remainingSecondsFor(session: { createdAt: Date; totalDurationMinutes: number }, now = new Date()) {
    const deadline = new Date(session.createdAt).getTime() + session.totalDurationMinutes * 60 * 1000;
    return Math.max(0, Math.floor((deadline - now.getTime()) / 1000));
  }

  private resultView(session: any, quiz?: any) {
    return {
      sessionId: session.id,
      status: session.status,
      score: session.score !== null && session.score !== undefined ? Number(session.score) : null,
      marksObtained: session.marksObtained !== null && session.marksObtained !== undefined ? Number(session.marksObtained) : null,
      maxMarks: session.maxMarks !== null && session.maxMarks !== undefined ? Number(session.maxMarks) : null,
      passed: session.passed ?? null,
      submittedAt: session.submittedAt,
      totalQuestions: session.totalQuestions,
      quizTitle: quiz?.title ?? session.title,
    };
  }

  /** Student's cohort (used for cohort-targeted quizzes). */
  private async studentCohortId(tenantId: string, studentId?: string | null) {
    if (!studentId) return null;
    const st = await this.prisma.studentProfile.findFirst({
      where: {
        id: studentId,
        tenantId,
        status: { notIn: ['Detained', 'Discontinued', 'Graduated', 'detained', 'discontinued', 'graduated'] },
      },
      select: { cohortId: true },
    });
    return st?.cohortId ?? null;
  }

  /**
   * Starts (or resumes) a student's single attempt at a specific quiz.
   * - Only published quizzes, targeted at the student's cohort (or all cohorts).
   * - One attempt per student per quiz: a finished attempt returns its result, not new questions.
   * - Questions are returned WITHOUT correct answers.
   */
  async startOrResumeSession(tenantId: string, data: { quizId?: string }, user?: any) {
    if (!this.isStudent(user) || !user?.studentId) {
      throw new ForbiddenException('Only students can take online exams. Staff can review questions in the Question Builder.');
    }
    const studentId = user.studentId;
    if (!data?.quizId) throw new BadRequestException('quizId is required to start an exam.');

    const quiz = await this.prisma.cbtQuiz.findFirst({
      where: { id: data.quizId, tenantId },
      include: { questions: { orderBy: { order: 'asc' } } },
    });
    if (!quiz || !quiz.isPublished) throw new NotFoundException('This exam is not available.');
    const cohortId = await this.studentCohortId(tenantId, studentId);
    if (quiz.cohortId && quiz.cohortId !== cohortId) {
      throw new ForbiddenException('This exam is not assigned to your batch.');
    }
    if (!quiz.questions.length) throw new BadRequestException('This exam has no questions yet.');

    let session = await this.prisma.cbtExamSession.findFirst({
      where: { tenantId, studentId, quizId: quiz.id },
      orderBy: { createdAt: 'desc' },
    });

    // Time ran out while the student was away: finalize with the last autosaved answers.
    if (session && session.status === 'IN_PROGRESS' && this.remainingSecondsFor(session) <= 0) {
      session = await this.finalizeSession(tenantId, session, null, 'TIMED_OUT', user);
    }

    if (session && session.status !== 'IN_PROGRESS') {
      return { ...this.resultView(session, quiz), alreadySubmitted: true, quizId: quiz.id };
    }

    if (!session) {
      session = await this.prisma.cbtExamSession.create({
        data: {
          tenantId,
          studentId,
          quizId: quiz.id,
          title: quiz.title,
          totalDurationMinutes: quiz.durationMinutes,
          remainingSeconds: quiz.durationMinutes * 60,
          answersJson: '{}',
          tabSwitchCount: 0,
          status: 'IN_PROGRESS',
          totalQuestions: quiz.questions.length,
        },
      });
    }

    let savedAnswers: Record<string, any> = {};
    try {
      savedAnswers = JSON.parse(session.answersJson || '{}');
    } catch {}

    return {
      sessionId: session.id,
      id: session.id,
      quizId: quiz.id,
      title: quiz.title,
      status: session.status,
      totalDurationMinutes: session.totalDurationMinutes,
      remainingSeconds: this.remainingSecondsFor(session),
      tabSwitchCount: session.tabSwitchCount,
      answers: savedAnswers,
      totalMarks: Number(quiz.totalMarks),
      passMarks: Number(quiz.passMarks),
      questions: this.studentQuestions(quiz.questions),
    };
  }

  private checkSessionOwnership(session: any, user?: any) {
    if (!session || !user) return;
    if (this.isStudent(user)) {
      if (!user.studentId || session.studentId !== user.studentId) {
        throw new ForbiddenException('Access denied: You cannot access or modify another student\'s CBT exam session.');
      }
    }
  }

  async getSession(tenantId: string, id: string, user?: any) {
    const session = await this.prisma.cbtExamSession.findFirst({
      where: { id, tenantId },
      include: { student: { select: { id: true, firstName: true, lastName: true, rollNumber: true } } },
    });
    if (!session) throw new NotFoundException('CBT Exam session not found.');
    this.checkSessionOwnership(session, user);
    return { ...session, remainingSeconds: session.status === 'IN_PROGRESS' ? this.remainingSecondsFor(session) : 0 };
  }

  /** Autosave every ~30s. Timer is enforced by the server; an expired attempt is submitted automatically. */
  async recordHeartbeat(
    tenantId: string,
    id: string,
    data: { remainingSeconds?: number; answers: Record<string, any>; tabSwitched?: boolean },
    user?: any,
  ) {
    const session = await this.prisma.cbtExamSession.findFirst({ where: { id, tenantId } });
    if (!session) throw new NotFoundException('CBT session not found.');
    this.checkSessionOwnership(session, user);
    if (session.status !== 'IN_PROGRESS') {
      return { ...this.resultView(session), alreadySubmitted: true };
    }

    const remaining = this.remainingSecondsFor(session);
    const tabSwitchCount = data?.tabSwitched ? session.tabSwitchCount + 1 : session.tabSwitchCount;

    if (remaining <= 0) {
      const finished = await this.finalizeSession(tenantId, { ...session, tabSwitchCount }, data?.answers ?? null, 'TIMED_OUT', user);
      return { ...this.resultView(finished), alreadySubmitted: true };
    }

    const updated = await this.prisma.cbtExamSession.update({
      where: { id },
      data: {
        remainingSeconds: remaining,
        answersJson: JSON.stringify(data?.answers || {}),
        tabSwitchCount,
        lastHeartbeat: new Date(),
      },
    });
    return { sessionId: updated.id, status: updated.status, remainingSeconds: remaining, tabSwitchCount: updated.tabSwitchCount };
  }

  /** Final submit. Scored on the server against this quiz only; can only happen once. */
  async submitSession(tenantId: string, id: string, data: { answers: Record<string, any> }, user?: any) {
    const session = await this.prisma.cbtExamSession.findFirst({ where: { id, tenantId } });
    if (!session) throw new NotFoundException('CBT session not found.');
    this.checkSessionOwnership(session, user);
    if (session.status !== 'IN_PROGRESS') {
      return { ...this.resultView(session), alreadySubmitted: true };
    }

    // Answers sent after the time limit (+ small grace) are ignored; last autosave is used instead.
    const overdueSeconds =
      (Date.now() - (new Date(session.createdAt).getTime() + session.totalDurationMinutes * 60 * 1000)) / 1000;
    const lateBeyondGrace = overdueSeconds > SUBMIT_GRACE_SECONDS;
    const finished = await this.finalizeSession(
      tenantId,
      session,
      lateBeyondGrace ? null : data?.answers ?? null,
      lateBeyondGrace ? 'TIMED_OUT' : 'SUBMITTED',
      user,
    );
    return this.resultView(finished);
  }

  /** Scores and closes an attempt. `answers` null = use last autosaved answers. */
  private async finalizeSession(
    tenantId: string,
    session: any,
    answers: Record<string, any> | null,
    status: 'SUBMITTED' | 'TIMED_OUT',
    user?: any,
  ) {
    let finalAnswers: Record<string, any> = answers || {};
    if (!answers) {
      try {
        finalAnswers = JSON.parse(session.answersJson || '{}');
      } catch {
        finalAnswers = {};
      }
    }

    const quiz = session.quizId
      ? await this.prisma.cbtQuiz.findFirst({
          where: { id: session.quizId, tenantId },
          include: { questions: { orderBy: { order: 'asc' } } },
        })
      : null;
    if (!quiz) {
      throw new BadRequestException('This attempt is not linked to an exam and cannot be scored.');
    }

    const result = scoreAttempt(quiz.questions as any, finalAnswers);
    const totalMarks = Number(quiz.totalMarks) || 0;
    const passMarks = Number(quiz.passMarks) || 0;
    // Pass rule: same proportion as passMarks/totalMarks (works even if question points don't add up to totalMarks)
    const passed = totalMarks > 0 && result.maxMarks > 0
      ? result.marksObtained / result.maxMarks >= passMarks / totalMarks
      : null;

    const updated = await this.prisma.cbtExamSession.update({
      where: { id: session.id },
      data: {
        status,
        answersJson: JSON.stringify(finalAnswers),
        score: result.percentage,
        marksObtained: result.marksObtained,
        maxMarks: result.maxMarks,
        passed,
        totalQuestions: result.totalQuestions,
        remainingSeconds: 0,
        tabSwitchCount: session.tabSwitchCount,
        submittedAt: new Date(),
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'CBT',
      subModule: 'Exam Submissions',
      action: 'CREATE',
      recordId: session.id,
      recordLabel: `Exam ${status === 'TIMED_OUT' ? 'auto-submitted (time up)' : 'submitted'}: "${quiz.title}" — ${result.marksObtained}/${result.maxMarks} (${result.percentage}%)`,
      newValue: `${result.percentage}%`,
      performedBy: user?.email,
    });
    return updated;
  }

  /** Staff view: every attempt for one quiz with student details and results. */
  async getQuizResults(tenantId: string, quizId: string) {
    const quiz = await this.prisma.cbtQuiz.findFirst({
      where: { id: quizId, tenantId },
      include: { subject: true, cohort: true, _count: { select: { questions: true } } },
    });
    if (!quiz) throw new NotFoundException('Quiz not found.');

    const sessions = await this.prisma.cbtExamSession.findMany({
      where: { tenantId, quizId },
      include: { student: { select: { id: true, firstName: true, lastName: true, rollNumber: true } } },
      orderBy: { createdAt: 'desc' },
    });

    const attempts = sessions.map((s) => {
      const inProgress = s.status === 'IN_PROGRESS' && this.remainingSecondsFor(s) > 0;
      return {
        id: s.id,
        studentId: s.studentId,
        full_name: `${s.student?.firstName || ''} ${s.student?.lastName || ''}`.trim() || 'Student',
        roll_number: s.student?.rollNumber || '',
        start_time: s.createdAt,
        end_time: s.submittedAt,
        status: inProgress ? 'In Progress' : s.status === 'TIMED_OUT' ? 'Timed Out' : s.status === 'SUBMITTED' ? 'Completed' : 'Not Submitted',
        score_obtained: s.marksObtained !== null ? Number(s.marksObtained) : null,
        max_score: s.maxMarks !== null ? Number(s.maxMarks) : null,
        percentage: s.score !== null ? Number(s.score) : null,
        passed: s.passed,
        tab_switches: s.tabSwitchCount,
      };
    });

    return {
      quiz: {
        id: quiz.id,
        title: quiz.title,
        subject: quiz.subject ? `${quiz.subject.code} - ${quiz.subject.name}` : null,
        cohort: quiz.cohort?.name || null,
        durationMinutes: quiz.durationMinutes,
        totalMarks: Number(quiz.totalMarks),
        passMarks: Number(quiz.passMarks),
        questionCount: quiz._count.questions,
        isPublished: quiz.isPublished,
      },
      attempts,
    };
  }

  // ==========================================
  // CBT QUIZZES & QUESTION BANK (PHASE 11 - MODULE 05)
  // ==========================================
  async findAllQuizzes(tenantId: string, user?: any) {
    if (this.isStudent(user)) {
      // Students: published quizzes for their batch (or all batches), no question content,
      // plus their own attempt result.
      const cohortId = await this.studentCohortId(tenantId, user?.studentId);
      const quizzes = await this.prisma.cbtQuiz.findMany({
        where: {
          tenantId,
          isPublished: true,
          OR: cohortId ? [{ cohortId: null }, { cohortId }] : [{ cohortId: null }],
        },
        include: { subject: true, _count: { select: { questions: true } } },
        orderBy: { createdAt: 'desc' },
      });
      const attempts = user?.studentId
        ? await this.prisma.cbtExamSession.findMany({
            where: { tenantId, studentId: user.studentId, quizId: { in: quizzes.map((q) => q.id) } },
            orderBy: { createdAt: 'desc' },
          })
        : [];
      return quizzes
        .filter((q) => q._count.questions > 0)
        .map((q) => {
          const attempt = attempts.find((a) => a.quizId === q.id);
          return {
            id: q.id,
            title: q.title,
            description: q.description,
            durationMinutes: q.durationMinutes,
            totalMarks: Number(q.totalMarks),
            passMarks: Number(q.passMarks),
            subject: q.subject ? { id: q.subject.id, code: q.subject.code, name: q.subject.name } : null,
            questionCount: q._count.questions,
            myAttempt: attempt ? this.resultView(attempt, q) : null,
          };
        });
    }

    // Staff: full quiz details including questions/answers, plus attempt counts.
    const quizzes = await this.prisma.cbtQuiz.findMany({
      where: { tenantId },
      include: {
        subject: true,
        cohort: { select: { id: true, name: true, programId: true } },
        questions: { orderBy: { order: 'asc' } },
        _count: { select: { sessions: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return quizzes.map((q: any) => ({ ...q, attemptCount: q._count?.sessions ?? 0 }));
  }

  async findQuizById(tenantId: string, id: string, user?: any) {
    const quiz = await this.prisma.cbtQuiz.findFirst({
      where: { id, tenantId },
      include: {
        subject: true,
        cohort: { select: { id: true, name: true, programId: true } },
        questions: { orderBy: { order: 'asc' } },
      },
    });
    if (!quiz) throw new NotFoundException('Quiz not found.');

    if (this.isStudent(user)) {
      // Students never receive questions here (they get them, without answers, when the attempt starts).
      if (!quiz.isPublished) throw new NotFoundException('Quiz not found.');
      const cohortId = await this.studentCohortId(tenantId, user?.studentId);
      if (quiz.cohortId && quiz.cohortId !== cohortId) throw new NotFoundException('Quiz not found.');
      const { questions, ...meta } = quiz as any;
      return { ...meta, questionCount: questions.length };
    }

    return quiz;
  }

  async createQuiz(tenantId: string, dto: any) {
    if (!dto.title) throw new BadRequestException('Quiz title is required.');
    await assertSameTenant(this.prisma, tenantId, [
      ['subject', dto.subjectId, 'Subject'],
      ['cohort', dto.cohortId, 'Cohort'],
    ]);

    const questionsData = Array.isArray(dto.questions)
      ? dto.questions.map((q: any, idx: number) => ({
          questionText: q.question_text || q.text || q.questionText || '',
          optionsJson: typeof q.options === 'string' ? q.options : JSON.stringify(q.options || []),
          correctOption: q.correct_option !== undefined ? q.correct_option : (q.correct !== undefined ? q.correct : 0),
          points: q.points !== undefined ? parseFloat(String(q.points)) : (q.marks !== undefined ? parseFloat(String(q.marks)) : 5.0),
          explanation: q.explanation || '',
          order: q.order || idx + 1,
        }))
      : [];

    const created = await this.prisma.cbtQuiz.create({
      data: {
        tenantId,
        subjectId: dto.subjectId || null,
        cohortId: dto.cohortId || null,
        title: dto.title,
        description: dto.description || null,
        durationMinutes: dto.durationMinutes ? parseInt(String(dto.durationMinutes), 10) : 45,
        totalMarks: dto.totalMarks ? parseFloat(String(dto.totalMarks)) : 25.0,
        passMarks: dto.passMarks ? parseFloat(String(dto.passMarks)) : 10.0,
        // New quizzes start as Draft; publish after adding questions.
        isPublished: dto.isPublished ?? false,
        questions: {
          create: questionsData,
        },
      },
      include: {
        subject: true,
        questions: { orderBy: { order: 'asc' } },
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'CBT',
      subModule: 'Quizzes',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Quiz: ${created.title} (${questionsData.length} questions)`,
    });
    return created;
  }

  async updateQuiz(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.cbtQuiz.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Quiz not found.');
    await assertSameTenant(this.prisma, tenantId, [
      ['subject', dto.subjectId, 'Subject'],
      ['cohort', dto.cohortId, 'Cohort'],
    ]);

    // Questions cannot be changed once students have started this quiz (it would corrupt their scores).
    if (Array.isArray(dto.questions)) {
      await this.assertNoAttempts(tenantId, id);
    }

    // If questions are provided, replace them atomically
    if (Array.isArray(dto.questions)) {
      await this.prisma.cbtQuizQuestion.deleteMany({ where: { quizId: id } });
      const questionsData = dto.questions.map((q: any, idx: number) => ({
        quizId: id,
        questionText: q.question_text || q.text || q.questionText || '',
        optionsJson: typeof q.options === 'string' ? q.options : JSON.stringify(q.options || []),
        correctOption: q.correct_option !== undefined ? q.correct_option : (q.correct !== undefined ? q.correct : 0),
        points: q.points !== undefined ? parseFloat(String(q.points)) : (q.marks !== undefined ? parseFloat(String(q.marks)) : 5.0),
        explanation: q.explanation || '',
        order: q.order || idx + 1,
      }));
      await this.prisma.cbtQuizQuestion.createMany({ data: questionsData });
    }

    const updated = await this.prisma.cbtQuiz.update({
      where: { id },
      data: {
        title: dto.title || existing.title,
        subjectId: dto.subjectId !== undefined ? dto.subjectId || null : existing.subjectId,
        cohortId: dto.cohortId !== undefined ? dto.cohortId || null : existing.cohortId,
        description: dto.description !== undefined ? dto.description : existing.description,
        durationMinutes: dto.durationMinutes ? parseInt(String(dto.durationMinutes), 10) : existing.durationMinutes,
        totalMarks: dto.totalMarks !== undefined ? parseFloat(String(dto.totalMarks)) : existing.totalMarks,
        passMarks: dto.passMarks !== undefined ? parseFloat(String(dto.passMarks)) : existing.passMarks,
        isPublished: dto.isPublished !== undefined ? dto.isPublished : existing.isPublished,
      },
      include: {
        subject: true,
        questions: { orderBy: { order: 'asc' } },
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'CBT',
      subModule: 'Quizzes',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Quiz: ${updated.title}`,
      before: existing,
      after: updated,
      fields: ['title', 'durationMinutes', 'totalMarks', 'passMarks', 'isPublished'],
    });
    return updated;
  }

  async deleteQuiz(tenantId: string, id: string) {
    const existing = await this.prisma.cbtQuiz.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Quiz not found.');

    const deleted = await this.prisma.cbtQuiz.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'CBT',
      subModule: 'Quizzes',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Quiz deleted: ${existing.title}`,
      oldValue: existing.title,
    });
    return deleted;
  }

  // Save questions directly (e.g. from CBT Question Builder)
  async syncQuestions(tenantId: string, quizId: string, questions: any[]) {
    const quiz = await this.prisma.cbtQuiz.findFirst({ where: { id: quizId, tenantId } });
    if (!quiz) throw new NotFoundException('Quiz not found.');
    await this.assertNoAttempts(tenantId, quizId);

    await this.prisma.cbtQuizQuestion.deleteMany({ where: { quizId } });
    const questionsData = questions.map((q, idx) => ({
      quizId,
      questionText: q.question_text || q.text || q.questionText || '',
      optionsJson: typeof q.options === 'string' ? q.options : JSON.stringify(q.options || []),
      correctOption: q.correct_option !== undefined ? q.correct_option : (q.correct !== undefined ? q.correct : 0),
      points: q.points !== undefined ? parseFloat(String(q.points)) : (q.marks !== undefined ? parseFloat(String(q.marks)) : 5.0),
      explanation: q.explanation || '',
      order: q.order || idx + 1,
    }));

    await this.prisma.cbtQuizQuestion.createMany({ data: questionsData });

    await this.auditService?.log({
      tenantId,
      module: 'CBT',
      subModule: 'Question Bank',
      action: 'UPDATE',
      recordId: quizId,
      recordLabel: `Questions synced for "${quiz.title}": ${questionsData.length} question(s)`,
      newValue: `${questionsData.length} questions`,
    });

    return this.findQuizById(tenantId, quizId);
  }

  private async assertNoAttempts(tenantId: string, quizId: string) {
    const attempts = await this.prisma.cbtExamSession.count({ where: { tenantId, quizId } });
    if (attempts > 0) {
      throw new BadRequestException(
        `Questions can't be changed: ${attempts} student attempt(s) already exist for this quiz. Create a new quiz instead.`,
      );
    }
  }
}
