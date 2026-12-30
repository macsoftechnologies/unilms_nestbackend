import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { computeSubjectResult, rulesFromRegulation } from '../../common/helpers/result-calc.helper';
import { generateQrDataUri } from '../../common/helpers/qr.helper';

const DEFAULT_CLASS_AWARDS = [
  { label: 'First Class with Distinction', minCgpa: 7.75, noBacklogEver: true },
  { label: 'First Class', minCgpa: 6.75, noBacklogEver: false },
  { label: 'Second Class', minCgpa: 5.75, noBacklogEver: false },
  { label: 'Pass', minCgpa: 5.0, noBacklogEver: false },
];

@Injectable()
export class ExamsS5Service {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ==========================================
  // 1. CONSOLIDATED MARKS MEMO / TRANSCRIPT
  // ==========================================
  async listTranscripts(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.studentId) where.studentId = query.studentId;
    if (query.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();
    const rows = await this.prisma.transcriptIssue.findMany({
      where,
      orderBy: { issuedAt: 'desc' },
    });
    const studentIds = Array.from(new Set(rows.map((r) => r.studentId)));
    const students = studentIds.length
      ? await this.prisma.studentProfile.findMany({
          where: { id: { in: studentIds } },
          select: { id: true, rollNumber: true, firstName: true, lastName: true, program: { select: { name: true, code: true } } },
        })
      : [];
    const stuMap = new Map(students.map((s) => [s.id, s]));
    return rows.map((r) => ({ ...r, student: stuMap.get(r.studentId) || null }));
  }

  async getTranscriptById(tenantId: string, id: string) {
    const row = await this.prisma.transcriptIssue.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('Transcript not found.');
    const frontendBase = process.env.FRONTEND_URL || '';
    const verifyUrl = `${frontendBase}/verify/${row.verificationToken}`;
    const qrDataUri = await generateQrDataUri(verifyUrl, 130);
    return { ...row, verifyUrl, qrDataUri };
  }

