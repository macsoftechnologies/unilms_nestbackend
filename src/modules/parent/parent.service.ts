import { Injectable, NotFoundException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { getStudentCurrentSubjects } from '../../common/helpers/student-subjects.helper';
import { computeStudentCgpaAndBacklogs } from '../../common/helpers/student-academics.helper';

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
    const rec = await this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:acad_rules` } }).catch(() => null);
    const v = Number((rec?.value as any)?.attendanceThresholdPct);
    return Number.isFinite(v) && v >= 1 && v <= 100 ? v : 75;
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

    // Derive calculated aggregates
    const totalPeriodAtt = (student.periodAttendances || []).length;
    const totalDailyAtt = (student.attendanceRecords || []).length;
    const totalSessions = totalPeriodAtt + totalDailyAtt;

    const presentPeriod = (student.periodAttendances || []).filter((a: any) => a.status.toUpperCase() === 'PRESENT').length;
    const presentDaily = (student.attendanceRecords || []).filter((a: any) => a.status.toUpperCase() === 'PRESENT').length;
    const presentCount = presentPeriod + presentDaily;

    // No classes recorded yet → no percentage (never a made-up 100%).
    const attendancePct = totalSessions > 0 ? Math.round((presentCount / totalSessions) * 100) : null;
    const attendanceThresholdPct = await this.getAttendanceThreshold(tenantId);

    const totalMarksScored = (student.examMarks || []).reduce((sum: number, m: any) => sum + (Number(m.marksObtained) || 0), 0);
    const maxPossible = (student.examMarks || []).reduce((sum: number, m: any) => sum + (Number(m.maxMarks) || 100), 0);
    const academicPct = maxPossible > 0 ? Math.round((totalMarksScored / maxPossible) * 100) : 85;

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
        academicPct,
        feePending: totalDue,
        activeRemarks: (student.parentRemarks || []).length,
      },
      recentAttendance: [
        ...(student.attendanceRecords || []).map((r: any) => ({
          id: r.id,
          date: r.date,
          status: r.status,
          subject: r.subject?.name || 'Core Curriculum',
          markedBy: r.markedBy || 'Faculty',
        })),
        ...(student.periodAttendances || []).map((p: any) => ({
          id: p.id,
          date: p.createdAt,
          status: p.status,
          subject: p.session?.subject?.name || 'Academic Lecture',
          markedBy: 'Faculty',
        })),
      ].slice(0, 10),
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
      facultyName: r.staff ? `${r.staff.firstName} ${r.staff.lastName || ''}`.trim() : 'Proctor Faculty',
      facultyPhone: r.staff?.phone || '+91 98765 43210',
    }));
  }

  async createRemark(tenantId: string, dto: any) {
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

    const dailyRecords = student.attendanceRecords || [];
    const periodRecords = student.periodAttendances || [];

    const totalSessions = dailyRecords.length + periodRecords.length;
    const presentCount =
      dailyRecords.filter((r) => r.status.toUpperCase() === 'PRESENT').length +
      periodRecords.filter((r) => r.status.toUpperCase() === 'PRESENT').length;
    const absentCount =
      dailyRecords.filter((r) => r.status.toUpperCase() === 'ABSENT').length +
      periodRecords.filter((r) => r.status.toUpperCase() === 'ABSENT').length;
    const lateCount =
      dailyRecords.filter((r) => r.status.toUpperCase() === 'LATE').length +
      periodRecords.filter((r) => r.status.toUpperCase() === 'LATE').length;

    const rate = totalSessions > 0 ? Math.round((presentCount / totalSessions) * 100) : 0;
    const threshold = await this.getAttendanceThreshold(tenantId);

    const records = [
      ...dailyRecords.map((r) => ({
        id: r.id,
        date: r.date.toISOString().split('T')[0],
        courseName: r.subject?.name || 'Core Curriculum',
        courseCode: r.subject?.code || 'GEN',
        topic: r.remarks || 'Classroom Lecture & Lab Session',
        status: r.status,
        markedBy: r.staff ? `${r.staff.firstName} ${r.staff.lastName || ''}`.trim() : (r.markedBy || 'Faculty'),
      })),
      ...periodRecords.map((p) => ({
        id: p.id,
        date: p.createdAt.toISOString().split('T')[0],
        courseName: p.session?.subject?.name || 'Subject Session',
        courseCode: p.session?.subject?.code || 'LEC',
        topic: p.remarks || 'Period Roll-Call',
        status: p.status,
        markedBy: 'Faculty',
      })),
    ];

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
        attendanceThresholdPct: threshold,
        shortageStatus: totalSessions === 0 ? 'NO_DATA' : rate >= threshold ? 'ELIGIBLE' : 'SHORTAGE',
      },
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
      invoices: invoices.map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        title: inv.title || 'Tuition & Academic Semester Fees',
        academicYear: inv.academicYear || '2026-2027',
        semester: inv.semester || 'Semester 1',
        totalAmount: Number(inv.totalAmount),
        paidAmount: Number(inv.paidAmount),
        balanceAmount: Number(inv.balanceAmount),
        dueDate: inv.dueDate,
        status: inv.status,
        payments: inv.payments,
      })),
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
    const invoice = await this.prisma.studentInvoice.findFirst({
      where: { id: invoiceId, studentId, tenantId },
    });

    if (!invoice) throw new NotFoundException('Fee invoice not found');

    const paymentAmount = Number(dto.amount || invoice.balanceAmount);
    const rcptNum = `RCP-PAR-2026-${Date.now().toString().slice(-5)}`;
    const txRef = dto.transactionRef || `UPI-PAR-${Date.now()}`;

    const [payment, updatedInv] = await this.prisma.$transaction([
      this.prisma.feePayment.create({
        data: {
          tenant: { connect: { id: tenantId } },
          invoice: { connect: { id: invoiceId } },
          receiptNumber: rcptNum,
          amountPaid: paymentAmount,
          paymentMode: dto.paymentMode || 'UPI',
          transactionRef: txRef,
        },
      }),
      this.prisma.studentInvoice.update({
        where: { id: invoiceId },
        data: {
          paidAmount: Number(invoice.paidAmount) + paymentAmount,
          balanceAmount: Math.max(0, Number(invoice.balanceAmount) - paymentAmount),
          status: Number(invoice.balanceAmount) - paymentAmount <= 0 ? 'PAID' : 'PARTIAL',
        },
      }),
    ]);

    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Parent Fee Payments',
      action: 'CREATE',
      recordId: payment.id,
      recordLabel: `Parent Receipt ${rcptNum}: ₹${paymentAmount} for Inv ${invoice.invoiceNumber}`,
      fieldChanged: 'status',
      oldValue: invoice.status,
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
    const { cgpa, totalCredits, activeBacklogs, setupIssues, latestResults } =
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
      cgpa,
      sgpa: cgpa,
      totalCreditsEarned: totalCredits,
      backlogsCount: activeBacklogs,
      setupIssues,
      examinationResults: examResults,
      continuousAssessments: (student.continuousAssessmentMarks || []).map((ca) => ({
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
        const status = sub?.status === 'GRADED' || mark ? 'GRADED' : sub ? (sub.isLate ? 'LATE' : 'SUBMITTED') : 'PENDING';
        return {
          id: a.id,
          title: a.name,
          description: a.description || null,
          courseName: a.subject?.name || 'Subject',
          courseCode: a.subject?.code || 'SUB',
          dueDate: a.dueAt || a.assessmentDate,
          dueAt: a.dueAt || a.assessmentDate,
          submissionType: a.submissionType,
          maxScore: Number(a.maxMarks) || 50,
          weightage: Number(a.weightage) || 20,
          submissionStatus: status,
          score: sub?.score !== null && sub?.score !== undefined ? Number(sub.score) : mark ? Number(mark.score) : null,
          remarks: sub?.feedback || mark?.remarks || null,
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
