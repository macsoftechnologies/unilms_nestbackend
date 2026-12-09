import { BadRequestException, Injectable, NotFoundException, ForbiddenException, Optional } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { getStaffSectionScope } from '../../common/helpers/staff-section-scope.helper';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getStudentCurrentSubjects } from '../../common/helpers/student-subjects.helper';
import { computeStudentCgpaAndBacklogs } from '../../common/helpers/student-academics.helper';
import { getAttendanceRules, getStudentAttendance, getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { canStudentViewQuizResults } from '../../common/helpers/assessment-quiz.helper';

@Injectable()
export class ParentService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) { }

  async getChildren(tenantId: string, query?: { email?: string; phone?: string }, currentUser?: any) {
    const where: any = { tenantId };

    // Ward scoping: strictly restrict by caller role
    const role = (currentUser?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'PARENT') {
      where.OR = this.parentMatch(currentUser);
    } else if (role === 'STUDENT') {
      where.studentId = currentUser.studentId || '__NONE__';
    } else if (role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN') {
      if (query?.email) where.email = query.email;
      if (query?.phone) where.phone = query.phone;
    } else {
      throw new ForbiddenException('Access denied to parent ward directory.');
    }

    const parents = await this.prisma.parentProfile.findMany({
      where,
      include: {
        student: {
          include: {
            program: true,
            cohort: true,
            section: true,
          },
        },
      },
    });

    return parents;
  }

  /**
   * Parent profiles that belong to the signed-in parent: linked user account first, else the
   * account email. Never an empty condition (an undefined email would match every parent).
   */
  private parentMatch(currentUser: any): any[] {
    const userId = currentUser?.userId || currentUser?.id || currentUser?.sub;
    const email = String(currentUser?.email || '').trim().toLowerCase();
    const or: any[] = [];
    if (userId) or.push({ userId });
    if (email) or.push({ email: { equals: email, mode: 'insensitive' } });
    if (!or.length) or.push({ id: '00000000-0000-0000-0000-000000000000' });
    return or;
  }

  /** College attendance threshold (setting `acad_rules`), 75% when not set. */
  private async getAttendanceThreshold(tenantId: string): Promise<number> {
    const rules = await getAttendanceRules(this.prisma, tenantId);
    return rules.attendanceThresholdPct;
  }

  private async verifyWardAccess(tenantId: string, studentId: string, currentUser?: any) {
    if (!currentUser) return;
    const role = (currentUser?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'STUDENT') {
      if (currentUser?.studentId && currentUser.studentId !== studentId) {
        throw new ForbiddenException('IDOR violation: access denied. Students may only view their own records.');
      }
    } else if (role === 'PARENT') {
      const isLinkedWard = await this.prisma.parentProfile.findFirst({
        where: {
          tenantId,
          studentId,
          OR: this.parentMatch(currentUser),
        },
      });
      if (!isLinkedWard) {
        throw new ForbiddenException(
          'IDOR violation: access denied. The requested student is not a registered ward of your parent account.'
        );
      }
    }
  }

  async getStudentOverview(tenantId: string, studentId: string, currentUser?: any) {
    await this.verifyWardAccess(tenantId, studentId, currentUser);

    const student: any = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: {
        user: true,
        program: true,
        cohort: true,
        section: true,
        periodAttendances: {
          include: {
            session: {
              include: { subject: true },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
        attendanceRecords: {
          include: { subject: true },
          orderBy: { date: 'desc' },
          take: 20,
        },
        examMarks: {
          include: {
            schedule: {
              include: { exam: true, subject: true },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
        invoices: {
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
        parentRemarks: {
          include: { staff: true },
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
      },
    });

    if (!student) {
      throw new NotFoundException(`Student #${studentId} not found.`);
    }

    const attSummary = await getStudentAttendance(this.prisma, tenantId, studentId, { allowNoActiveYear: true });
    // No classes recorded yet -> no percentage (never a made-up 100%).
    const attendancePct = attSummary.overall.classesHeld > 0 ? attSummary.overall.percentage : null;
    const attendanceThresholdPct = attSummary.rules.attendanceThresholdPct;

    const totalMarksScored = (student.examMarks || []).reduce((sum: number, m: any) => sum + (Number(m.marksObtained) || 0), 0);
    const maxPossible = (student.examMarks || []).reduce((sum: number, m: any) => sum + (Number(m.maxMarks) || 100), 0);
    const academicPct = maxPossible > 0 ? Math.round((totalMarksScored / maxPossible) * 100) : null;

    const totalDue = (student.invoices || [])
      .filter((inv: any) => inv.status !== 'PAID')
      .reduce((sum: number, inv: any) => sum + (Number(inv.balanceAmount || inv.amountDue || 0)), 0);

    return {
      student: {
        id: student.id,
        rollNumber: student.rollNumber,
        name: student.user ? student.user.name : `${student.firstName} ${student.lastName || ''}`.trim(),
        program: student.program?.name || 'Not set',
        cohort: student.cohort?.name || 'Not set',
        section: student.section?.name || 'Not set',
      },
      metrics: {
        attendancePct,
        attendanceThresholdPct,
        attendanceSetupIssue: attSummary.setupIssue,
        academicPct,
        feePending: totalDue,
        activeRemarks: (student.parentRemarks || []).length,
      },
      recentAttendance: (student.periodAttendances || [])
        .map((p: any) => ({
          id: p.id,
          date: p.createdAt,
          status: p.status,
          subject: p.session?.subject?.name || 'Academic Lecture',
          markedBy: 'Faculty',
        }))
        .slice(0, 10),
      recentMarks: student.examMarks,
      feeInvoices: student.invoices,
      remarks: (student.parentRemarks || []).map((r: any) => ({
        id: r.id,
        category: r.category,
        remark: r.remark,
        isRead: r.isRead,
        createdAt: r.createdAt,
        facultyName: r.staff ? `${r.staff.firstName} ${r.staff.lastName || ''}`.trim() : 'Proctor Faculty',
      })),
    };
  }

  async getRemarks(tenantId: string, studentId: string, currentUser?: any) {
    await this.verifyWardAccess(tenantId, studentId, currentUser);

    const remarks = await this.prisma.parentRemark.findMany({
      where: { tenantId, studentId },
      include: { staff: true },
      orderBy: { createdAt: 'desc' },
    });

    return remarks.map((r) => ({
      id: r.id,
      category: r.category,
      remark: r.remark,
      isRead: r.isRead,
      createdAt: r.createdAt,
      facultyName: r.staff ? `${r.staff.firstName} ${r.staff.lastName || ''}`.trim() : '—',
      facultyPhone: r.staff?.phone || null,
    }));
  }

  /**
   * A class teacher (own section), HOD (own department) or admin writes a remark for a
   * student's parents. The parents get an in-app notice.
   */
  async addRemarkForStudent(tenantId: string, studentId: string, dto: any, user: any) {
    const remark = String(dto?.remark || '').trim();
    if (remark.length < 3) throw new BadRequestException('Write the remark (at least 3 characters).');
    const category = String(dto?.category || 'ACADEMIC').toUpperCase();
    if (!['ACADEMIC', 'ATTENDANCE', 'DISCIPLINE', 'COMMENDATION'].includes(category)) {
      throw new BadRequestException('Category must be Academic, Attendance, Discipline or Commendation.');
    }
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: { id: true, sectionId: true, firstName: true, lastName: true },
    });
    if (!student) throw new NotFoundException('Student not found.');
    const scope = await getStaffSectionScope(this.prisma, tenantId, user);
    if (!scope.unrestricted && (!student.sectionId || !scope.correctSectionIds.has(student.sectionId))) {
      throw new ForbiddenException('Only the class teacher of this section or the HOD can write remarks for parents.');
    }
    const userId = user?.id || user?.userId || user?.sub;
    const staff = userId
      ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } })
      : null;
    if (!staff) throw new BadRequestException('Your account has no staff profile, so remarks cannot be signed.');

    const created = await this.createRemark(tenantId, { studentId: student.id, staffId: staff.id, category, remark: remark.slice(0, 2000) });

    const parents = await this.prisma.parentProfile.findMany({
      where: { tenantId, studentId: student.id, userId: { not: null } },
      select: { userId: true },
    });
    const parentUserIds = Array.from(new Set(parents.map((p) => p.userId).filter(Boolean))) as string[];
    if (parentUserIds.length) {
      await this.prisma.notification
        .createMany({
          data: parentUserIds.map((uid) => ({
            tenantId,
            userId: uid,
            title: 'New remark from college',
            message: `${category.charAt(0) + category.slice(1).toLowerCase()} remark for ${`${student.firstName} ${student.lastName || ''}`.trim()}.`,
            type: 'info',
          })),
        })
        .catch(() => null);
    }
    return created;
  }

  async createRemark(tenantId: string, dto: any) {
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['staffProfile', dto.staffId, 'Staff member'], ['studentProfile', dto.studentId, 'Student']]);
    const created = await this.prisma.parentRemark.create({
      data: {
        tenant: { connect: { id: tenantId } },
        student: { connect: { id: dto.studentId } },
        staff: { connect: { id: dto.staffId } },
        category: dto.category || 'COMMENDATION',
        remark: dto.remark,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Parent Portal',
      subModule: 'Faculty Remarks',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Parent Remark (${created.category}) for student ${dto.studentId}`,
    });
    return created;
  }

  async getAttendance(tenantId: string, studentId: string, month?: string, currentUser?: any) {
    await this.verifyWardAccess(tenantId, studentId, currentUser);
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: {
        cohort: true,
        section: true,
        program: true,
        periodAttendances: {
          include: {
            session: {
              include: { subject: true },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
        attendanceRecords: {
          include: { subject: true, staff: true },
          orderBy: { date: 'desc' },
        },
      },
    });

    if (!student) throw new NotFoundException('Student not found');

    const periodRecords = student.periodAttendances || [];
    const attSummary = await getStudentAttendance(this.prisma, tenantId, studentId, { allowNoActiveYear: true });

    const totalSessions = attSummary.overall.classesHeld;
    const presentCount = attSummary.overall.present;
    const absentCount = attSummary.overall.absent;
    const lateCount = periodRecords.filter((r) => String(r.status).toUpperCase() === 'LATE').length;
    const onDutyCount = periodRecords.filter((r) => String(r.status).toUpperCase() === 'ON_DUTY').length;
    const onLeaveCount = periodRecords.filter((r) => String(r.status).toUpperCase() === 'ON_LEAVE').length;

    const rate = attSummary.overall.percentage;
    const threshold = attSummary.rules.attendanceThresholdPct;

    const records = periodRecords.map((p) => ({
      id: p.id,
      date: (p.session?.sessionDate || p.createdAt).toISOString().split('T')[0],
      courseName: p.session?.subject?.name || 'Subject Session',
      courseCode: p.session?.subject?.code || 'LEC',
      topic: p.session?.topicTaught || p.remarks || 'Period Roll-Call',
      status: p.status,
      markedBy: 'Faculty',
    }));

    return {
      student: {
        id: student.id,
        name: `${student.firstName} ${student.lastName || ''}`.trim(),
        rollNumber: student.rollNumber,
        program: student.program?.name || 'Not set',
        cohort: student.cohort?.name || 'Not set',
        enrolledAt: student.createdAt,
      },
      summary: {
        attendanceRate: rate,
        totalSessions,
        presentCount,
        absentCount,
        lateCount,
        onDutyCount,
        onLeaveCount,
        attendanceThresholdPct: threshold,
        shortageStatus: totalSessions === 0 ? 'NO_DATA' : attSummary.overall.shortage ? 'SHORTAGE' : 'ELIGIBLE',
        setupIssue: attSummary.setupIssue,
      },
      setupIssue: attSummary.setupIssue,
      subjects: attSummary.subjects,
      rules: attSummary.rules,
      records,
    };
  }

  async getFees(tenantId: string, studentId: string, currentUser?: any) {
    await this.verifyWardAccess(tenantId, studentId, currentUser);
    const [invoices, bankAccounts] = await Promise.all([
      this.prisma.studentInvoice.findMany({
        where: { tenantId, studentId },
        include: { payments: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.bankAccount.findMany({
        where: { tenantId, isActive: true, accountType: { equals: 'Bank', mode: 'insensitive' } },
        select: { id: true, accountName: true, accountNumber: true, ifscCode: true, branch: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    let totalBilled = 0;
    let totalPaid = 0;
    let totalBalance = 0;

    invoices.forEach((inv) => {
      totalBilled += Number(inv.totalAmount || 0);
      totalPaid += Number(inv.paidAmount || 0);
      totalBalance += Number(inv.balanceAmount || 0);
    });

    return {
      summary: {
        totalBilled,
        totalPaid,
        totalBalance,
        status: totalBalance <= 0 ? 'CLEARED' : 'PENDING_DUES',
      },
      paymentInstructions: {
        message: 'Pay at the accounts office or transfer to the institutional bank account below and collect your receipt from the accounts desk.',
        bankAccounts,
      },
      invoices: await (async () => {
        const activeYear = await getActiveAcademicYear(this.prisma, tenantId, true);
        return invoices.map((inv) => ({
          id: inv.id,
          invoiceNumber: inv.invoiceNumber,
          title: inv.title || 'Tuition & Academic Semester Fees',
          academicYear: inv.academicYear || activeYear?.name || '',
        semester: inv.semester || 'Semester 1',
        totalAmount: Number(inv.totalAmount),
        paidAmount: Number(inv.paidAmount),
        balanceAmount: Number(inv.balanceAmount),
        dueDate: inv.dueDate,
        status: inv.status,
        payments: inv.payments,
      }));
      })(),
    };
  }

  async payFee(tenantId: string, studentId: string, invoiceIdOrDto: any, dtoOrUser?: any, currentUser?: any) {
    const invoiceId = typeof invoiceIdOrDto === 'string' ? invoiceIdOrDto : (invoiceIdOrDto?.invoiceId || '');
    const dto = typeof invoiceIdOrDto === 'object' ? invoiceIdOrDto : (dtoOrUser || {});
    const effectiveUser = typeof invoiceIdOrDto === 'object' ? dtoOrUser : currentUser;

    const callerRole = String(effectiveUser?.baseRole || effectiveUser?.role || '').toUpperCase();
    if (callerRole === 'STUDENT' || callerRole === 'PARENT') {
      throw new ForbiddenException('Students and parents cannot mark fees as paid. Please pay at the accounts office.');
    }

    await this.verifyWardAccess(tenantId, studentId, effectiveUser);

    const rcptNum = `RCP-PAR-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const txRef = dto.transactionRef || `UPI-PAR-${Date.now()}-${randomBytes(2).toString('hex').toUpperCase()}`;

    const { payment, updatedInv, oldStatus, paymentAmount } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM student_invoices WHERE id = ${invoiceId}::uuid AND "tenantId" = ${tenantId}::uuid FOR UPDATE`;

      const invoice = await tx.studentInvoice.findFirst({
        where: { id: invoiceId, studentId, tenantId },
      });

      if (!invoice) throw new NotFoundException('Fee invoice not found');

      const currentBalance = Number(invoice.balanceAmount);
      if (invoice.status === 'PAID' || currentBalance <= 0) {
        throw new BadRequestException('This invoice is already fully paid.');
      }

      const amount = dto.amount !== undefined ? Number(dto.amount) : currentBalance;
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new BadRequestException('Payment amount must be a positive number.');
      }
      if (amount > currentBalance + 0.01) {
        throw new BadRequestException(`Payment amount (₹${amount}) exceeds remaining balance (₹${currentBalance}).`);
      }

      const newBalance = Math.max(0, currentBalance - amount);
      const createdPayment = await tx.feePayment.create({
        data: {
          tenant: { connect: { id: tenantId } },
          invoice: { connect: { id: invoiceId } },
          receiptNumber: rcptNum,
          amountPaid: amount,
          paymentMode: dto.paymentMode || 'UPI',
          transactionRef: txRef,
        },
      });

      const updated = await tx.studentInvoice.update({
        where: { id: invoiceId },
        data: {
          paidAmount: Number(invoice.paidAmount) + amount,
          balanceAmount: newBalance,
          status: newBalance <= 0.01 ? 'PAID' : 'PARTIAL',
        },
      });

      return {
        payment: createdPayment,
        updatedInv: updated,
        oldStatus: invoice.status,
        paymentAmount: amount,
      };
    });

    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Parent Fee Payments',
      action: 'CREATE',
      recordId: payment.id,
      recordLabel: `Parent Receipt ${rcptNum}: ₹${paymentAmount} for Inv ${updatedInv.invoiceNumber}`,
      fieldChanged: 'status',
      oldValue: oldStatus,
      newValue: updatedInv.status,
      performedBy: effectiveUser?.email,
    });

    return {
      success: true,
      receiptNumber: rcptNum,
      transactionRef: txRef,
      amountPaid: paymentAmount,
      invoice: updatedInv,
    };
  }

  async getMarks(tenantId: string, studentId: string, semester?: string, currentUser?: any) {
    await this.verifyWardAccess(tenantId, studentId, currentUser);
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: {
        examMarks: {
          include: {
            schedule: {
              include: { exam: true, subject: true },
            },
          },
        },
        continuousAssessmentMarks: {
          include: {
            assessment: {
              include: { subject: true },
            },
          },
        },
        examBacklogs: true,
      },
    });

    if (!student) throw new NotFoundException('Student not found');

    // Use shared CGPA & backlog computation (published exams only, latest attempt per subject, real credits & grading scale)
    const { cgpa, sgpaPending, totalCredits, activeBacklogs, setupIssues, latestResults } =
      await computeStudentCgpaAndBacklogs(this.prisma, tenantId, studentId);

    const examResults = latestResults.map((r) => ({
      id: r.subjectId,
      courseCode: r.subjectCode,
      courseName: r.subjectName,
      internalMarks: Math.round(r.marksObtained * 0.3),
      maxInternal: 30,
      externalMarks: Math.round(r.marksObtained * 0.7),
      maxExternal: 70,
      totalMarks: r.marksObtained,
      maxMarks: r.maxMarks,
      grade: r.grade,
      gradePoint: r.gradePoint,
      credits: r.credits,
      status: !r.isAbsent && r.gradePoint > 0 ? 'PASSED' : r.isAbsent ? 'ABSENT' : 'FAILED',
      examName: r.examName,
    }));

    return {
      student: {
        id: student.id,
        name: `${student.firstName} ${student.lastName || ''}`.trim(),
        rollNumber: student.rollNumber,
      },
      cgpa: sgpaPending ? null : cgpa,
      sgpa: sgpaPending ? null : cgpa,
      sgpaPending,
      totalCreditsEarned: totalCredits,
      backlogsCount: activeBacklogs,
      setupIssues,
      examinationResults: examResults,
      continuousAssessments: (student.continuousAssessmentMarks || [])
        .filter((ca) => {
          const st = String(ca.assessment?.submissionType || '').toUpperCase();
          if (st === 'CBT_QUIZ' || st === 'INTERACTIVE_VIDEO') {
            return Boolean(ca.assessment?.resultsPublished);
          }
          return true;
        })
        .map((ca) => ({
          id: ca.id,
          name: ca.assessment?.name || 'Internal Assessment',
          courseName: ca.assessment?.subject?.name || 'Subject',
          courseCode: ca.assessment?.subject?.code || 'SUB',
          score: Number(ca.score),
          maxMarks: Number(ca.assessment?.maxMarks) || 25,
          remarks: ca.remarks,
        })),
    };
  }

  async getHomework(tenantId: string, studentId: string, currentUser?: any) {
    await this.verifyWardAccess(tenantId, studentId, currentUser);
    const { student, subjects, setupIssue } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
    if (!student || setupIssue || subjects.length === 0) {
      return { assignments: [], materials: [], setupIssue };
    }

    const subjectIds = subjects.map((s) => s.id);
    const assignmentScope: any[] = [];
    if (student.sectionId) assignmentScope.push({ sectionId: student.sectionId });
    if (student.cohortId) assignmentScope.push({ sectionId: null, cohortId: student.cohortId });

    const materialScope: any[] = [{ sectionId: null, cohortId: null }];
    if (student.cohortId) materialScope.push({ sectionId: null, cohortId: student.cohortId });
    if (student.sectionId) materialScope.push({ sectionId: student.sectionId });

    const [assessments, materials, marks, submissions] = await Promise.all([
      assignmentScope.length > 0
        ? this.prisma.continuousAssessment.findMany({
            where: {
              tenantId,
              kind: 'ASSIGNMENT',
              status: 'ACTIVE',
              subjectId: { in: subjectIds },
              OR: assignmentScope,
            },
            include: { subject: true },
            orderBy: [{ dueAt: 'asc' }, { assessmentDate: 'desc' }],
          })
        : Promise.resolve([]),
      this.prisma.studyMaterial.findMany({
        where: {
          tenantId,
          status: { equals: 'active', mode: 'insensitive' },
          subjectId: { in: subjectIds },
          OR: materialScope,
        },
        include: {
          subject: true,
          file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.continuousAssessmentMark.findMany({
        where: { tenantId, studentId },
      }),
      this.prisma.assignmentSubmission.findMany({
        where: { tenantId, studentId },
        include: { file: { select: { id: true, originalName: true } } },
      }),
    ]);

    const marksMap = new Map(marks.map((m) => [m.assessmentId, m]));
    const subMap = new Map(submissions.map((s) => [s.assessmentId, s]));

    return {
      assignments: assessments.map((a) => {
        const sub = subMap.get(a.id);
        const mark = marksMap.get(a.id);
        const isQuizOrVideo =
          a.submissionType === 'CBT_QUIZ' || a.submissionType === 'INTERACTIVE_VIDEO';
        const canSeeScore = canStudentViewQuizResults(a, sub?.status) || (!isQuizOrVideo && Boolean(mark));
        const hasRealSubmission = Boolean(sub && sub.status !== 'IN_PROGRESS');
        const status = canSeeScore
          ? 'GRADED'
          : hasRealSubmission
            ? sub!.isLate
              ? 'LATE'
              : 'SUBMITTED'
            : !isQuizOrVideo && mark
              ? 'GRADED'
              : 'PENDING';
        return {
          id: a.id,
          title: a.name,
          description: a.description || null,
          courseName: a.subject?.name || 'Subject',
          courseCode: a.subject?.code || 'SUB',
          dueDate: a.dueAt || a.assessmentDate,
          dueAt: a.dueAt || a.assessmentDate,
          submissionType: a.submissionType,
          resultsPublished: Boolean(a.resultsPublished),
          maxScore: Number(a.maxMarks) || 50,
          weightage: Number(a.weightage) || 20,
          submissionStatus: status,
          score: canSeeScore
            ? (sub?.score !== null && sub?.score !== undefined ? Number(sub.score) : mark ? Number(mark.score) : null)
            : null,
          remarks: canSeeScore ? (sub?.feedback || mark?.remarks || null) : null,
        };
      }),
      materials: materials.map((m) => ({
        id: m.id,
        title: m.title,
        courseName: m.subject?.name || 'Subject',
        courseCode: m.subject?.code || 'SUB',
        fileId: m.file?.id || m.fileId || null,
        fileName: m.file?.originalName || m.fileName || null,
        fileUrl: m.fileUrl && !String(m.fileUrl).startsWith('https://storage.unilms.edu/') ? m.fileUrl : null,
        type: m.type || 'PDF',
        uploadedBy: m.uploadedBy || 'Faculty',
        createdAt: m.createdAt,
      })),
    };
  }

  async getTimetable(tenantId: string, studentId: string, currentUser?: any) {
    await this.verifyWardAccess(tenantId, studentId, currentUser);
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: { cohort: true, section: true },
    });

    const periods = await this.prisma.timetablePeriod.findMany({
      where: { tenantId },
      orderBy: { periodNumber: 'asc' },
    });

    const slots = await this.prisma.timetableSlot.findMany({
      where: {
        tenantId,
        ...(student?.sectionId ? { sectionId: student.sectionId } : {}),
      },
      include: {
        subject: true,
        staff: true,
        period: true,
      },
      orderBy: { day: 'asc' },
    });

    return {
      ward: {
        name: student ? `${student.firstName} ${student.lastName || ''}`.trim() : 'Ward',
        rollNumber: student?.rollNumber,
        cohort: student?.cohort?.name || 'Not set',
        section: student?.section?.name || 'Not set',
      },
      periods: periods.map((p) => ({
        id: p.id,
        name: p.name,
        periodNumber: p.periodNumber,
        startTime: p.startTime,
        endTime: p.endTime,
        isBreak: p.isBreak,
      })),
      slots: slots.map((s) => ({
        id: s.id,
        day: s.day,
        dayOfWeek: s.day,
        periodNumber: s.period?.periodNumber || 1,
        periodTime: s.period ? `${s.period.startTime} - ${s.period.endTime}` : '09:00 - 10:00',
        subjectName: s.subject?.name || 'Academic Course',
        subjectCode: s.subject?.code || 'CS',
        facultyName: s.staff ? `${s.staff.firstName} ${s.staff.lastName || ''}`.trim() : 'Course Faculty',
        roomName: s.room || 'LH-101',
      })),
    };
  }

  async getCalendar(tenantId: string, studentId: string, currentUser?: any) {
    await this.verifyWardAccess(tenantId, studentId, currentUser);
    return this.prisma.academicNotice.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }
}