  async issueTranscript(tenantId: string, dto: any, user?: any) {
    const studentId = dto.studentId;
    if (!studentId) throw new BadRequestException('studentId is required.');
    const kind = String(dto.kind || 'CONSOLIDATED').toUpperCase();
    const semester = dto.semester ? Number(dto.semester) : null;

    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: {
        program: true,
        cohort: { include: { regulation: true } },
        tenant: { select: { name: true, logoUrl: true } },
      },
    });
    if (!student) throw new NotFoundException('Student not found.');

    // Check withholding conditions: open malpractice case or unpaid dues
    const [openMalpractice, openInvoices, unpaidLib] = await Promise.all([
      this.prisma.malpracticeCase.count({
        where: { tenantId, studentId, status: { in: ['REPORTED', 'UNDER_REVIEW'] } },
      }),
      this.prisma.studentInvoice.aggregate({
        where: { tenantId, studentId, balanceAmount: { gt: 0 }, status: { not: 'CANCELLED' } },
        _sum: { balanceAmount: true },
      }),
      this.prisma.libraryIssue.count({
        where: { tenantId, studentId, fineAmount: { gt: 0 }, status: { in: ['ISSUED', 'OVERDUE', 'LOST'] } },
      }),
    ]);

    const feeDue = Number(openInvoices._sum?.balanceAmount || 0);
    if ((openMalpractice > 0 || feeDue > 0 || unpaidLib > 0) && !dto.overrideWithholding) {
      throw new BadRequestException(
        `Transcript blocked: ${openMalpractice > 0 ? 'open malpractice case; ' : ''}${feeDue > 0 ? `unpaid fees ₹${feeDue}; ` : ''}${unpaidLib > 0 ? 'unpaid library dues' : ''}`,
      );
    }
    if (dto.overrideWithholding && !String(dto.overrideReason || '').trim()) {
      throw new BadRequestException('overrideReason is required when overriding transcript withholding.');
    }

    const marks = await this.prisma.examMark.findMany({
      where: { tenantId, studentId },
      include: {
        schedule: {
          include: {
            exam: true,
            subject: true,
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }],
    });

    const markIds = marks.map((m) => m.id);
    const graceAdjs = markIds.length
      ? await this.prisma.examMarkAdjustment.findMany({
          where: { tenantId, examMarkId: { in: markIds }, kind: 'GRACE', cancelledAt: null },
        })
      : [];
    const graceByMark = new Map<string, number>();
    for (const g of graceAdjs) {
      graceByMark.set(g.examMarkId!, (graceByMark.get(g.examMarkId!) || 0) + Number(g.marksAdded));
    }

    const backlogsEver = await this.prisma.examBacklog.count({ where: { tenantId, studentId } });

    const bySem = new Map<number, any[]>();
    for (const m of marks) {
      const sem = Number(m.schedule?.subject?.semester || m.schedule?.exam?.semester || 1);
      if (kind === 'SEMESTER_MEMO' && semester && sem !== semester) continue;
      const list = bySem.get(sem) || [];
      const credits = Number(m.schedule?.subject?.credits || 3);
      const obtained = Number(m.marksObtained);
      const maxM = Number(m.maxMarks || m.schedule?.maxMarks || 100);
      const pct = maxM > 0 ? (obtained / maxM) * 100 : 0;
      const gp = pct >= 90 ? 10 : pct >= 80 ? 9 : pct >= 70 ? 8 : pct >= 60 ? 7 : pct >= 50 ? 6 : pct >= 40 ? 5 : 0;
      const passed = gp > 0 && !m.isAbsent;
      list.push({
        subjectCode: m.schedule?.subject?.code || '—',
        subjectName: m.schedule?.subject?.name || '—',
        credits,
        marksObtained: obtained,
        maxMarks: maxM,
        grade: m.grade || (gp === 10 ? 'O' : gp === 9 ? 'A+' : gp === 8 ? 'A' : gp === 7 ? 'B+' : gp === 6 ? 'B' : gp === 5 ? 'C' : 'F'),
        gradePoint: gp,
        result: passed ? 'PASS' : 'FAIL',
        hasGrace: (graceByMark.get(m.id) || 0) > 0,
        graceMarks: graceByMark.get(m.id) || 0,
      });
      bySem.set(sem, list);
    }

    const semesters = Array.from(bySem.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([sem, subjects]) => {
        const totCredits = subjects.reduce((s, x) => s + x.credits, 0);
        const weighted = subjects.reduce((s, x) => s + x.credits * x.gradePoint, 0);
        const sgpa = totCredits > 0 ? Number((weighted / totCredits).toFixed(2)) : 0;
        const creditsEarned = subjects.filter((x) => x.result === 'PASS').reduce((s, x) => s + x.credits, 0);
        return { semester: sem, subjects, sgpa, creditsEarned };
      });

    const totalCredits = semesters.reduce((s, x) => s + x.subjects.reduce((c, i) => c + i.credits, 0), 0);
    const totalWeighted = semesters.reduce((s, x) => s + x.subjects.reduce((c, i) => c + i.credits * i.gradePoint, 0), 0);
    const cgpa = totalCredits > 0 ? Number((totalWeighted / totalCredits).toFixed(2)) : 0;
    const creditsEarned = semesters.reduce((s, x) => s + x.creditsEarned, 0);

    const awardRules = Array.isArray((student.cohort?.regulation as any)?.classAwardRulesJson)
      ? ((student.cohort?.regulation as any).classAwardRulesJson as any[])
      : DEFAULT_CLASS_AWARDS;
    const matchedAward = awardRules.find(
      (r) => cgpa >= Number(r.minCgpa || 0) && (!r.noBacklogEver || backlogsEver === 0),
    );
    const classAwarded = matchedAward?.label || (cgpa >= 5 ? 'Pass' : 'Incomplete');

    const year = new Date().getFullYear();
    const seq = (await this.prisma.transcriptIssue.count({ where: { tenantId } })) + 1;
    const prefix = kind === 'SEMESTER_MEMO' ? 'SMM' : kind === 'PROVISIONAL' ? 'PROV' : 'CMM';
    const documentNo = `${prefix}/${year}/${String(seq).padStart(6, '0')}`;
    const verificationToken = crypto.randomBytes(24).toString('hex');

    const snapshotJson = {
      collegeName: student.tenant?.name || 'Institution',
      collegeLogoUrl: student.tenant?.logoUrl || null,
      studentName: `${student.firstName} ${student.lastName || ''}`.trim(),
      rollNumber: student.rollNumber,
      apaarId: student.apaarId || null,
      programName: student.program?.name || 'Program',
      regulationCode: student.cohort?.regulation?.code || '—',
      semesters,
      cgpa,
      creditsEarned,
      classAwarded,
      overrideReason: dto.overrideReason || null,
    };

    const created = await this.prisma.transcriptIssue.create({
      data: {
        tenantId,
        studentId,
        kind,
        semester,
        documentNo,
        issuedBy: user?.id || user?.userId || user?.sub || null,
        verificationToken,
        snapshotJson,
        status: 'ACTIVE',
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations',
      subModule: 'Transcripts',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${documentNo} (${student.rollNumber})`,
      performedBy: user?.email || user?.name || 'Exam Cell',
    });

    return this.getTranscriptById(tenantId, created.id);
  }

  async revokeTranscript(tenantId: string, id: string, reason: string, user?: any) {
    if (!String(reason || '').trim()) {
      throw new BadRequestException('A reason is required to revoke a transcript.');
    }
    const existing = await this.prisma.transcriptIssue.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Transcript not found.');
    const updated = await this.prisma.transcriptIssue.update({
      where: { id },
      data: { status: 'REVOKED', revokeReason: reason.trim() },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Examinations',
      subModule: 'Transcripts',
      action: 'UPDATE',
      recordId: id,
      oldValue: { status: existing.status },
      newValue: { status: 'REVOKED', revokeReason: reason.trim() },
      performedBy: user?.email || user?.name || 'Exam Cell',
    });
    return updated;
  }

  // ==========================================
  // 2. GRACE & MODERATION MARKS
  // ==========================================
  async listMarkAdjustments(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.kind) where.kind = String(query.kind).toUpperCase();
    return this.prisma.examMarkAdjustment.findMany({
      where,
      orderBy: { approvedAt: 'desc' },
    });
  }

  async applyGraceMarks(
    tenantId: string,
    dto: { examMarkId: string; marksAdded: number; reason: string },
    user?: any,
  ) {
    const add = Number(dto.marksAdded);
    const reason = String(dto.reason || '').trim();
    if (!dto.examMarkId || !Number.isFinite(add) || add <= 0 || !reason) {
      throw new BadRequestException('examMarkId, positive marksAdded, and reason are required.');
    }

    const mark = await this.prisma.examMark.findFirst({
      where: { id: dto.examMarkId, tenantId },
      include: {
        schedule: { include: { subject: true, exam: true } },
        student: { include: { cohort: { include: { regulation: true } } } },
      },
    });
    if (!mark) throw new NotFoundException('Exam mark record not found.');

    const reg = mark.student?.cohort?.regulation as any;
    const maxPerSubject = Number(reg?.graceMaxPerSubject ?? 5);
    const maxPerSem = Number(reg?.graceMaxPerSemester ?? 10);
    const onlyToPass = reg?.graceOnlyToPass !== false;

    if (add > maxPerSubject) {
      throw new BadRequestException(`Grace marks cannot exceed ${maxPerSubject} per subject.`);
    }

    const existingForMark = await this.prisma.examMarkAdjustment.aggregate({
      where: { tenantId, examMarkId: mark.id, kind: 'GRACE', cancelledAt: null },
      _sum: { marksAdded: true },
    });
    if (Number(existingForMark._sum?.marksAdded || 0) + add > maxPerSubject) {
      throw new BadRequestException(`Total grace for this subject would exceed ${maxPerSubject}.`);
    }

    // Semester cap check
    const sem = Number(mark.schedule?.subject?.semester || mark.schedule?.exam?.semester || 1);
    const semMarks = await this.prisma.examMark.findMany({
      where: { tenantId, studentId: mark.studentId, schedule: { subject: { semester: sem } } },
      select: { id: true },
    });
    const semGrace = await this.prisma.examMarkAdjustment.aggregate({
      where: { tenantId, examMarkId: { in: semMarks.map((m) => m.id) }, kind: 'GRACE', cancelledAt: null },
      _sum: { marksAdded: true },
    });
    if (Number(semGrace._sum?.marksAdded || 0) + add > maxPerSem) {
      throw new BadRequestException(`Semester grace total would exceed ${maxPerSem}.`);
    }

    const oldObtained = Number(mark.marksObtained);
    const maxM = Number(mark.maxMarks || mark.schedule?.maxMarks || 100);
    const passM = Number(mark.schedule?.passMarks || Math.ceil(maxM * 0.35));

    if (onlyToPass && oldObtained >= passM) {
      throw new BadRequestException('Grace marks can only be applied to lift a failing score to the pass mark.');
    }

    const newObtained = Math.min(maxM, onlyToPass ? Math.min(passM, oldObtained + add) : oldObtained + add);
    const rules = rulesFromRegulation(reg);
    const res = computeSubjectResult({
      externalObtained: newObtained,
      externalMax: maxM,
      isAbsent: false,
      internalPct: null,
      rules,
    });
    const grade = res.passed ? (res.totalPct >= 90 ? 'O' : res.totalPct >= 80 ? 'A+' : res.totalPct >= 70 ? 'A' : res.totalPct >= 60 ? 'B+' : res.totalPct >= 50 ? 'B' : 'C') : 'F';

    const [adj, updatedMark] = await this.prisma.$transaction([
      this.prisma.examMarkAdjustment.create({
        data: {
          tenantId,
          kind: 'GRACE',
          examMarkId: mark.id,
          scheduleId: mark.scheduleId,
          marksAdded: newObtained - oldObtained,
          reason,
          approvedBy: user?.id || user?.userId || user?.sub || null,
        },
      }),
      this.prisma.examMark.update({
        where: { id: mark.id },
        data: {
          marksObtained: newObtained,
          grade,
          remarks: `Grace +${(newObtained - oldObtained).toFixed(2)} (${reason})`,
        },
      }),
    ]);

    await this.auditService?.log({
      tenantId,
      module: 'Examinations',
      subModule: 'Grace Marks',
      action: 'UPDATE',
      recordId: mark.id,
      oldValue: { marksObtained: oldObtained, grade: mark.grade },
      newValue: { marksObtained: newObtained, grade, reason },
      performedBy: user?.email || user?.name || 'Exam Cell',
    });

    return { adjustment: adj, mark: updatedMark, passed: res.passed, failReason: res.failReason || null };
  }

  async applyModeration(
    tenantId: string,
    dto: { scheduleId: string; marksAdded: number; reason: string },
    user?: any,
  ) {
    const add = Number(dto.marksAdded);
    const reason = String(dto.reason || '').trim();
    if (!dto.scheduleId || !Number.isFinite(add) || add === 0 || !reason) {
      throw new BadRequestException('scheduleId, non-zero marksAdded, and reason are required.');
    }

    const schedule = await this.prisma.examSchedule.findFirst({
      where: { id: dto.scheduleId, tenantId },
      include: { exam: true },
    });
    if (!schedule) throw new NotFoundException('Exam schedule not found.');

    const marks = await this.prisma.examMark.findMany({
      where: { tenantId, scheduleId: schedule.id, isAbsent: false },
    });

    let updated = 0;
    await this.prisma.$transaction(async (tx) => {
      await tx.examMarkAdjustment.create({
        data: {
          tenantId,
          kind: 'MODERATION',
          scheduleId: schedule.id,
          marksAdded: add,
          reason,
          approvedBy: user?.id || user?.userId || user?.sub || null,
        },
      });
      for (const m of marks) {
        const maxM = Number(m.maxMarks || schedule.maxMarks || 100);
        const nextVal = Math.min(maxM, Math.max(0, Number(m.marksObtained) + add));
        await tx.examMark.update({
          where: { id: m.id },
          data: { marksObtained: nextVal, remarks: `Moderation ${add > 0 ? '+' : ''}${add}: ${reason}` },
        });
        updated++;
      }
    });

    await this.auditService?.log({
      tenantId,
      module: 'Examinations',
      subModule: 'Moderation',
      action: 'UPDATE',
      recordId: schedule.id,
      newValue: { marksAdded: add, updatedCount: updated, reason },
      performedBy: user?.email || user?.name || 'Exam Cell',
    });

    return { updated };
  }

  // ==========================================
  // 3. MALPRACTICE CASES
  // ==========================================
  async listMalpracticeCases(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();
    if (query.studentId) where.studentId = query.studentId;
    const rows = await this.prisma.malpracticeCase.findMany({
      where,
      orderBy: { reportedAt: 'desc' },
    });
    const studentIds = Array.from(new Set(rows.map((r) => r.studentId)));
    const scheduleIds = Array.from(new Set(rows.map((r) => r.scheduleId)));
    const [students, schedules] = await Promise.all([
      studentIds.length
        ? this.prisma.studentProfile.findMany({
            where: { id: { in: studentIds } },
            select: { id: true, rollNumber: true, firstName: true, lastName: true },
          })
        : [],
      scheduleIds.length
        ? this.prisma.examSchedule.findMany({
            where: { id: { in: scheduleIds } },
            include: { subject: { select: { code: true, name: true } }, exam: { select: { title: true } } },
          })
        : [],
    ]);
    const sMap = new Map<string, any>(students.map((s) => [s.id, s] as [string, any]));
    const schMap = new Map<string, any>(schedules.map((s) => [s.id, s] as [string, any]));
    return rows.map((r) => ({ ...r, student: sMap.get(r.studentId) || null, schedule: schMap.get(r.scheduleId) || null }));
  }

  async reportMalpractice(tenantId: string, dto: any, user?: any) {
    if (!dto.studentId || !dto.scheduleId || !dto.category || !String(dto.description || '').trim()) {
      throw new BadRequestException('studentId, scheduleId, category, and description are required.');
    }
    const created = await this.prisma.malpracticeCase.create({
      data: {
        tenantId,
        studentId: dto.studentId,
        scheduleId: dto.scheduleId,
        reportedBy: user?.id || user?.userId || user?.sub || null,
        category: String(dto.category).toUpperCase(),
        description: String(dto.description).trim(),
        evidenceFileIds: Array.isArray(dto.evidenceFileIds) ? dto.evidenceFileIds : undefined,
        status: 'REPORTED',
      },
    });

    const student = await this.prisma.studentProfile.findFirst({
      where: { id: dto.studentId, tenantId },
      select: { userId: true },
    });
    if (student?.userId) {
      await this.prisma.notification.create({
        data: {
          tenantId,
          userId: student.userId,
          title: 'Malpractice Case Reported',
          message: `An examination malpractice case (${created.category}) has been reported and your subject result is withheld pending review.`,
          type: 'warning',
        },
      });
    }
    return created;
  }

  async decideMalpractice(tenantId: string, id: string, dto: any, user?: any) {
    const existing = await this.prisma.malpracticeCase.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Malpractice case not found.');

    const decision = String(dto.decision || '').toUpperCase();
    if (!['WARNING', 'CANCEL_SUBJECT', 'CANCEL_ALL_SUBJECTS', 'DEBAR', 'NO_ACTION'].includes(decision)) {
      throw new BadRequestException('Invalid malpractice decision.');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.malpracticeCase.update({
        where: { id },
        data: {
          decision,
          debarSemesters: decision === 'DEBAR' ? Number(dto.debarSemesters || 1) : null,
          decisionNotes: dto.decisionNotes ? String(dto.decisionNotes).trim() : null,
          hearingAt: dto.hearingAt ? new Date(dto.hearingAt) : existing.hearingAt,
          decidedBy: user?.id || user?.userId || user?.sub || null,
          decidedAt: new Date(),
          status: 'DECIDED',
        },
      });

      const schedule = await tx.examSchedule.findFirst({
        where: { id: existing.scheduleId, tenantId },
        include: { subject: true, exam: true },
      });

      if ((decision === 'CANCEL_SUBJECT' || decision === 'CANCEL_ALL_SUBJECTS') && schedule) {
        await tx.examMark.upsert({
          where: { scheduleId_studentId: { scheduleId: schedule.id, studentId: existing.studentId } },
          update: { marksObtained: 0, grade: 'F', remarks: `Cancelled due to malpractice (${decision})` },
          create: {
            tenantId,
            scheduleId: schedule.id,
            studentId: existing.studentId,
            marksObtained: 0,
            maxMarks: schedule.maxMarks,
            grade: 'F',
            remarks: `Cancelled due to malpractice (${decision})`,
          },
        });
        const existingBacklog = await tx.examBacklog.findFirst({
          where: {
            tenantId,
            studentId: existing.studentId,
            subjectId: schedule.subjectId,
            semester: Number(schedule.subject?.semester || 1),
          },
        });
        if (!existingBacklog) {
          await tx.examBacklog.create({
            data: {
              tenantId,
              studentId: existing.studentId,
              subjectId: schedule.subjectId,
              examId: schedule.examId || null,
              semester: Number(schedule.subject?.semester || 1),
              attempt: 1,
              status: 'Pending',
              remarks: `Malpractice (${decision})`,
            },
          });
        }
      }
      return { row, schedule };
    });

    const student = await this.prisma.studentProfile.findFirst({
      where: { id: existing.studentId, tenantId },
      select: { userId: true },
    });
    if (student?.userId) {
      const DECISION_LABELS: Record<string, string> = {
        WARNING: 'Warning issued',
        CANCEL_SUBJECT: 'Subject exam cancelled',
        CANCEL_ALL_SUBJECTS: 'All subjects in this exam cancelled',
        DEBAR: 'Debarred from examinations',
        NO_ACTION: 'No action taken (cleared)',
      };
      const subjLabel = updated.schedule?.subject
        ? `${updated.schedule.subject.code} (${updated.schedule.subject.name})`
        : 'the exam subject';
      const examLabel = updated.schedule?.exam?.title ? ` for ${updated.schedule.exam.title}` : '';
      const decisionLabel = DECISION_LABELS[decision] || decision;
      await this.prisma.notification.create({
        data: {
          tenantId,
          userId: student.userId,
          title: 'Malpractice Case Decision',
          message: `Your malpractice case for ${subjLabel}${examLabel} has been decided: ${decisionLabel}.`,
          type: 'warning',
        },
      });
    }

    await this.auditService?.log({
      tenantId,
      module: 'Examinations',
      subModule: 'Malpractice',
      action: 'UPDATE',
      recordId: id,
      oldValue: { status: existing.status },
      newValue: { status: 'DECIDED', decision, decisionNotes: updated.row.decisionNotes },
      performedBy: user?.email || user?.name || 'Exam Cell',
    });

    return updated.row;
  }
}
