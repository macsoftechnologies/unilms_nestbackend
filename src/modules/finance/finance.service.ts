import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';

@Injectable()
export class FinanceService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // --- FEE STRUCTURES ---
  async findFeeStructures(tenantId: string) {
    return this.prisma.feeStructure.findMany({
      where: { tenantId, status: { equals: 'ACTIVE', mode: 'insensitive' } },
      orderBy: [{ semester: 'asc' }, { updatedAt: 'desc' }],
      include: {
        program: { select: { id: true, name: true, code: true, durationYears: true } },
        heads: true,
      },
    });
  }

  private extractSemesterNumber(name?: string | null, explicit?: any): number | null {
    if (explicit !== undefined && explicit !== null && explicit !== '') {
      const n = Number(explicit);
      if (Number.isInteger(n) && n >= 1) return n;
    }
    const m = String(name || '').match(/(?:Semester|Year)\s+(\d+)/i);
    return m ? Number(m[1]) : null;
  }

  private extractBatchLabel(name?: string | null, explicit?: any): string | null {
    if (explicit && String(explicit).trim()) {
      return String(explicit).trim().replace(/[–—]/g, '-');
    }
    const m = String(name || '').match(/Batch\s+(\d{4}\s*[–—-]\s*\d{4})/i);
    return m ? m[1].replace(/\s+/g, '').replace(/[–—]/g, '-') : null;
  }

  async createFeeStructure(tenantId: string, dto: {
    programId: string;
    name: string;
    academicYear: string;
    semester?: number;
    batchLabel?: string;
    totalAmount: number;
    heads?: Array<{ name: string; amount: number }>;
  }) {
    if (!dto.programId || !dto.name || !dto.academicYear || dto.totalAmount === undefined || dto.totalAmount === null) {
      throw new BadRequestException('Program, structure name, academic year, and total amount are required.');
    }
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['program', dto.programId, 'Program']]);

    const semester = this.extractSemesterNumber(dto.name, dto.semester);
    const batchLabel = this.extractBatchLabel(dto.name, dto.batchLabel);

    const candidates = await this.prisma.feeStructure.findMany({
      where: {
        tenantId,
        programId: dto.programId,
        status: { equals: 'ACTIVE', mode: 'insensitive' },
      },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    });

    const matching = semester !== null
      ? candidates.filter((c: any) => {
          const cSem = this.extractSemesterNumber(c.name, c.semester);
          if (cSem !== semester) return false;
          const cBatch = this.extractBatchLabel(c.name, c.batchLabel);
          if (batchLabel && cBatch) return cBatch === batchLabel;
          return c.academicYear === dto.academicYear;
        })
      : [];

    if (matching.length > 0) {
      const target = matching[0];
      const duplicateIds = matching.slice(1).map((d: any) => d.id);
      if (duplicateIds.length > 0) {
        await this.prisma.feeStructure.updateMany({
          where: { id: { in: duplicateIds }, tenantId },
          data: { status: 'INACTIVE' },
        });
      }
      if (dto.heads && Array.isArray(dto.heads)) {
        await this.prisma.feeHead.deleteMany({ where: { structureId: target.id } });
        await this.prisma.feeHead.createMany({
          data: dto.heads.map((h) => ({
            tenantId,
            structureId: target.id,
            name: h.name,
            amount: Number(h.amount),
          })),
        });
      }
      const updated = await this.prisma.feeStructure.update({
        where: { id: target.id },
        data: {
          name: dto.name,
          academicYear: dto.academicYear,
          semester,
          batchLabel,
          totalAmount: Number(dto.totalAmount),
          status: 'ACTIVE',
        } as any,
        include: { heads: true, program: true },
      });
      await this.auditService?.log({
        tenantId,
        module: 'Fees & Finance',
        subModule: 'Fee Structures',
        action: 'UPDATE',
        recordId: updated.id,
        recordLabel: `Fee Structure (Upsert): ${updated.name} (₹${updated.totalAmount})`,
      });
      return updated;
    }

    const created = await this.prisma.feeStructure.create({
      data: {
        tenantId,
        programId: dto.programId,
        name: dto.name,
        academicYear: dto.academicYear,
        semester,
        batchLabel,
        totalAmount: Number(dto.totalAmount),
        heads: dto.heads && Array.isArray(dto.heads)
          ? {
              create: dto.heads.map((h) => ({
                tenantId,
                name: h.name,
                amount: Number(h.amount),
              })),
            }
          : undefined,
      } as any,
      include: { heads: true, program: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Fee Structures',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Fee Structure: ${created.name} (₹${created.totalAmount})`,
    });
    return created;
  }

  async updateFeeStructure(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.feeStructure.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Fee structure not found.');

    if (dto.heads && Array.isArray(dto.heads)) {
      await this.prisma.feeHead.deleteMany({ where: { structureId: id } });
      await this.prisma.feeHead.createMany({
        data: dto.heads.map((h: any) => ({
          tenantId,
          structureId: id,
          name: h.name,
          amount: Number(h.amount),
        })),
      });
    }

    const updated = await this.prisma.feeStructure.update({
      where: { id },
      data: {
        name: dto.name || existing.name,
        academicYear: dto.academicYear || existing.academicYear,
        totalAmount: dto.totalAmount ? Number(dto.totalAmount) : existing.totalAmount,
        status: dto.status || existing.status,
      },
      include: { heads: true, program: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Fee Structures',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Fee Structure: ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'academicYear', 'totalAmount', 'status'],
    });
    return updated;
  }

  async deleteFeeStructure(tenantId: string, id: string) {
    const existing = await this.prisma.feeStructure.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Fee structure not found.');

    await this.prisma.feeStructure.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Fee Structures',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Fee Structure deleted: ${existing.name}`,
      oldValue: existing.name,
    });

    return { success: true, message: `Fee structure "${existing.name}" deleted.` };
  }

  // --- FEE TYPES CATALOG ---
  async findFeeTypes(tenantId: string) {
    let types = await this.prisma.feeType.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
    });

    if (types.length === 0) {
      const defaults = [
        { name: 'Tuition Fee', code: '1001-TUITION', applicableTo: 'All Students', glHead: '1001-TUITION-ACC', description: 'Core semester academic instructional and teaching fee.' },
        { name: 'Lab & Practical Fee', code: '1002-LAB', applicableTo: 'Engineering Students', glHead: '1002-LAB-ACC', description: 'Laboratory computing clusters, chemicals, and workshop maintenance.' },
        { name: 'Examination Fee', code: '1003-EXAM', applicableTo: 'All Exam Enrolled', glHead: '1003-EXAM-ACC', description: 'End semester answer booklets, evaluation, and question bank moderation.' },
        { name: 'Library & Digital Resources', code: '1004-LIB', applicableTo: 'All Students', glHead: '1004-LIB-ACC', description: 'IEEE, Springer subscriptions, physical library access, and repository.' },
        { name: 'Hostel & Mess Fee', code: '1005-HOSTEL', applicableTo: 'Hostellers', glHead: '1005-HOSTEL-ACC', description: 'On-campus boarding, electricity, security, and meal services.' },
        { name: 'Campus Amenities & Sports', code: '1006-SPORTS', applicableTo: 'All Students', glHead: '1006-SPORTS-ACC', description: 'Gymnasium, sports arena, medical infirmary, and wellness center.' },
      ];

      await this.prisma.feeType.createMany({
        data: defaults.map((d) => ({ ...d, tenantId })),
      });

      types = await this.prisma.feeType.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
      });
    }

    return types;
  }

  async createFeeType(tenantId: string, dto: any) {
    if (!dto.name) throw new BadRequestException('Fee type name is required.');

    const created = await this.prisma.feeType.create({
      data: {
        tenantId,
        name: dto.name,
        code: dto.code || dto.gl_head || `FEE-${Date.now().toString().slice(-4)}`,
        description: dto.description || null,
        applicableTo: dto.applicableTo || dto.applicable_to || 'All Students',
        glHead: dto.glHead || dto.gl_head || null,
        status: dto.status || 'ACTIVE',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Fee Types',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Fee Type: ${created.code} - ${created.name}`,
    });
    return created;
  }

  async updateFeeType(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.feeType.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Fee type not found.');

    const updated = await this.prisma.feeType.update({
      where: { id },
      data: {
        name: dto.name || existing.name,
        code: dto.code || existing.code,
        description: dto.description !== undefined ? dto.description : existing.description,
        applicableTo: dto.applicableTo || dto.applicable_to || existing.applicableTo,
        glHead: dto.glHead || dto.gl_head || existing.glHead,
        status: dto.status || existing.status,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Fee Types',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Fee Type: ${updated.code} - ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'code', 'applicableTo', 'glHead', 'status'],
    });
    return updated;
  }

  async deleteFeeType(tenantId: string, id: string) {
    const existing = await this.prisma.feeType.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Fee type not found.');

    await this.prisma.feeType.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Fee Types',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Fee Type deleted: ${existing.name}`,
      oldValue: existing.name,
    });

    return { success: true, message: `Fee type "${existing.name}" deleted.` };
  }

  // --- STUDENT INVOICING & DUES ---
  async findInvoices(tenantId: string, query?: { studentId?: string; status?: string; search?: string }) {
    const where: any = { tenantId };
    if (query?.studentId) where.studentId = query.studentId;
    if (query?.status && query.status.toLowerCase() !== 'all') {
      where.status = query.status.toUpperCase();
    }

    if (query?.search) {
      where.OR = [
        { invoiceNumber: { contains: query.search, mode: 'insensitive' } },
        { student: { rollNumber: { contains: query.search, mode: 'insensitive' } } },
        { student: { user: { name: { contains: query.search, mode: 'insensitive' } } } },
        { student: { firstName: { contains: query.search, mode: 'insensitive' } } },
      ];
    }

    return this.prisma.studentInvoice.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        student: {
          select: {
            id: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            user: { select: { name: true, email: true } },
            program: { select: { id: true, name: true, code: true } },
            cohort: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        },
        payments: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });
  }

  async createInvoice(tenantId: string, dto: {
    studentId: string;
    totalAmount: number;
    dueDate: string;
    invoiceNumber?: string;
    title?: string;
    academicYear?: string;
    semester?: string;
  }) {
    if (!dto.studentId || !dto.totalAmount || !dto.dueDate) {
      throw new BadRequestException('Student, total amount, and due date are required.');
    }

    let invNum = dto.invoiceNumber;
    if (!invNum) {
      invNum = await generateTenantInvoiceNumber(this.prisma, tenantId);
    }
    const total = Number(dto.totalAmount);

    const academicYear = dto.academicYear || (await getActiveAcademicYear(this.prisma, tenantId))!.name;
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['studentProfile', dto.studentId, 'Student']]);
    const created = await this.prisma.studentInvoice.create({
      data: {
        tenantId,
        studentId: dto.studentId,
        invoiceNumber: invNum,
        title: dto.title || 'Term Tuition & Academic Dues',
        academicYear,
        semester: dto.semester || 'Semester 1',
        totalAmount: total,
        paidAmount: 0,
        balanceAmount: total,
        dueDate: new Date(dto.dueDate),
        status: 'PENDING',
      },
      include: {
        student: {
          include: {
            user: { select: { name: true, email: true } },
            program: true,
            cohort: true,
            section: true,
          },
        },
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Invoices',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Invoice ${created.invoiceNumber}: ₹${total} for ${created.student?.rollNumber || dto.studentId}`,
    });
    return created;
  }

  async createBulkInvoices(tenantId: string, dto: {
    cohortId?: string;
    sectionId?: string;
    programId?: string;
    totalAmount: number;
    dueDate: string;
    title?: string;
    academicYear?: string;
    semester?: string;
  }) {
    if (!dto.totalAmount || !dto.dueDate) {
      throw new BadRequestException('Total amount and due date are required.');
    }

    const studentWhere: any = {
      tenantId,
      status: { in: ['active', 'ACTIVE', 'Active'] },
    };
    if (dto.sectionId) {
      studentWhere.sectionId = dto.sectionId;
    } else if (dto.cohortId) {
      studentWhere.cohortId = dto.cohortId;
    } else if (dto.programId) {
      studentWhere.OR = [
        { programId: dto.programId },
        { cohort: { programId: dto.programId } },
      ];
    }

    const students = await this.prisma.studentProfile.findMany({
      where: studentWhere,
    });

    if (students.length === 0) {
      return { count: 0, message: 'No enrolled students found matching target filter.' };
    }

    const academicYear = dto.academicYear || (await getActiveAcademicYear(this.prisma, tenantId))!.name;
    const created = [];
    for (const student of students) {
      const invNum = await generateTenantInvoiceNumber(this.prisma, tenantId);
      // Linked records must belong to this institution.
      await assertSameTenant(this.prisma, tenantId, [['program', dto.programId, 'Program']]);
      const inv = await this.prisma.studentInvoice.create({
        data: {
          tenantId,
          studentId: student.id,
          invoiceNumber: invNum,
          title: dto.title || 'Term Tuition & Academic Package',
          academicYear,
          semester: dto.semester || 'Semester 1',
          totalAmount: Number(dto.totalAmount),
          paidAmount: 0,
          balanceAmount: Number(dto.totalAmount),
          dueDate: new Date(dto.dueDate),
          status: 'PENDING',
        },
      });
      created.push(inv);
    }

    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Invoices',
      action: 'CREATE',
      recordId: `bulk-inv-${Date.now()}`,
      recordLabel: `Bulk invoices: ${created.length} invoice(s) issued (₹${dto.totalAmount} each, ${dto.semester || 'Semester 1'})`,
    });

    return { count: created.length, message: `Successfully issued ${created.length} invoices.` };
  }

  // --- RECORD PAYMENT & INSTANT RECEIPT ---
  async recordPayment(tenantId: string, dto: {
    invoiceId: string;
    amountPaid?: number;
    amount?: number;
    paymentMode?: string;
    transactionRef?: string;
    referenceNo?: string;
  }) {
    const rawAmount = dto.amountPaid !== undefined ? dto.amountPaid : dto.amount;
    const amount = Number(rawAmount);
    if (!dto.invoiceId || rawAmount === undefined || !Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Invoice ID and a positive payment amount are required.');
    }

    const pMode = dto.paymentMode || 'UPI';
    const isCashMode = String(pMode).toUpperCase() === 'CASH';
    const year = new Date().getFullYear();
    const rcptNum = `RCP-FEE-${year}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const rawTxRef = (dto.transactionRef || dto.referenceNo || '').trim();
    if (!isCashMode && !rawTxRef) {
      throw new BadRequestException('Transaction / UTR reference number is required for non-cash payments.');
    }
    const txRef = rawTxRef || (isCashMode ? 'Cash' : null);

    const { payment, invoice, newBalance, newStatus } = await this.prisma.$transaction(async (tx) => {
      // Lock the invoice row to prevent concurrent payment race conditions / double-payments
      await tx.$queryRaw`SELECT id FROM student_invoices WHERE id = ${dto.invoiceId}::uuid AND "tenantId" = ${tenantId}::uuid FOR UPDATE`;

      const lockedInvoice = await tx.studentInvoice.findFirst({
        where: { tenantId, id: dto.invoiceId },
        include: {
          student: {
            include: {
              user: { select: { name: true, email: true } },
              program: true,
              cohort: true,
              section: true,
            },
          },
        },
      });

      if (!lockedInvoice) throw new NotFoundException('Student invoice not found.');

      const currentBalance = Number(lockedInvoice.balanceAmount);
      if (lockedInvoice.status === 'PAID' || currentBalance <= 0) {
        throw new BadRequestException('This invoice is already fully paid.');
      }
      if (amount > currentBalance + 0.01) {
        throw new BadRequestException(`Payment amount (₹${amount}) exceeds remaining balance (₹${currentBalance}).`);
      }

      const newPaid = Number(lockedInvoice.paidAmount) + amount;
      const computedBalance = Math.max(0, Number(lockedInvoice.totalAmount) - newPaid);
      const computedStatus = computedBalance <= 0.01 ? 'PAID' : 'PARTIAL';

      const createdPayment = await tx.feePayment.create({
        data: {
          tenantId,
          invoiceId: dto.invoiceId,
          receiptNumber: rcptNum,
          amountPaid: amount,
          paymentMode: pMode,
          transactionRef: txRef,
        },
      });

      await tx.studentInvoice.update({
        where: { id: dto.invoiceId },
        data: {
          paidAmount: newPaid,
          balanceAmount: computedBalance,
          status: computedStatus,
        },
      });

      await tx.daybookEntry.create({
        data: {
          tenantId,
          entryType: 'INCOME',
          category: 'Student Tuition & Fee Collection',
          amount,
          paymentMode: pMode,
          description: `Fee Receipt ${rcptNum} for ${lockedInvoice.student?.user?.name || 'Student'} (Inv: ${lockedInvoice.invoiceNumber})`,
        },
      });

      await tx.financialTransaction.create({
        data: {
          tenantId,
          voucherNumber: `VCH-${rcptNum}`,
          voucherType: 'Receipt',
          transactionType: 'Credit',
          amount,
          partyName: lockedInvoice.student?.user?.name || 'Student',
          referenceNo: rcptNum,
          description: `Fee Receipt ${rcptNum} (Inv: ${lockedInvoice.invoiceNumber}) via ${pMode}`,
          status: 'POSTED',
        },
      });

      return {
        payment: createdPayment,
        invoice: lockedInvoice,
        newBalance: computedBalance,
        newStatus: computedStatus,
      };
    });

    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Payments',
      action: 'CREATE',
      recordId: payment.id,
      recordLabel: `Receipt ${rcptNum}: ₹${amount} via ${pMode} for Inv ${invoice.invoiceNumber} (${invoice.student?.rollNumber || ''})`,
      fieldChanged: 'invoiceStatus',
      oldValue: invoice.status,
      newValue: newStatus,
    });

    return {
      ...payment,
      studentName: invoice.student?.user?.name || `${invoice.student?.firstName} ${invoice.student?.lastName || ''}`.trim(),
      rollNumber: invoice.student?.rollNumber,
      programName: invoice.student?.program?.name,
      invoiceNumber: invoice.invoiceNumber,
      balanceRemaining: newBalance,
      invoiceStatus: newStatus,
    };
  }

  async getPaymentReceipt(tenantId: string, receiptIdOrPaymentId: string, currentUser?: any) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(receiptIdOrPaymentId);
    const where: any = { tenantId };
    if (isUuid) {
      where.OR = [
        { id: receiptIdOrPaymentId },
        { receiptNumber: receiptIdOrPaymentId },
      ];
    } else {
      where.receiptNumber = receiptIdOrPaymentId;
    }

    const payment = await this.prisma.feePayment.findFirst({
      where,
      include: {
        invoice: {
          include: {
            student: {
              include: {
                user: true,
                program: true,
                cohort: true,
                section: true,
              },
            },
          },
        },
      },
    });

    if (!payment) throw new NotFoundException('Receipt not found.');

    if (currentUser) {
      const role = (currentUser.role || '').toUpperCase().replace(/-/g, '_');
      if (role === 'STUDENT') {
        const studentId = currentUser.studentId || currentUser.id;
        if (!studentId || payment.invoice.studentId !== studentId) {
          throw new ForbiddenException('IDOR violation: access denied. Students may only view their own payment receipts.');
        }
      } else if (role === 'PARENT') {
        const isLinked = await this.prisma.parentProfile.findFirst({
          where: {
            tenantId,
            studentId: payment.invoice.studentId,
            OR: [
              { email: currentUser.email },
              { id: currentUser.id },
              { userId: currentUser.id },
            ],
          },
        });
        if (!isLinked) {
          throw new ForbiddenException('IDOR violation: access denied. This receipt belongs to another student.');
        }
      }
    }

    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });

    return {
      receipt_no: payment.receiptNumber,
      date: payment.paidAt.toLocaleDateString('en-GB'),
      student_name: payment.invoice.student?.user?.name || `${payment.invoice.student?.firstName} ${payment.invoice.student?.lastName || ''}`.trim(),
      roll_number: payment.invoice.student?.rollNumber || '—',
      program_name: payment.invoice.student?.program?.name || 'Degree Program',
      semester: payment.invoice.semester || 'Semester 1',
      mode: payment.paymentMode,
      bank_ref: payment.transactionRef || 'N/A',
      amount: Number(payment.amountPaid),
      invoice_number: payment.invoice.invoiceNumber,
      remarks: `Term Fee Clearance & Academic Invoicing`,
      college_name: tenant?.name || 'UniLMS University Campus',
      address: 'University Knowledge Park, Academic Block A',
    };
  }

  // --- DAYBOOK JOURNAL ---
  async findDaybook(tenantId: string, date?: string) {
    const where: any = { tenantId };
    if (date) {
      where.date = new Date(date);
    }

    const entries = await this.prisma.daybookEntry.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    const totalIncome = entries
      .filter((e) => e.entryType === 'INCOME')
      .reduce((sum, e) => sum + Number(e.amount), 0);
    const totalExpense = entries
      .filter((e) => e.entryType === 'EXPENSE')
      .reduce((sum, e) => sum + Number(e.amount), 0);

    return {
      date: date || new Date().toISOString().split('T')[0],
      totalIncome,
      totalExpense,
      netBalance: totalIncome - totalExpense,
      entries,
    };
  }

  async createDaybookEntry(tenantId: string, dto: {
    entryType: string;
    category: string;
    amount: number;
    paymentMode?: string;
    description?: string;
    date?: string;
  }) {
    if (!dto.entryType || !dto.category || !dto.amount) {
      throw new BadRequestException('Entry type, category, and amount are required.');
    }

    const created = await this.prisma.daybookEntry.create({
      data: {
        tenantId,
        entryType: dto.entryType.toUpperCase(),
        category: dto.category,
        amount: Number(dto.amount),
        paymentMode: dto.paymentMode || 'CASH',
        description: dto.description || null,
        date: dto.date ? new Date(dto.date) : new Date(),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Daybook',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Daybook ${created.entryType}: ₹${created.amount} (${created.category})`,
    });
    return created;
  }
}
