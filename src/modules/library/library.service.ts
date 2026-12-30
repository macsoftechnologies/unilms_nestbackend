import { Injectable, BadRequestException, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { ListQuery, parsePaging, isPagedRequest, pagedResult } from '../../common/helpers/paging.helper';
import { istDateRangeBounds } from '../../common/helpers/export.helper';

@Injectable()
export class LibraryService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ==========================================
  // DASHBOARD TELEMETRY
  // ==========================================
  async getStats(tenantId: string) {
    const [totalBooks, bookAgg, totalCategories, activeIssues, overdueIssues, activeMembers, periodicalsCount] =
      await Promise.all([
        this.prisma.libraryBook.count({ where: { tenantId } }),
        this.prisma.libraryBook.aggregate({
          where: { tenantId },
          _sum: { totalCopies: true, availableCopies: true },
        }),
        this.prisma.libraryCategory.count({ where: { tenantId } }),
        this.prisma.libraryIssue.count({ where: { tenantId, status: 'ISSUED' } }),
        this.prisma.libraryIssue.count({
          where: {
            tenantId,
            status: 'ISSUED',
            dueDate: { lt: new Date() },
          },
        }),
        this.prisma.libraryMember.count({
          where: { tenantId, status: { in: ['active', 'ACTIVE', 'Active'] } },
        }),
        this.prisma.libraryPeriodical.count({ where: { tenantId } }),
      ]);

    const totalVolumes = Number(bookAgg._sum.totalCopies || 0);
    const availableVolumes = Number(bookAgg._sum.availableCopies || 0);
    const issuedVolumes = Math.max(0, totalVolumes - availableVolumes);

    return {
      totalBooks,
      totalCategories,
      activeIssues,
      overdueIssues,
      totalTitles: totalBooks,
      totalVolumes,
      availableVolumes,
      issuedVolumes,
      categoriesCount: totalCategories,
      activeMembers,
      periodicalsCount,
    };
  }

  // ==========================================
  // 1. BOOK CATEGORIES / SECTIONS
  // ==========================================
  async findCategories(tenantId: string) {
    return this.prisma.libraryCategory.findMany({
      where: { tenantId },
      include: {
        _count: { select: { books: true } },
      },
      orderBy: { name: 'asc' },
    });
  }

  async createCategory(tenantId: string, dto: any) {
    const created = await this.prisma.libraryCategory.create({
      data: {
        tenantId,
        name: dto.name,
        description: dto.description || null,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Categories',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Library Category: ${created.name}`,
    });
    return created;
  }

  async updateCategory(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.libraryCategory.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Category not found in this institution');

    const updated = await this.prisma.libraryCategory.update({
      where: { id },
      data: {
        name: dto.name,
        description: dto.description,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Library',
      subModule: 'Categories',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Library Category: ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'description'],
    });
    return updated;
  }

  async deleteCategory(tenantId: string, id: string) {
    const existing = await this.prisma.libraryCategory.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Category not found in this institution');
    const deleted = await this.prisma.libraryCategory.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Categories',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Library Category deleted: ${existing.name}`,
    });
    return deleted;
  }

  // ==========================================
  // 2. BOOKS / OPAC CRUD
  // ==========================================
  async findBooks(tenantId: string, query?: any) {
    const { search, categoryId } = query || {};
    return this.prisma.libraryBook.findMany({
      where: {
        tenantId,
        ...(categoryId && categoryId !== 'All' ? { categoryId } : {}),
        ...(search
          ? {
              OR: [
                { title: { contains: search, mode: 'insensitive' } },
                { author: { contains: search, mode: 'insensitive' } },
                { accessionNo: { contains: search, mode: 'insensitive' } },
                { isbn: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      include: {
        category: true,
        _count: { select: { issues: true } },
      },
      orderBy: { accessionNo: 'asc' },
    });
  }

  async createBook(tenantId: string, dto: any) {
    const total = Number(dto.totalCopies || dto.total_copies || 1);
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['libraryCategory', dto.categoryId || dto.category_id || null, 'Library category']]);
    const created = await this.prisma.libraryBook.create({
      data: {
        tenantId,
        categoryId: dto.categoryId || dto.category_id || null,
        accessionNo: dto.accessionNo || dto.accession_no,
        title: dto.title,
        author: dto.author,
        isbn: dto.isbn || null,
        rackNo: dto.rackNo || dto.rack_no || null,
        totalCopies: total,
        availableCopies: total,
        publisher: dto.publisher || null,
        edition: dto.edition || null,
      },
      include: { category: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Books Catalog',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Book: ${created.title} (${created.accessionNo})`,
    });
    return created;
  }

  async updateBook(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.libraryBook.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Book not found in this institution');

    const total = dto.totalCopies !== undefined ? Number(dto.totalCopies) : (dto.total_copies !== undefined ? Number(dto.total_copies) : undefined);
    let avail = dto.availableCopies !== undefined ? Number(dto.availableCopies) : (dto.available_copies !== undefined ? Number(dto.available_copies) : undefined);
    if (total !== undefined && avail === undefined) {
      const delta = total - Number(existing.totalCopies || 0);
      avail = Math.max(0, Math.min(total, Number(existing.availableCopies || 0) + delta));
    }
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['libraryCategory', dto.categoryId || dto.category_id, 'Library category']]);

    const updated = await this.prisma.libraryBook.update({
      where: { id },
      data: {
        ...(dto.title ? { title: dto.title } : {}),
        ...(dto.author ? { author: dto.author } : {}),
        ...(dto.accessionNo || dto.accession_no ? { accessionNo: dto.accessionNo || dto.accession_no } : {}),
        ...(dto.isbn !== undefined ? { isbn: dto.isbn } : {}),
        ...(dto.rackNo || dto.rack_no ? { rackNo: dto.rackNo || dto.rack_no } : {}),
        ...(dto.categoryId || dto.category_id ? { categoryId: dto.categoryId || dto.category_id } : {}),
        ...(dto.publisher !== undefined ? { publisher: dto.publisher } : {}),
        ...(dto.edition !== undefined ? { edition: dto.edition } : {}),
        ...(total !== undefined ? { totalCopies: total } : {}),
        ...(avail !== undefined ? { availableCopies: avail } : {}),
      },
      include: { category: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Library',
      subModule: 'Books Catalog',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Book: ${updated.title} (${updated.accessionNo})`,
      before: existing,
      after: updated,
      fields: ['title', 'author', 'accessionNo', 'totalCopies', 'availableCopies', 'rackNo'],
    });
    return updated;
  }

  async deleteBook(tenantId: string, id: string) {
    const existing = await this.prisma.libraryBook.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Book not found in this institution');
    const deleted = await this.prisma.libraryBook.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Books Catalog',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Book deleted: ${existing.title} (${existing.accessionNo})`,
      oldValue: existing.title,
    });
    return deleted;
  }

  // ==========================================
  // 3. CIRCULATION DESK (ISSUES & RETURNS)
  // ==========================================
  private buildIssueWhere(tenantId: string, query?: ListQuery) {
    const { status, studentId, search } = query || {};
    const where: any = {
      tenantId,
      ...(status && status !== 'All' && status !== 'ALL' ? { status } : {}),
      ...(studentId ? { studentId } : {}),
    };
    const dateBounds = istDateRangeBounds(query?.from, query?.to);
    if (dateBounds) where.issueDate = dateBounds;
    const searchTerm = String(search || '').trim();
    if (searchTerm) {
      where.OR = [
        { book: { title: { contains: searchTerm, mode: 'insensitive' } } },
        { book: { accessionNo: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async findIssues(tenantId: string, query?: ListQuery) {
    const where = this.buildIssueWhere(tenantId, query);
    const include = {
      book: { include: { category: true } },
      student: { select: { id: true, firstName: true, lastName: true, rollNumber: true, email: true } },
      staff: { select: { id: true, firstName: true, lastName: true, employeeCode: true, designation: true } },
    };
    if (!isPagedRequest(query)) {
      return this.prisma.libraryIssue.findMany({ where, include, orderBy: { issueDate: 'desc' } });
    }
    const { page, pageSize, skip, take, orderBy } = parsePaging(query, ['issueDate', 'dueDate', 'status'], 'issueDate:desc');
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;
    const [items, total, groups] = await Promise.all([
      this.prisma.libraryIssue.findMany({ where, skip, take, orderBy, include }),
      this.prisma.libraryIssue.count({ where }),
      wantCounts ? this.prisma.libraryIssue.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } }) : Promise.resolve(null),
    ]);
    let counts: Record<string, number> | undefined;
    if (groups) {
      counts = {};
      for (const r of groups as any[]) counts[String(r.status || 'ISSUED')] = r._count?._all ?? 0;
    }
    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportIssues(tenantId: string, query?: ListQuery) {
    const where = this.buildIssueWhere(tenantId, query);
    return this.prisma.libraryIssue.findMany({
      where,
      take: 50_001,
      orderBy: { issueDate: 'desc' },
      include: {
        book: { select: { accessionNo: true, title: true } },
        student: { select: { firstName: true, lastName: true, rollNumber: true } },
        staff: { select: { firstName: true, lastName: true, employeeCode: true } },
      },
    });
  }

  async issueBook(tenantId: string, dto: any) {
    const book = await this.prisma.libraryBook.findFirst({
      where: { id: dto.bookId || dto.book_id, tenantId },
    });

    if (!book || book.availableCopies <= 0) {
      throw new BadRequestException('Selected book is out of stock / unavailable for circulation.');
    }

    const settings = await this.prisma.librarySetting.findUnique({ where: { tenantId } });
    const studentId = dto.studentId || dto.staff_id ? null : (dto.studentId || dto.student_id || null);
    const staffId = dto.staffId || dto.staff_id || null;
    const isStaff = Boolean(staffId);
    const maxBooks = isStaff ? Number(settings?.staffMaxBooks ?? 10) : Number(settings?.studentMaxBooks ?? 3);
    const loanDays = isStaff ? Number(settings?.staffLoanDays ?? 30) : Number(settings?.studentLoanDays ?? 14);
    const maxUnpaidFine = Number(settings?.maxUnpaidFineLimit ?? 500);

    if (studentId || staffId) {
      const [activeCount, unpaidAgg] = await Promise.all([
        this.prisma.libraryIssue.count({
          where: {
            tenantId,
            ...(studentId ? { studentId } : { staffId }),
            status: { in: ['ISSUED', 'OVERDUE'] },
          },
        }),
        this.prisma.libraryIssue.aggregate({
          where: {
            tenantId,
            ...(studentId ? { studentId } : { staffId }),
            fineAmount: { gt: 0 },
            status: { in: ['ISSUED', 'OVERDUE', 'LOST'] },
          },
          _sum: { fineAmount: true },
        }),
      ]);
      if (activeCount >= maxBooks) {
        throw new BadRequestException(`Book limit reached (${activeCount}/${maxBooks} active issues).`);
      }
      const unpaidTotal = Number(unpaidAgg._sum?.fineAmount || 0);
      if (unpaidTotal > maxUnpaidFine) {
        throw new BadRequestException(`Member has unpaid library fines of ₹${unpaidTotal} exceeding limit ₹${maxUnpaidFine}.`);
      }
    }

    const defaultDue = new Date();
    defaultDue.setDate(defaultDue.getDate() + loanDays);
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['staffProfile', dto.staffId || dto.staff_id || null, 'Staff member'], ['studentProfile', dto.studentId || dto.student_id || null, 'Student']]);

    const issue = await this.prisma.libraryIssue.create({
      data: {
        tenantId,
        bookId: book.id,
        studentId: dto.studentId || dto.student_id || null,
        staffId: dto.staffId || dto.staff_id || null,
        issueDate: dto.issueDate || dto.issue_date ? new Date(dto.issueDate || dto.issue_date) : new Date(),
        dueDate: dto.dueDate || dto.due_date ? new Date(dto.dueDate || dto.due_date) : defaultDue,
        status: 'ISSUED',
        remarks: dto.remarks || null,
      },
      include: {
        book: true,
        student: true,
        staff: true,
      },
    });

    await this.prisma.libraryBook.update({
      where: { id: book.id },
      data: { availableCopies: { decrement: 1 } },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Circulation',
      action: 'CREATE',
      recordId: issue.id,
      recordLabel: `Book issued: "${book.title}" → ${issue.student?.rollNumber || issue.staff?.employeeCode || 'Member'}`,
    });

    return issue;
  }

  async returnBook(tenantId: string, issueId: string, fineAmount?: number) {
    const issue = await this.prisma.libraryIssue.findFirst({
      where: { id: issueId, tenantId },
    });

    if (!issue) {
      throw new NotFoundException('Library issue record not found in this institution');
    }
    if (issue.status === 'RETURNED') {
      throw new BadRequestException('This book has already been returned.');
    }

    const settings = await this.prisma.librarySetting.findUnique({ where: { tenantId } });
    const finePerDay = Number(settings?.finePerDay ?? 2);
    const graceDays = Number(settings?.graceDays ?? 0);
    const maxFinePerBook = settings?.maxFinePerBook !== null && settings?.maxFinePerBook !== undefined ? Number(settings.maxFinePerBook) : null;

    const now = new Date();
    const rawOverdueDays =
      issue.dueDate && now.getTime() > new Date(issue.dueDate).getTime()
        ? Math.ceil((now.getTime() - new Date(issue.dueDate).getTime()) / 86400000)
        : 0;
    const chargeableDays = Math.max(0, rawOverdueDays - graceDays);
    let calculatedFine = Math.max(0, chargeableDays * finePerDay);
    if (maxFinePerBook !== null) calculatedFine = Math.min(calculatedFine, maxFinePerBook);
    const finalFine =
      fineAmount !== undefined && fineAmount !== null && Number.isFinite(Number(fineAmount))
        ? Number(fineAmount)
        : calculatedFine;

    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.libraryIssue.updateMany({
        where: { id: issueId, tenantId, status: { not: 'RETURNED' } },
        data: {
          status: 'RETURNED',
          returnDate: now,
          fineAmount: finalFine,
        },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('This book has already been returned.');
      }

      await tx.libraryBook.update({
        where: { id: issue.bookId },
        data: { availableCopies: { increment: 1 } },
      });

      if (finalFine > 0 && issue.studentId) {
        let invoice = await tx.studentInvoice.findFirst({
          where: {
            tenantId,
            studentId: issue.studentId,
            status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
          },
          orderBy: { dueDate: 'asc' },
        });
        if (!invoice) {
          invoice = await tx.studentInvoice.create({
            data: {
              tenantId,
              studentId: issue.studentId,
              invoiceNumber: `FIN-${Date.now().toString().slice(-6)}`,
              title: 'Institutional Fines & Dues',
              totalAmount: finalFine,
              paidAmount: 0,
              balanceAmount: finalFine,
              dueDate: now,
              status: 'PENDING',
            },
          });
        } else {
          await tx.studentInvoice.update({
            where: { id: invoice.id },
            data: {
              totalAmount: Number(invoice.totalAmount) + finalFine,
              balanceAmount: Number(invoice.balanceAmount) + finalFine,
            },
          });
        }
        await (tx as any).invoiceAdjustment.create({
          data: {
            tenantId,
            invoiceId: invoice.id,
            type: 'LIBRARY_FINE',
            amount: finalFine,
            reason: `Library overdue fine (${rawOverdueDays} day(s))`,
            sourceType: 'LIBRARY_ISSUE',
            sourceId: issue.id,
          },
        });
      }

      return tx.libraryIssue.findUnique({
        where: { id: issueId },
        include: { book: true, student: true, staff: true },
      });
    });

    return updated;
  }

  async markLost(tenantId: string, issueId: string, fineAmount?: number) {
    const issue = await this.prisma.libraryIssue.findFirst({
      where: { id: issueId, tenantId },
      include: { book: true },
    });
    if (!issue) {
      throw new NotFoundException('Library issue record not found in this institution');
    }
    if (issue.status === 'RETURNED' || issue.status === 'LOST') {
      throw new BadRequestException(`This book is already marked as ${issue.status}.`);
    }

    const settings = await this.prisma.librarySetting.findUnique({ where: { tenantId } });
    const bookPrice = Number((issue.book as any)?.price || 0);
    const procFee = settings ? Number(settings.processingFee || 0) : 0;
    const defaultLostCharge = bookPrice + procFee;
    const finalFine =
      fineAmount !== undefined && fineAmount !== null && Number.isFinite(Number(fineAmount))
        ? Math.max(0, Number(fineAmount))
        : defaultLostCharge;
    if (
      (fineAmount === undefined || fineAmount === null) &&
      defaultLostCharge <= 0
    ) {
      throw new BadRequestException('Enter a lost-book charge or configure processing fee in Library Settings.');
    }
    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.libraryIssue.updateMany({
        where: { id: issueId, tenantId, status: { notIn: ['RETURNED', 'LOST'] } },
        data: {
          status: 'LOST',
          returnDate: now,
          fineAmount: finalFine,
        },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('This book issue is already closed.');
      }

      if (issue.book) {
        const nextTotal = Math.max(0, (issue.book.totalCopies || 1) - 1);
        const nextAvail = Math.min(nextTotal, issue.book.availableCopies || 0);
        await tx.libraryBook.update({
          where: { id: issue.bookId },
          data: { totalCopies: nextTotal, availableCopies: nextAvail },
        });
      }

      if (finalFine > 0 && issue.studentId) {
        let invoice = await tx.studentInvoice.findFirst({
          where: {
            tenantId,
            studentId: issue.studentId,
            status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
          },
          orderBy: { dueDate: 'asc' },
        });
        if (!invoice) {
          invoice = await tx.studentInvoice.create({
            data: {
              tenantId,
              studentId: issue.studentId,
              invoiceNumber: `FIN-${Date.now().toString().slice(-6)}`,
              title: 'Institutional Fines & Dues',
              totalAmount: finalFine,
              paidAmount: 0,
              balanceAmount: finalFine,
              dueDate: now,
              status: 'PENDING',
            },
          });
        } else {
          await tx.studentInvoice.update({
            where: { id: invoice.id },
            data: {
              totalAmount: Number(invoice.totalAmount) + finalFine,
              balanceAmount: Number(invoice.balanceAmount) + finalFine,
            },
          });
        }
        await (tx as any).invoiceAdjustment.create({
          data: {
            tenantId,
            invoiceId: invoice.id,
            type: 'LIBRARY_FINE',
            amount: finalFine,
            reason: `Lost book charge: ${issue.book?.title || issue.bookId}`,
            sourceType: 'LIBRARY_ISSUE',
            sourceId: issue.id,
          },
        });
      }

      return tx.libraryIssue.findUnique({
        where: { id: issueId },
        include: { book: true, student: true, staff: true },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Circulation',
      action: 'UPDATE',
      recordId: issueId,
      recordLabel: `Marked lost: ${issue.book?.title || issue.bookId} (Charge: ₹${finalFine})`,
    });

    return updated;
  }

  async renewBook(tenantId: string, id: string, extensionDays = 14) {
    const issue = await this.prisma.libraryIssue.findFirst({ where: { id, tenantId } });
    if (!issue) throw new NotFoundException('Issue record not found in this institution');

    const newDueDate = new Date(issue.dueDate);
    newDueDate.setDate(newDueDate.getDate() + extensionDays);

    const updated = await this.prisma.libraryIssue.update({
      where: { id },
      data: {
        dueDate: newDueDate,
        status: 'ISSUED',
        remarks: (issue.remarks ? issue.remarks + ' | ' : '') + `Renewed for +${extensionDays} days on ${new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date())}`,
      },
      include: {
        book: true,
        student: true,
        staff: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Circulation',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Book renewed (+${extensionDays}d): "${updated.book?.title || issue.bookId}"`,
      fieldChanged: 'dueDate',
      oldValue: issue.dueDate?.toISOString().split('T')[0],
      newValue: newDueDate.toISOString().split('T')[0],
    });
    return updated;
  }

  async deleteIssue(tenantId: string, id: string) {
    const issue = await this.prisma.libraryIssue.findFirst({ where: { id, tenantId } });
    if (!issue) throw new NotFoundException('Issue record not found in this institution');

    if (issue.status !== 'RETURNED') {
      await this.prisma.libraryBook.update({
        where: { id: issue.bookId },
        data: { availableCopies: { increment: 1 } },
      });
    }
    const deleted = await this.prisma.libraryIssue.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Circulation',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Circulation issue deleted (#${id})`,
    });
    return deleted;
  }

  // ==========================================
  // 4. MEMBERS MANAGEMENT
  // ==========================================
  private buildMemberWhere(tenantId: string, query?: ListQuery) {
    const { type, status, search } = query || {};
    const where: any = {
      tenantId,
      ...(type && type !== 'All' && type !== 'ALL' ? { memberType: { equals: String(type).trim(), mode: 'insensitive' } } : {}),
      ...(status && status !== 'All' && status !== 'ALL' ? { status: { equals: String(status).trim(), mode: 'insensitive' } } : {}),
    };
    const searchTerm = String(search || '').trim();
    if (searchTerm) {
      where.OR = [
        { cardNo: { contains: searchTerm, mode: 'insensitive' } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { staff: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { staff: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
        { staff: { employeeCode: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async findMembers(tenantId: string, query?: ListQuery) {
    const where = this.buildMemberWhere(tenantId, query);
    const include = {
      student: { select: { id: true, firstName: true, lastName: true, rollNumber: true, email: true, phone: true } },
      staff: { select: { id: true, firstName: true, lastName: true, employeeCode: true, designation: true, phone: true } },
    };
    if (!isPagedRequest(query)) {
      return this.prisma.libraryMember.findMany({ where, include, orderBy: { createdAt: 'desc' } });
    }
    const { page, pageSize, skip, take, orderBy } = parsePaging(query, ['createdAt', 'cardNo', 'memberType'], 'createdAt:desc');
    const [items, total] = await Promise.all([
      this.prisma.libraryMember.findMany({ where, skip, take, orderBy, include }),
      this.prisma.libraryMember.count({ where }),
    ]);
    return pagedResult(items, total, page, pageSize);
  }

  async exportMembers(tenantId: string, query?: ListQuery) {
    const where = this.buildMemberWhere(tenantId, query);
    return this.prisma.libraryMember.findMany({
      where,
      take: 50_001,
      orderBy: { createdAt: 'desc' },
      include: {
        student: { select: { firstName: true, lastName: true, rollNumber: true, email: true, phone: true } },
        staff: { select: { firstName: true, lastName: true, employeeCode: true, designation: true, phone: true } },
      },
    });
  }

  async createMember(tenantId: string, dto: any) {
    const memberType = (dto.memberType || dto.member_type || 'student').toLowerCase();
    const cardNo = dto.cardNo || dto.card_no || `LIB-CARD-${Date.now().toString().slice(-6)}`;

    const created = await this.prisma.libraryMember.create({
      data: {
        tenantId,
        memberType,
        cardNo,
        studentId: memberType === 'student' ? (dto.studentId || dto.student_id) : null,
        staffId: memberType === 'staff' ? (dto.staffId || dto.staff_id) : null,
        maxBooksAllowed: Number(dto.maxBooksAllowed || dto.max_books_allowed || 3),
        validTill: dto.validTill || dto.valid_till ? new Date(dto.validTill || dto.valid_till) : new Date('2027-06-30'),
        status: dto.status || 'active',
      },
      include: { student: true, staff: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Members',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Library Member: ${created.cardNo} (${memberType})`,
    });
    return created;
  }

  async updateMember(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.libraryMember.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Member record not found in this institution');

    const updated = await this.prisma.libraryMember.update({
      where: { id },
      data: {
        ...(dto.maxBooksAllowed || dto.max_books_allowed ? { maxBooksAllowed: Number(dto.maxBooksAllowed || dto.max_books_allowed) } : {}),
        ...(dto.validTill || dto.valid_till ? { validTill: new Date(dto.validTill || dto.valid_till) } : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
      include: { student: true, staff: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Library',
      subModule: 'Members',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Library Member: ${updated.cardNo}`,
      before: existing,
      after: updated,
      fields: ['maxBooksAllowed', 'validTill', 'status'],
    });
    return updated;
  }

  async deleteMember(tenantId: string, id: string) {
    const existing = await this.prisma.libraryMember.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Member record not found in this institution');
    const deleted = await this.prisma.libraryMember.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Members',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Library Member removed: ${existing.cardNo}`,
    });
    return deleted;
  }

  // ==========================================
  // 5. PERIODICALS & JOURNALS
  // ==========================================
  async findPeriodicals(tenantId: string) {
    return this.prisma.libraryPeriodical.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createPeriodical(tenantId: string, dto: any) {
    const created = await this.prisma.libraryPeriodical.create({
      data: {
        tenantId,
        title: dto.title,
        type: dto.type || 'Journal',
        issn: dto.issn || null,
        frequency: dto.frequency || 'Monthly',
        publisher: dto.publisher || null,
        subscriptionStart: dto.subscriptionStart || dto.subscription_start ? new Date(dto.subscriptionStart || dto.subscription_start) : null,
        subscriptionEnd: dto.subscriptionEnd || dto.subscription_end ? new Date(dto.subscriptionEnd || dto.subscription_end) : null,
        annualCost: Number(dto.annualCost || dto.annual_cost || 0),
        status: dto.status || 'Active',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Periodicals',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Periodical: ${created.title} (${created.type})`,
    });
    return created;
  }

  async updatePeriodical(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.libraryPeriodical.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Periodical not found in this institution');

    const updated = await this.prisma.libraryPeriodical.update({
      where: { id },
      data: {
        ...(dto.title ? { title: dto.title } : {}),
        ...(dto.type ? { type: dto.type } : {}),
        ...(dto.issn !== undefined ? { issn: dto.issn } : {}),
        ...(dto.frequency ? { frequency: dto.frequency } : {}),
        ...(dto.publisher !== undefined ? { publisher: dto.publisher } : {}),
        ...(dto.annualCost !== undefined || dto.annual_cost !== undefined ? { annualCost: Number(dto.annualCost ?? dto.annual_cost) } : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Library',
      subModule: 'Periodicals',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Periodical: ${updated.title}`,
      before: existing,
      after: updated,
      fields: ['title', 'type', 'frequency', 'annualCost', 'status'],
    });
    return updated;
  }

  async deletePeriodical(tenantId: string, id: string) {
    const existing = await this.prisma.libraryPeriodical.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Periodical not found in this institution');
    const deleted = await this.prisma.libraryPeriodical.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Periodicals',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Periodical deleted: ${existing.title}`,
    });
    return deleted;
  }

  // ==========================================
  // 6. SUPPLIERS & VENDORS
  // ==========================================
  async findSuppliers(tenantId: string) {
    return this.prisma.librarySupplier.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
    });
  }

  async createSupplier(tenantId: string, dto: any) {
    const created = await this.prisma.librarySupplier.create({
      data: {
        tenantId,
        name: dto.name,
        contactPerson: dto.contactPerson || dto.contact_person || null,
        phone: dto.phone || null,
        email: dto.email || null,
        address: dto.address || null,
        gstin: dto.gstin || null,
        status: dto.status || 'Active',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Suppliers',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Supplier: ${created.name}`,
    });
    return created;
  }

  async updateSupplier(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.librarySupplier.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Supplier not found in this institution');

    const updated = await this.prisma.librarySupplier.update({
      where: { id },
      data: {
        ...(dto.name ? { name: dto.name } : {}),
        ...(dto.contactPerson || dto.contact_person !== undefined ? { contactPerson: dto.contactPerson || dto.contact_person } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
        ...(dto.email !== undefined ? { email: dto.email } : {}),
        ...(dto.address !== undefined ? { address: dto.address } : {}),
        ...(dto.gstin !== undefined ? { gstin: dto.gstin } : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Library',
      subModule: 'Suppliers',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Supplier: ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'contactPerson', 'phone', 'email', 'status'],
    });
    return updated;
  }

  async deleteSupplier(tenantId: string, id: string) {
    const existing = await this.prisma.librarySupplier.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Supplier not found in this institution');
    const deleted = await this.prisma.librarySupplier.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Suppliers',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Supplier deleted: ${existing.name}`,
    });
    return deleted;
  }

  // ==========================================
  // 7. STOCK AUDITS & PHYSICAL INVENTORY
  // ==========================================
  async findStockAudits(tenantId: string) {
    return this.prisma.libraryStockAudit.findMany({
      where: { tenantId },
      orderBy: { auditDate: 'desc' },
    });
  }

  async createStockAudit(tenantId: string, dto: any, recordedBy: { userId: string; name: string }) {
    const auditorName = String(dto.auditorName || dto.auditor_name || '').trim();
    if (!auditorName) throw new BadRequestException('Auditor name is required');

    const created = await this.prisma.libraryStockAudit.create({
      data: {
        tenantId,
        auditDate: dto.auditDate || dto.audit_date ? new Date(dto.auditDate || dto.audit_date) : new Date(),
        auditorName,
        recordedByUserId: recordedBy.userId,
        recordedByName: recordedBy.name,
        totalPhysical: Number(dto.totalPhysical || dto.total_physical || 0),
        verifiedCount: Number(dto.verifiedCount || dto.verified_count || 0),
        missingCount: Number(dto.missingCount || dto.missing_count || 0),
        damagedCount: Number(dto.damagedCount || dto.damaged_count || 0),
        status: dto.status || 'Completed',
        remarks: dto.remarks || null,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Stock Audits',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Stock Audit (${created.auditorName}): ${created.verifiedCount} verified, ${created.missingCount} missing`,
    });
    return created;
  }

  async updateStockAudit(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.libraryStockAudit.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Stock audit not found in this institution');

    const updated = await this.prisma.libraryStockAudit.update({
      where: { id },
      data: {
        ...(dto.auditorName || dto.auditor_name ? { auditorName: dto.auditorName || dto.auditor_name } : {}),
        ...(dto.totalPhysical !== undefined || dto.total_physical !== undefined ? { totalPhysical: Number(dto.totalPhysical ?? dto.total_physical) } : {}),
        ...(dto.verifiedCount !== undefined || dto.verified_count !== undefined ? { verifiedCount: Number(dto.verifiedCount ?? dto.verified_count) } : {}),
        ...(dto.missingCount !== undefined || dto.missing_count !== undefined ? { missingCount: Number(dto.missingCount ?? dto.missing_count) } : {}),
        ...(dto.damagedCount !== undefined || dto.damaged_count !== undefined ? { damagedCount: Number(dto.damagedCount ?? dto.damaged_count) } : {}),
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.remarks !== undefined ? { remarks: dto.remarks } : {}),
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Library',
      subModule: 'Stock Audits',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Stock Audit (${updated.auditorName})`,
      before: existing,
      after: updated,
      fields: ['verifiedCount', 'missingCount', 'damagedCount', 'status'],
    });
    return updated;
  }

  async deleteStockAudit(tenantId: string, id: string) {
    const existing = await this.prisma.libraryStockAudit.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Stock audit not found in this institution');
    const deleted = await this.prisma.libraryStockAudit.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Stock Audits',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Stock Audit deleted (#${id})`,
    });
    return deleted;
  }
}
