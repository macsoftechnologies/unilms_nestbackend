import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { SmsService } from '../sms/sms.service';
import { buildReceiptNumber, cleanReceiptPrefix, getReceiptPrefix, receiptPrefixKey } from '../../common/helpers/receipt-prefix.helper';
import { sameAcademicYear } from '../../common/helpers/academic-year.helper';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';
import {
  ListQuery,
  parsePaging,
  isPagedRequest,
  pagedResult,
} from '../../common/helpers/paging.helper';
import { istDateRangeBounds, formatDateDDMMYYYY } from '../../common/helpers/export.helper';

@Injectable()
export class FinanceService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly sms?: SmsService,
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
        recordLabel: `Fee Structure (Upsert): ${updated.name} (₹${Number(updated.totalAmount || 0).toLocaleString('en-IN')})`,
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
      recordLabel: `Fee Structure: ${created.name} (₹${Number(created.totalAmount || 0).toLocaleString('en-IN')})`,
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
  private buildInvoiceWhere(tenantId: string, query?: ListQuery & { studentId?: string }) {
    const where: any = { tenantId };
    if (query?.studentId) where.studentId = query.studentId;
    if (query?.status && String(query.status).toLowerCase() !== 'all') {
      where.status = String(query.status).toUpperCase();
    }
    if (query?.semester && String(query.semester).toUpperCase() !== 'ALL') {
      const semNum = Number(query.semester);
      where.semester = Number.isFinite(semNum)
        ? { in: [String(semNum), `Semester ${semNum}`, `Sem ${semNum}`] }
        : { contains: String(query.semester), mode: 'insensitive' };
    }
    const studentFilter: any = {};
    if (query?.programId && query.programId !== 'ALL') studentFilter.programId = query.programId;
    if (query?.cohortId && query.cohortId !== 'ALL') studentFilter.cohortId = query.cohortId;
    if (query?.sectionId && query.sectionId !== 'ALL') studentFilter.sectionId = query.sectionId;
    if (query?.departmentId && query.departmentId !== 'ALL') {
      studentFilter.program = { departmentId: query.departmentId };
    }
    if (Object.keys(studentFilter).length > 0) {
      where.student = studentFilter;
    }
    const dateBounds = istDateRangeBounds(query?.from, query?.to);
    if (dateBounds) {
      where.createdAt = dateBounds;
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { invoiceNumber: { contains: searchTerm, mode: 'insensitive' } },
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { user: { name: { contains: searchTerm, mode: 'insensitive' } } } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async findInvoices(tenantId: string, query?: ListQuery & { studentId?: string }) {
    const where = this.buildInvoiceWhere(tenantId, query);
    const include = {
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
        orderBy: { createdAt: 'desc' as const },
      },
    };

    if (!isPagedRequest(query)) {
      return this.prisma.studentInvoice.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include,
      });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['createdAt', 'dueDate', 'totalAmount', 'balanceAmount', 'status', 'invoiceNumber'],
      'createdAt:desc',
    );
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;

    const [items, total, statusGroups] = await Promise.all([
      this.prisma.studentInvoice.findMany({ where, skip, take, orderBy, include }),
      this.prisma.studentInvoice.count({ where }),
      wantCounts
        ? this.prisma.studentInvoice.groupBy({
            by: ['status'],
            where: countsWhere,
            _count: { _all: true },
          })
        : Promise.resolve(null),
    ]);

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'UNKNOWN')] = row._count?._all ?? 0;
      }
    }

    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportInvoices(tenantId: string, query?: ListQuery & { studentId?: string }) {
    const where = this.buildInvoiceWhere(tenantId, query);
    const { orderBy } = parsePaging(
      query || {},
      ['createdAt', 'dueDate', 'totalAmount', 'balanceAmount', 'status', 'invoiceNumber'],
      'createdAt:desc',
    );
    return this.prisma.studentInvoice.findMany({
      where,
      take: 50_001,
      orderBy,
      include: {
        student: {
          select: {
            rollNumber: true,
            firstName: true,
            lastName: true,
            program: { select: { name: true } },
            cohort: { select: { name: true } },
          },
        },
      },
    });
  }

  /**
   * True when a concession's scope (academic year, semester, fee type) covers this invoice.
   * Fine invoices are never discounted.
   */
  /** Fee structure (with heads) for an invoice's program, semester and academic year ("2026-27" = "2026-2027"). */
  private async findStructureForInvoice(db: any, tenantId: string, programId: string, academicYear: any, invSem: number) {
    const rows = await db.feeStructure.findMany({
      where: {
        tenantId,
        programId,
        ...(Number.isFinite(invSem) ? { semester: invSem } : {}),
      },
      include: { heads: true },
      orderBy: { updatedAt: 'desc' },
    });
    if (!academicYear) return rows[0] || null;
    return rows.find((r: any) => sameAcademicYear(r.academicYear, academicYear)) || null;
  }

  private async concessionMatchesInvoice(db: any, tenantId: string, conc: any, inv: any): Promise<boolean> {
    if (String(inv.title || '').trim() === 'Institutional Fines & Dues') return false;
    if (conc.academicYearId) {
      const ay = await db.academicYear.findFirst({ where: { id: conc.academicYearId, tenantId }, select: { name: true } });
      // "2026-27" and "2026-2027" are the same year.
      if (!ay || !inv.academicYear || !sameAcademicYear(ay.name, inv.academicYear)) return false;
    }
    if (conc.semester !== null && conc.semester !== undefined) {
      const invSem = parseInt(String(inv.semester || '').replace(/[^0-9]/g, ''), 10);
      if (!Number.isFinite(invSem) || invSem !== Number(conc.semester)) return false;
    }
    if (conc.feeTypeId) {
      const ft = await db.feeType.findFirst({ where: { id: conc.feeTypeId, tenantId }, select: { name: true } });
      if (!ft) return false;
      const ftName = String(ft.name).trim().toLowerCase();
      const title = String(inv.title || '').toLowerCase();
      if (title.includes(ftName)) return true;
      // Combined semester invoices (e.g. "Semester 1 Fees") may not name each fee type in the title;
      // check the student's matching FeeStructure heads for this fee type.
      const stu = await db.studentProfile.findFirst({ where: { id: inv.studentId, tenantId }, select: { programId: true } });
      if (!stu?.programId) return false;
      const invSem = parseInt(String(inv.semester || '').replace(/[^0-9]/g, ''), 10);
      const structure = await this.findStructureForInvoice(db, tenantId, stu.programId, inv.academicYear, invSem);
      const matchedHead = (structure?.heads || []).find((h: any) =>
        String(h.name || '').trim().toLowerCase().includes(ftName) ||
        ftName.includes(String(h.name || '').trim().toLowerCase()),
      );
      if (!matchedHead) return false;
    }
    return true;
  }

  /**
   * Discount a concession gives on one invoice.
   * PERCENT applies once per matching invoice; AMOUNT is a total budget used up across invoices.
   */
  private async concessionDiscountFor(db: any, conc: any, inv: any): Promise<number> {
    const balance = Number(inv.balanceAmount || 0);
    if (balance <= 0) return 0;
    const applied = await db.invoiceAdjustment.findMany({
      where: { sourceType: 'FEE_CONCESSION', sourceId: conc.id, cancelledAt: null },
      select: { invoiceId: true, amount: true },
    });
    if (applied.some((a: any) => a.invoiceId === inv.id)) return 0;
    if (conc.mode === 'PERCENT') {
      const pct = Math.min(100, Math.max(0, Number(conc.value || 0)));
      let baseAmount = Number(inv.totalAmount || 0);
      if (conc.feeTypeId) {
        const concTenantId = conc.tenantId || inv.tenantId;
        const ft = await db.feeType.findFirst({ where: { id: conc.feeTypeId, tenantId: concTenantId }, select: { name: true } });
        const stu = await db.studentProfile.findFirst({ where: { id: inv.studentId, tenantId: concTenantId }, select: { programId: true } });
        if (ft && stu?.programId) {
          const ftName = String(ft.name).trim().toLowerCase();
          const invSem = parseInt(String(inv.semester || '').replace(/[^0-9]/g, ''), 10);
          const structure = await this.findStructureForInvoice(db, concTenantId, stu.programId, inv.academicYear, invSem);
          const matchedHead = (structure?.heads || []).find((h: any) =>
            String(h.name || '').trim().toLowerCase().includes(ftName) ||
            ftName.includes(String(h.name || '').trim().toLowerCase()),
          );
          if (matchedHead && Number(matchedHead.amount || 0) > 0) {
            baseAmount = Number(matchedHead.amount);
          }
        }
      }
      return Math.min(balance, Math.round((baseAmount * pct) / 100));
    }
    const used = applied.reduce((sum: number, a: any) => sum + Math.abs(Number(a.amount || 0)), 0);
    const left = Math.max(0, Number(conc.value || 0) - used);
    return Math.min(balance, left);
  }

  private async applyConcessionToInvoice(db: any, tenantId: string, conc: any, inv: any, createdBy?: string | null): Promise<number> {
    if (!(await this.concessionMatchesInvoice(db, tenantId, conc, inv))) return 0;
    const discount = await this.concessionDiscountFor(db, conc, inv);
    if (discount <= 0) return 0;
    await db.invoiceAdjustment.create({
      data: {
        tenantId,
        invoiceId: inv.id,
        type: conc.payer === 'GOVERNMENT' ? 'SCHOLARSHIP' : 'CONCESSION',
        amount: -discount,
        reason: conc.reason || `${conc.kind} (${conc.payer})`,
        sourceType: 'FEE_CONCESSION',
        sourceId: conc.id,
        createdBy: createdBy || null,
      },
    });
    const newBal = Math.max(0, Number(inv.balanceAmount || 0) - discount);
    await db.studentInvoice.update({
      where: { id: inv.id },
      data: { balanceAmount: newBal, status: newBal <= 0 ? 'PAID' : inv.status },
    });
    inv.balanceAmount = newBal;
    return discount;
  }

  async applyApprovedConcessionsToNewInvoice(tenantId: string, inv: any) {
    const approved = await (this.prisma as any).feeConcession.findMany({
      where: { tenantId, studentId: inv.studentId, status: 'APPROVED' },
      orderBy: { approvedAt: 'asc' },
    });
    for (const conc of approved) {
      if (Number(inv.balanceAmount || 0) <= 0) break;
      await this.applyConcessionToInvoice(this.prisma as any, tenantId, conc, inv, conc.approvedBy);
    }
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
    await this.applyApprovedConcessionsToNewInvoice(tenantId, created);
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Invoices',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Invoice ${created.invoiceNumber}: ₹${Number(total || 0).toLocaleString('en-IN')} for ${created.student?.rollNumber || dto.studentId}`,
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
      await this.applyApprovedConcessionsToNewInvoice(tenantId, inv);
      created.push(inv);
    }

    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Invoices',
      action: 'CREATE',
      recordId: `bulk-inv-${Date.now()}`,
      recordLabel: `Bulk invoices: ${created.length} invoice(s) issued (₹${Number(dto.totalAmount || 0).toLocaleString('en-IN')} each, ${dto.semester || 'Semester 1'})`,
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
    void year;
    const rcptNum = await buildReceiptNumber(this.prisma, tenantId, 'RCP-FEE', randomBytes(3).toString('hex').toUpperCase());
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
        throw new BadRequestException(`Payment amount (₹${Number(amount || 0).toLocaleString('en-IN')}) exceeds remaining balance (₹${Number(currentBalance || 0).toLocaleString('en-IN')}).`);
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

      // FX-10: Resolve fee income head & bank account for this payment mode
      const acctSettingRow = await tx.platformSetting
        .findUnique({ where: { key: `${tenantId}:fee_accounting_settings` } })
        .catch(() => null);
      const acctCfg = (acctSettingRow?.value as any) || {};
      const modeKey = pMode.toUpperCase() === 'NETBANKING' ? 'NEFT' : pMode.toUpperCase(); // S5: older receipts used NETBANKING
      let resolvedHeadId: string | null = acctCfg.feeIncomeHeadId || null;
      let resolvedBankId: string | null = acctCfg.bankByModeJson?.[modeKey] || null;

      if (!resolvedHeadId) {
        const incomeHeads = await tx.accountHead.findMany({
          where: { tenantId, isActive: true, type: { equals: 'Income', mode: 'insensitive' } },
          orderBy: { code: 'asc' },
        });
        const feeHead =
          incomeHeads.find((h) => /tuition|fee/i.test(h.name)) || incomeHeads[0];
        resolvedHeadId = feeHead?.id || null;
      }

      if (!resolvedBankId) {
        const activeBanks = await tx.bankAccount.findMany({
          where: { tenantId, isActive: true },
          orderBy: { createdAt: 'asc' },
        });
        const wantType = modeKey === 'CASH' ? 'Cash' : 'Bank';
        const matchedBank =
          activeBanks.find((b) => String(b.accountType || '').toLowerCase() === wantType.toLowerCase()) ||
          activeBanks[0];
        resolvedBankId = matchedBank?.id || null;
      }

      await tx.financialTransaction.create({
        data: {
          tenantId,
          voucherNumber: `VCH-${rcptNum}`,
          voucherType: 'Receipt',
          transactionType: 'Credit',
          headId: resolvedHeadId,
          bankAccountId: resolvedBankId,
          amount,
          partyName: lockedInvoice.student?.user?.name || 'Student',
          referenceNo: rcptNum,
          description: `Fee Receipt ${rcptNum} (Inv: ${lockedInvoice.invoiceNumber}) via ${pMode}`,
          status: 'POSTED',
        },
      });

      if (resolvedBankId) {
        await tx.bankAccount.update({
          where: { id: resolvedBankId },
          data: {
            currentBalance: {
              increment: amount,
            },
          },
        });
      }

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
      recordLabel: `Receipt ${rcptNum}: ₹${Number(amount || 0).toLocaleString('en-IN')} via ${pMode} for Inv ${invoice.invoiceNumber} (${invoice.student?.rollNumber || ''})`,
      fieldChanged: 'invoiceStatus',
      oldValue: invoice.status,
      newValue: newStatus,
    });

    // Version 1.1: "payment received" SMS to the parent (or the student when no parent number). Never blocks the receipt.
    if (this.sms && invoice.studentId) {
      const studentName = invoice.student?.firstName || invoice.student?.user?.name || 'Student';
      const amountText = Number(amount).toLocaleString('en-IN');
      const dateText = formatDateDDMMYYYY(payment.paidAt || new Date());
      const sms = this.sms;
      setTimeout(async () => {
        const parents = (await sms.parentRecipients(tenantId, [invoice.studentId]).catch(() => [])).filter((r) => r.phone);
        const to = parents.length ? parents : [{ phone: invoice.student?.phone, name: studentName }];
        await sms.sendEvent(tenantId, 'PAYMENT_RECEIVED', to, [amountText, studentName, rcptNum, dateText]);
      }, 0);
    }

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
      id: payment.id,
      status: (payment as any).status || 'ACTIVE',
      cancel_reason: (payment as any).cancelReason || null,
      receipt_no: payment.receiptNumber,
      date: new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).format(payment.paidAt),
      student_name: payment.invoice.student?.user?.name || `${payment.invoice.student?.firstName} ${payment.invoice.student?.lastName || ''}`.trim(),
      roll_number: payment.invoice.student?.rollNumber || '—',
      program_name: payment.invoice.student?.program?.name || 'Degree Program',
      semester: payment.invoice.semester || 'Semester 1',
      mode: payment.paymentMode,
      bank_ref: payment.transactionRef || 'N/A',
      amount: Number(payment.amountPaid),
      invoice_number: payment.invoice.invoiceNumber,
      remarks: `Term Fee Clearance & Academic Invoicing`,
      college_name: tenant?.name || 'Institution',
      address: '',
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
      recordLabel: `Daybook ${created.entryType}: ₹${Number(created.amount || 0).toLocaleString('en-IN')} (${created.category})`,
    });
    return created;
  }

  // ==========================================
  // S3: FEE ACCOUNTING SETTINGS
  // ==========================================
  async getFeeAccountingSettings(tenantId: string) {
    const row = await (this.prisma as any).feeAccountingSetting.findUnique({ where: { tenantId } });
    const receiptPrefix = await getReceiptPrefix(this.prisma, tenantId);
    if (row) return { ...row, receiptPrefix };
    const legacy = await this.prisma.platformSetting
      .findUnique({ where: { key: `${tenantId}:fee_accounting_settings` } })
      .catch(() => null);
    return {
      tenantId,
      feeIncomeHeadId: (legacy?.value as any)?.feeIncomeHeadId || null,
      concessionHeadId: (legacy?.value as any)?.concessionHeadId || null,
      lateFeeHeadId: (legacy?.value as any)?.lateFeeHeadId || null,
      refundHeadId: (legacy?.value as any)?.refundHeadId || null,
      bankByModeJson: (legacy?.value as any)?.bankByModeJson || {},
      receiptCancelSameDayRole: (legacy?.value as any)?.receiptCancelSameDayRole || 'cashier',
      receiptPrefix,
    };
  }

  async saveFeeAccountingSettings(tenantId: string, dto: any) {
    if (dto.receiptPrefix !== undefined) {
      let prefix = '';
      try {
        prefix = cleanReceiptPrefix(dto.receiptPrefix);
      } catch (e: any) {
        throw new BadRequestException(e.message);
      }
      await this.prisma.platformSetting.upsert({
        where: { key: receiptPrefixKey(tenantId) },
        update: { value: prefix as any },
        create: { key: receiptPrefixKey(tenantId), value: prefix as any },
      });
    }
    const data = {
      feeIncomeHeadId: dto.feeIncomeHeadId || null,
      concessionHeadId: dto.concessionHeadId || null,
      lateFeeHeadId: dto.lateFeeHeadId || null,
      refundHeadId: dto.refundHeadId || null,
      bankByModeJson: dto.bankByModeJson || {},
      receiptCancelSameDayRole: String(dto.receiptCancelSameDayRole || 'cashier').trim(),
    };
    const saved = await (this.prisma as any).feeAccountingSetting.upsert({
      where: { tenantId },
      update: data,
      create: { tenantId, ...data },
    });
    await this.prisma.platformSetting.upsert({
      where: { key: `${tenantId}:fee_accounting_settings` },
      update: { value: data as any },
      create: { key: `${tenantId}:fee_accounting_settings`, value: data as any },
    });
    return { ...saved, receiptPrefix: await getReceiptPrefix(this.prisma, tenantId) };
  }

  // ==========================================
  // S3: CONCESSIONS & SCHOLARSHIPS
  // ==========================================
  async getConcessions(tenantId: string, query?: any) {
    const where: any = { tenantId };
    if (query?.studentId) where.studentId = query.studentId;
    if (query?.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();
    return (this.prisma as any).feeConcession.findMany({
      where,
      include: {
        student: { select: { id: true, rollNumber: true, firstName: true, lastName: true, program: { select: { name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createConcession(tenantId: string, dto: any, user?: any) {
    const studentId = dto.studentId || dto.student_id;
    if (!studentId) throw new BadRequestException('studentId is required.');
    const mode = String(dto.mode || 'AMOUNT').toUpperCase();
    const value = Number(dto.value);
    if (!Number.isFinite(value) || value <= 0) throw new BadRequestException('Concession value must be > 0.');
    if (mode === 'PERCENT' && value > 100) throw new BadRequestException('Percentage concession cannot exceed 100%.');

    const created = await (this.prisma as any).feeConcession.create({
      data: {
        tenantId,
        studentId,
        academicYearId: dto.academicYearId || null,
        semester: dto.semester ? Number(dto.semester) : null,
        feeTypeId: dto.feeTypeId || null,
        kind: String(dto.kind || 'MERIT').toUpperCase(),
        payer: String(dto.payer || 'COLLEGE').toUpperCase(),
        mode,
        value,
        scholarshipId: dto.scholarshipId || null,
        status: 'PENDING',
        requestedBy: user?.id || user?.userId || user?.sub || null,
        reason: String(dto.reason || '').trim() || null,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Concessions',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.kind} (${created.mode} ${created.value})`,
    });
    return created;
  }

  async decideConcession(tenantId: string, id: string, decision: string, reason?: string, user?: any) {
    const conc = await (this.prisma as any).feeConcession.findFirst({ where: { id, tenantId } });
    if (!conc) throw new NotFoundException('Concession request not found.');
    const next = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED', 'CANCELLED'].includes(next)) {
      throw new BadRequestException('Decision must be APPROVED, REJECTED, or CANCELLED.');
    }
    if ((next === 'REJECTED' || next === 'CANCELLED') && !String(reason || '').trim()) {
      throw new BadRequestException('Reason is required to reject or cancel a concession.');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await (tx as any).feeConcession.update({
        where: { id: conc.id },
        data: {
          status: next,
          approvedBy: user?.id || user?.userId || user?.sub || null,
          approvedAt: new Date(),
          reason: String(reason || conc.reason || '').trim() || null,
        },
      });

      const actorId = user?.id || user?.userId || user?.sub || null;
      if (next === 'APPROVED') {
        const openInvoices = await tx.studentInvoice.findMany({
          where: {
            tenantId,
            studentId: conc.studentId,
            status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
          },
          orderBy: { dueDate: 'asc' },
        });
        for (const inv of openInvoices) {
          await this.applyConcessionToInvoice(tx as any, tenantId, saved, inv, actorId);
        }
      } else if (conc.status === 'APPROVED') {
        // Cancelling an approved concession reverses what it took off open invoices.
        const applied = await (tx as any).invoiceAdjustment.findMany({
          where: { tenantId, sourceType: 'FEE_CONCESSION', sourceId: conc.id, cancelledAt: null },
        });
        for (const adj of applied) {
          await (tx as any).invoiceAdjustment.update({
            where: { id: adj.id },
            data: { cancelledAt: new Date(), cancelledBy: actorId, cancelReason: String(reason || '').trim() || 'Concession cancelled' },
          });
          const inv = await tx.studentInvoice.findFirst({ where: { id: adj.invoiceId, tenantId } });
          if (!inv) continue;
          const restored = Number(inv.balanceAmount) + Math.abs(Number(adj.amount));
          const paid = Number(inv.paidAmount || 0);
          await tx.studentInvoice.update({
            where: { id: inv.id },
            data: { balanceAmount: restored, status: restored <= 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'PENDING' },
          });
        }
      }
      return saved;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Concessions',
      action: next,
      recordId: conc.id,
      recordLabel: `Concession ${conc.kind} -> ${next}`,
      oldValue: conc.status,
      newValue: next,
    });
    return updated;
  }

  // ==========================================
  // S3: RECEIPT CANCELLATION
  // ==========================================
  async getCancelledPayments(tenantId: string) {
    return (this.prisma as any).feePayment.findMany({
      where: { tenantId, status: 'CANCELLED' },
      include: {
        invoice: {
          include: {
            student: { select: { rollNumber: true, firstName: true, lastName: true } },
          },
        },
      },
      orderBy: { cancelledAt: 'desc' },
    });
  }

  async cancelPayment(tenantId: string, id: string, reason: string, user?: any) {
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new BadRequestException('A reason is required to cancel a receipt.');

    const payment = await (this.prisma as any).feePayment.findFirst({
      where: { id, tenantId },
      include: { invoice: true },
    });
    if (!payment) throw new NotFoundException('Fee receipt not found.');
    if (payment.status === 'CANCELLED') throw new BadRequestException('Receipt is already cancelled.');

    const paidDate = new Date(payment.paidAt).toISOString().slice(0, 10);
    const todayDate = new Date().toISOString().slice(0, 10);
    const isSameDay = paidDate === todayDate;
    const role = String(user?.role || '').toUpperCase();
    if (!isSameDay && !['CAMPUS_ADMIN', 'SUPER_ADMIN'].includes(role)) {
      throw new ForbiddenException('Only Accounts Officer or Admin can cancel an older receipt.');
    }

    const amt = Number(payment.amountPaid);
    const result = await this.prisma.$transaction(async (tx) => {
      const acctCfg = await this.getFeeAccountingSettings(tenantId);
      const rawModeKey = String(payment.paymentMode || 'CASH').toUpperCase();
      const modeKey = rawModeKey === 'NETBANKING' ? 'NEFT' : rawModeKey; // S5
      const bankId = acctCfg?.bankByModeJson?.[modeKey] || null;

      const revVch = await tx.financialTransaction.create({
        data: {
          tenantId,
          voucherNumber: `REV-${payment.receiptNumber}`,
          voucherType: 'Payment',
          transactionType: 'Debit',
          headId: acctCfg?.feeIncomeHeadId || null,
          bankAccountId: bankId,
          amount: amt,
          partyName: payment.invoice?.invoiceNumber || '',
          referenceNo: payment.receiptNumber,
          description: `Cancelled Receipt ${payment.receiptNumber}: ${cleanReason}`,
          status: 'POSTED',
        },
      });

      if (bankId) {
        await tx.bankAccount.update({
          where: { id: bankId },
          data: { currentBalance: { decrement: amt } },
        });
      }

      const cancelled = await (tx as any).feePayment.update({
        where: { id: payment.id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelledBy: user?.id || user?.userId || user?.sub || null,
          cancelReason: cleanReason,
          reversalTransactionId: revVch.id,
        },
      });

      const inv = payment.invoice;
      if (inv) {
        const nextPaid = Math.max(0, Number(inv.paidAmount) - amt);
        const nextBal = Number(inv.balanceAmount) + amt;
        await tx.studentInvoice.update({
          where: { id: inv.id },
          data: {
            paidAmount: nextPaid,
            balanceAmount: nextBal,
            status: nextPaid > 0 ? 'PARTIAL' : 'PENDING',
          },
        });
      }

      return cancelled;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Receipts',
      action: 'CANCEL',
      recordId: payment.id,
      recordLabel: `Receipt ${payment.receiptNumber} cancelled (${cleanReason})`,
      oldValue: String(amt),
      newValue: 'CANCELLED',
    });
    return result;
  }

  // ==========================================
  // S3: LATE FEE RULES & WAIVER
  // ==========================================
  async getLateFeeRules(tenantId: string) {
    return (this.prisma as any).lateFeeRule.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async saveLateFeeRule(tenantId: string, dto: any) {
    const data = {
      tenantId,
      feeTypeId: dto.feeTypeId || null,
      programId: dto.programId || null,
      graceDays: Math.max(0, Number(dto.graceDays) || 0),
      mode: String(dto.mode || 'PER_DAY').toUpperCase(),
      amount: Math.max(0, Number(dto.amount) || 0),
      slabsJson: dto.slabsJson || null,
      maxAmount: dto.maxAmount !== undefined && dto.maxAmount !== null && dto.maxAmount !== '' ? Number(dto.maxAmount) : null,
      active: dto.active !== false,
    };
    if (dto.id) {
      return (this.prisma as any).lateFeeRule.update({ where: { id: dto.id }, data });
    }
    return (this.prisma as any).lateFeeRule.create({ data });
  }

  /** F07-14: runs late fees and keeps the last 20 runs for this college (shown on the Late Fee Rules tab). */
  async applyLateFeesForTenant(tenantId: string, trigger = 'Manual', by?: string) {
    let result: any;
    let error = '';
    try {
      result = await this.computeLateFeesForTenant(tenantId);
    } catch (e: any) {
      error = e?.message || 'Late fee run failed';
    }
    try {
      const key = `${tenantId}:late_fee_runs`;
      const row = await this.prisma.platformSetting.findUnique({ where: { key } });
      const prev = Array.isArray(row?.value) ? (row!.value as any[]) : [];
      const entry = {
        at: new Date().toISOString(),
        trigger,
        by: by || null,
        updated: Number(result?.updated || 0),
        status: error ? 'FAILED' : 'SUCCESS',
        note: error || (result?.updated === 0 && result?.reason ? String(result.reason) : null),
      };
      const next = [entry, ...prev].slice(0, 20);
      await this.prisma.platformSetting.upsert({ where: { key }, update: { value: next as any }, create: { key, value: next as any } });
    } catch {
      // History is best effort; the run itself already finished.
    }
    if (error) throw new BadRequestException(error);
    return result;
  }

  async getLateFeeRuns(tenantId: string) {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:late_fee_runs` } }).catch(() => null);
    return Array.isArray(row?.value) ? row!.value : [];
  }

  private async computeLateFeesForTenant(tenantId: string) {
    const rules = await (this.prisma as any).lateFeeRule.findMany({ where: { tenantId, active: true } });
    if (!rules.length) return { updated: 0 };
    const rule = rules[0];

    const today = new Date();
    const overdueInvoices = await this.prisma.studentInvoice.findMany({
      where: {
        tenantId,
        dueDate: { lt: today },
        balanceAmount: { gt: 0 },
        status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
      },
    });

    let updated = 0;
    for (const inv of overdueInvoices) {
      const daysLate = Math.floor((today.getTime() - new Date(inv.dueDate).getTime()) / 86400000);
      const chargeableDays = daysLate - Number(rule.graceDays || 0);
      if (chargeableDays <= 0) continue;

      let fee = 0;
      if (rule.mode === 'FLAT') {
        fee = Number(rule.amount || 0);
      } else if (rule.mode === 'SLAB' && Array.isArray(rule.slabsJson)) {
        const matched = rule.slabsJson.find(
          (s: any) => chargeableDays >= Number(s.from || 0) && (s.to == null || chargeableDays <= Number(s.to)),
        );
        fee = matched ? Number(matched.amount || 0) : 0;
      } else {
        fee = chargeableDays * Number(rule.amount || 0);
      }
      if (rule.maxAmount !== null && rule.maxAmount !== undefined) {
        fee = Math.min(fee, Number(rule.maxAmount));
      }
      if (fee <= 0) continue;

      const existingAdj = await (this.prisma as any).invoiceAdjustment.findFirst({
        where: { tenantId, invoiceId: inv.id, type: 'LATE_FEE', cancelledAt: null },
      });

      const prevFee = existingAdj ? Number(existingAdj.amount) : 0;
      const delta = fee - prevFee;
      if (delta === 0) continue;

      await this.prisma.$transaction(async (tx) => {
        if (existingAdj) {
          await (tx as any).invoiceAdjustment.update({
            where: { id: existingAdj.id },
            data: { amount: fee, reason: `Late fee (${chargeableDays} days overdue)` },
          });
        } else {
          await (tx as any).invoiceAdjustment.create({
            data: {
              tenantId,
              invoiceId: inv.id,
              type: 'LATE_FEE',
              amount: fee,
              reason: `Late fee (${chargeableDays} days overdue)`,
              sourceType: 'LATE_FEE_RULE',
              sourceId: rule.id,
            },
          });
        }
        await tx.studentInvoice.update({
          where: { id: inv.id },
          data: {
            balanceAmount: Math.max(0, Number(inv.balanceAmount) + delta),
            status: 'OVERDUE',
          },
        });
      });
      updated++;
    }
    return { updated };
  }

  async waiveLateFee(tenantId: string, invoiceIdOrNo: string, amount: number, reason: string, user?: any) {
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new BadRequestException('A reason is required to waive late fee.');
    const ref = String(invoiceIdOrNo || '').trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
    const inv = await this.prisma.studentInvoice.findFirst({
      where: {
        tenantId,
        OR: [...(isUuid ? [{ id: ref }] : []), { invoiceNumber: { equals: ref, mode: 'insensitive' } }],
      },
    });
    if (!inv) throw new NotFoundException('Invoice not found.');
    const waiveAmt = Math.min(Number(inv.balanceAmount), Math.max(0, Number(amount) || 0));
    if (waiveAmt <= 0) throw new BadRequestException('Waiver amount must be > 0.');

    return this.prisma.$transaction(async (tx) => {
      const adj = await (tx as any).invoiceAdjustment.create({
        data: {
          tenantId,
          invoiceId: inv.id,
          type: 'WAIVER',
          amount: -waiveAmt,
          reason: cleanReason,
          createdBy: user?.id || user?.userId || user?.sub || null,
        },
      });
      const newBal = Math.max(0, Number(inv.balanceAmount) - waiveAmt);
      await tx.studentInvoice.update({
        where: { id: inv.id },
        data: { balanceAmount: newBal, status: newBal === 0 ? 'PAID' : inv.status },
      });
      return adj;
    });
  }

  // ==========================================
  // S3: REFUNDS
  // ==========================================
  async getRefunds(tenantId: string, query?: any) {
    const where: any = { tenantId };
    if (query?.studentId) where.studentId = query.studentId;
    if (query?.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();
    return (this.prisma as any).feeRefund.findMany({
      where,
      include: {
        student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createRefund(tenantId: string, dto: any, user?: any) {
    const paymentRef = String(dto.paymentId || dto.payment_id || dto.receiptNumber || dto.receiptNo || '').trim();
    const reason = String(dto.reason || '').trim();
    const amount = Number(dto.amount);
    if (!paymentRef || !reason || !Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Receipt number or Payment ID, positive amount, and reason are required.');
    }

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(paymentRef);
    const payment = await (this.prisma as any).feePayment.findFirst({
      where: {
        tenantId,
        status: { not: 'CANCELLED' },
        OR: [...(isUuid ? [{ id: paymentRef }] : []), { receiptNumber: { equals: paymentRef, mode: 'insensitive' } }],
      },
      include: { invoice: true },
    });
    if (!payment || !payment.invoice) throw new NotFoundException('Active payment receipt not found.');

    const earlier = await (this.prisma as any).feeRefund.aggregate({
      where: { tenantId, paymentId: payment.id, status: { not: 'REJECTED' } },
      _sum: { amount: true },
    });
    const maxRefundable = Number(payment.amountPaid) - Number(earlier._sum?.amount || 0);
    if (amount > maxRefundable) {
      throw new BadRequestException(`Refund cannot exceed refundable amount ₹${Number(maxRefundable || 0).toLocaleString('en-IN')}.`);
    }

    return (this.prisma as any).feeRefund.create({
      data: {
        tenantId,
        studentId: payment.invoice.studentId,
        invoiceId: payment.invoiceId,
        paymentId: payment.id,
        amount,
        reason,
        mode: dto.mode || payment.paymentMode || 'UPI',
        bankAccountId: dto.bankAccountId || null,
        utrOrChequeNo: dto.utrOrChequeNo || null,
        status: 'REQUESTED',
        requestedBy: user?.id || user?.userId || user?.sub || null,
      },
    });
  }

  async decideRefund(tenantId: string, id: string, dto: any, user?: any) {
    const refund = await (this.prisma as any).feeRefund.findFirst({ where: { id, tenantId } });
    if (!refund) throw new NotFoundException('Refund request not found.');
    const next = String(dto?.status || dto?.decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED', 'PAID'].includes(next)) {
      throw new BadRequestException('Status must be APPROVED, REJECTED, or PAID.');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      let voucherId = refund.voucherId || null;
      if (next === 'PAID' && refund.status !== 'PAID') {
        const acctCfg = await this.getFeeAccountingSettings(tenantId);
        const bankId = dto.bankAccountId || refund.bankAccountId || null;
        const amt = Number(refund.amount);

        const vch = await tx.financialTransaction.create({
          data: {
            tenantId,
            voucherNumber: `RFN-${Date.now().toString().slice(-6)}`,
            voucherType: 'Payment',
            transactionType: 'Debit',
            headId: acctCfg?.refundHeadId || null,
            bankAccountId: bankId,
            amount: amt,
            referenceNo: dto.utrOrChequeNo || refund.utrOrChequeNo || '',
            description: `Fee Refund: ${refund.reason}`,
            status: 'POSTED',
          },
        });
        voucherId = vch.id;

        if (bankId) {
          await tx.bankAccount.update({
            where: { id: bankId },
            data: { currentBalance: { decrement: amt } },
          });
        }

        await (tx as any).invoiceAdjustment.create({
          data: {
            tenantId,
            invoiceId: refund.invoiceId,
            type: 'REFUND',
            amount: amt,
            reason: `Refund paid: ${refund.reason}`,
            sourceType: 'FEE_REFUND',
            sourceId: refund.id,
            createdBy: user?.id || user?.userId || user?.sub || null,
          },
        });
      }

      return (tx as any).feeRefund.update({
        where: { id: refund.id },
        data: {
          status: next,
          ...(next === 'APPROVED' ? { approvedBy: user?.id || user?.userId || user?.sub || null } : {}),
          ...(next === 'PAID'
            ? {
                paidBy: user?.id || user?.userId || user?.sub || null,
                paidAt: new Date(),
                bankAccountId: dto.bankAccountId || refund.bankAccountId || null,
                utrOrChequeNo: dto.utrOrChequeNo || refund.utrOrChequeNo || null,
                voucherId,
              }
            : {}),
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Refunds',
      action: next,
      recordId: refund.id,
      recordLabel: `Refund ₹${Number(refund.amount || 0).toLocaleString('en-IN')} -> ${next}`,
      oldValue: refund.status,
      newValue: next,
    });
    return updated;
  }

  // ==========================================
  // S3: FINES FROM OTHER MODULES & NO-DUES
  // ==========================================
  async addFineToStudentInvoice(
    tenantId: string,
    studentId: string,
    type: string,
    amount: number,
    reason: string,
    sourceType?: string,
    sourceId?: string,
    createdBy?: string,
  ) {
    const fineAmt = Math.max(0, Number(amount) || 0);
    if (fineAmt <= 0) throw new BadRequestException('Fine amount must be > 0.');

    return this.prisma.$transaction(async (tx) => {
      let invoice = await tx.studentInvoice.findFirst({
        where: {
          tenantId,
          studentId,
          status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
        },
        orderBy: { dueDate: 'asc' },
      });

      if (!invoice) {
        const invNo = await generateTenantInvoiceNumber(tx, tenantId);
        invoice = await tx.studentInvoice.create({
          data: {
            tenantId,
            studentId,
            invoiceNumber: invNo,
            title: 'Institutional Fines & Dues',
            totalAmount: fineAmt,
            paidAmount: 0,
            balanceAmount: fineAmt,
            dueDate: new Date(),
            status: 'PENDING',
          },
        });
      } else {
        await tx.studentInvoice.update({
          where: { id: invoice.id },
          data: {
            totalAmount: Number(invoice.totalAmount) + fineAmt,
            balanceAmount: Number(invoice.balanceAmount) + fineAmt,
          },
        });
      }

      const adj = await (tx as any).invoiceAdjustment.create({
        data: {
          tenantId,
          invoiceId: invoice.id,
          type: String(type || 'OTHER_FINE').toUpperCase(),
          amount: fineAmt,
          reason: String(reason || 'Institutional fine').trim(),
          sourceType: sourceType || null,
          sourceId: sourceId || null,
          createdBy: createdBy || null,
        },
      });
      return { invoice, adjustment: adj };
    });
  }

  async getStudentNoDuesStatus(tenantId: string, studentId: string) {
    const [openInvoices, unpaidLibFines, activeHostel, activeTransport] = await Promise.all([
      this.prisma.studentInvoice.findMany({
        where: { tenantId, studentId, balanceAmount: { gt: 0 }, status: { not: 'CANCELLED' } },
        select: { id: true, invoiceNumber: true, title: true, balanceAmount: true },
      }),
      this.prisma.libraryIssue.findMany({
        where: { tenantId, studentId, fineAmount: { gt: 0 }, status: { in: ['ISSUED', 'OVERDUE', 'LOST'] } },
        select: { id: true, fineAmount: true, book: { select: { title: true } } },
      }),
      this.prisma.hostelAllocation.findMany({
        where: { tenantId, studentId, status: { in: ['ACTIVE', 'Active'] } },
        select: { id: true },
      }),
      this.prisma.transportSubscription.findMany({
        where: { tenantId, studentId, feeStatus: { notIn: ['Paid', 'Free'] }, status: 'Active' },
        select: { id: true, passNumber: true, annualFee: true },
      }),
    ]);

    const feeDue = openInvoices.reduce((s, i) => s + Number(i.balanceAmount || 0), 0);
    const libraryDue = unpaidLibFines.reduce((s, l) => s + Number(l.fineAmount || 0), 0);
    const transportDue = activeTransport.reduce((s, t) => s + Number(t.annualFee || 0), 0);
    const cleared = feeDue === 0 && libraryDue === 0 && transportDue === 0;

    return {
      cleared,
      totalDue: feeDue + libraryDue + transportDue,
      feeDue,
      libraryDue,
      transportDue,
      hasActiveHostel: activeHostel.length > 0,
      openInvoices,
      unpaidLibFines,
    };
  }
}
