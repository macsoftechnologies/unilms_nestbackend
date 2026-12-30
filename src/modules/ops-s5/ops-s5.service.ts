import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { generateQrDataUri, parseDocToken } from '../../common/helpers/qr.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';

@Injectable()
export class OpsS5Service {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ==========================================
  // 1. STUDENT & STAFF ID CARDS
  // ==========================================
  async getIdCardTemplates(tenantId: string) {
    return this.prisma.idCardTemplate.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async saveIdCardTemplate(tenantId: string, dto: any) {
    const data = {
      tenantId,
      audience: String(dto.audience || 'STUDENT').toUpperCase(),
      orientation: String(dto.orientation || 'PORTRAIT').toUpperCase(),
      fieldsJson: dto.fieldsJson || null,
      colour: dto.colour || '#1E3A8A',
      validityText: dto.validityText || null,
      signatureFileId: dto.signatureFileId || null,
      active: dto.active !== false,
    };
    if (dto.id) {
      const existing = await this.prisma.idCardTemplate.findFirst({ where: { id: dto.id, tenantId } });
      if (!existing) throw new NotFoundException('ID card template not found.');
      return this.prisma.idCardTemplate.update({ where: { id: dto.id }, data });
    }
    return this.prisma.idCardTemplate.create({ data });
  }

  async generateIdCards(tenantId: string, query: { audience?: string; sectionId?: string; departmentId?: string }) {
    const audience = String(query.audience || 'STUDENT').toUpperCase();
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, logoUrl: true } });
    const template = await this.prisma.idCardTemplate.findFirst({
      where: { tenantId, audience, active: true },
      orderBy: { updatedAt: 'desc' },
    });
    const frontendBase = process.env.FRONTEND_URL || '';

    if (audience === 'STAFF') {
      const staffList = await this.prisma.staffProfile.findMany({
        where: {
          tenantId,
          ...(query.departmentId ? { departmentId: query.departmentId } : {}),
          status: { equals: 'active', mode: 'insensitive' },
        },
        include: { department: { select: { name: true, code: true } } },
        orderBy: { employeeCode: 'asc' },
      });

      const cards: any[] = [];
      const missingPhotos: any[] = [];
      for (const st of staffList) {
        let token = st.idCardVerificationToken;
        let cardNo = st.idCardNo;
        if (!token || !cardNo) {
          token = token || crypto.randomBytes(16).toString('hex');
          cardNo = cardNo || `ID-STF-${st.employeeCode}`;
          await this.prisma.staffProfile.update({
            where: { id: st.id },
            data: { idCardVerificationToken: token, idCardNo: cardNo, idCardIssuedAt: st.idCardIssuedAt || new Date() },
          });
        }
        if (!st.photoUrl && !st.photoFileId) {
          missingPhotos.push({ id: st.id, code: st.employeeCode, name: `${st.firstName} ${st.lastName || ''}`.trim() });
        }
        const qrDataUri = await generateQrDataUri(`${frontendBase}/verify/${token}`, 96);
        cards.push({
          id: st.id,
          audience: 'STAFF',
          cardNo,
          name: `${st.firstName} ${st.lastName || ''}`.trim(),
          code: st.employeeCode,
          subtitle: st.designation,
          department: st.department?.name || '—',
          bloodGroup: st.bloodGroup || '—',
          phone: st.phone || '—',
          photoUrl: st.photoUrl || (st.photoFileId ? `/api/v1/files/${st.photoFileId}` : null),
          qrDataUri,
        });
      }
      return { tenant, template, cards, missingPhotos };
    }

    const students = await this.prisma.studentProfile.findMany({
      where: {
        tenantId,
        ...(query.sectionId ? { sectionId: query.sectionId } : {}),
        status: { notIn: ['Discontinued', 'Graduated', 'discontinued', 'graduated'] },
      },
      include: {
        program: { select: { name: true, code: true } },
        cohort: { select: { name: true } },
      },
      orderBy: { rollNumber: 'asc' },
      take: 200,
    });

    const cards: any[] = [];
    const missingPhotos: any[] = [];
    for (const s of students) {
      let token = s.idCardVerificationToken;
      let cardNo = s.idCardNo;
      if (!token || !cardNo) {
        token = token || crypto.randomBytes(16).toString('hex');
        cardNo = cardNo || `ID-STU-${s.rollNumber}`;
        await this.prisma.studentProfile.update({
          where: { id: s.id },
          data: { idCardVerificationToken: token, idCardNo: cardNo, idCardIssuedAt: s.idCardIssuedAt || new Date() },
        });
      }
      if (!s.photoUrl && !s.photoFileId) {
        missingPhotos.push({ id: s.id, code: s.rollNumber, name: `${s.firstName} ${s.lastName || ''}`.trim() });
      }
      const qrDataUri = await generateQrDataUri(`${frontendBase}/verify/${token}`, 96);
      cards.push({
        id: s.id,
        audience: 'STUDENT',
        cardNo,
        name: `${s.firstName} ${s.lastName || ''}`.trim(),
        code: s.rollNumber,
        subtitle: s.program?.name || 'Student',
        batch: s.cohort?.name || '—',
        bloodGroup: s.bloodGroup || '—',
        phone: s.parentPhone || s.phone || '—',
        photoUrl: s.photoUrl || (s.photoFileId ? `/api/v1/files/${s.photoFileId}` : null),
        qrDataUri,
      });
    }
    return { tenant, template, cards, missingPhotos };
  }

  // ==========================================
  // 2. HOSTEL ROOM CHANGE
  // ==========================================
  async listHostelRoomChanges(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();
    if (query.studentId) where.studentId = query.studentId;
    const rows = await this.prisma.hostelRoomChange.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    const studentIds = Array.from(new Set(rows.map((r) => r.studentId)));
    const roomIds = Array.from(new Set(rows.flatMap((r) => [r.fromRoomId, r.toRoomId])));
    const [students, rooms] = await Promise.all([
      studentIds.length
        ? this.prisma.studentProfile.findMany({
            where: { id: { in: studentIds } },
            select: { id: true, rollNumber: true, firstName: true, lastName: true },
          })
        : [],
      roomIds.length
        ? this.prisma.hostelRoom.findMany({
            where: { id: { in: roomIds } },
            include: { hostel: { select: { name: true } } },
          })
        : [],
    ]);
    const sMap = new Map<string, any>(students.map((s) => [s.id, s] as [string, any]));
    const rMap = new Map<string, any>(rooms.map((r) => [r.id, r] as [string, any]));
    return rows.map((r) => ({
      ...r,
      student: sMap.get(r.studentId) || null,
      fromRoom: rMap.get(r.fromRoomId) || null,
      toRoom: rMap.get(r.toRoomId) || null,
    }));
  }

  async requestHostelRoomChange(tenantId: string, dto: any, user?: any) {
    if (!dto.studentId || !dto.toRoomId || !String(dto.reason || '').trim()) {
      throw new BadRequestException('studentId, toRoomId, and reason are required.');
    }

    const [alloc, toRoom] = await Promise.all([
      this.prisma.hostelAllocation.findFirst({
        where: { tenantId, studentId: dto.studentId, status: { in: ['ACTIVE', 'Active'] } },
        include: { room: { include: { hostel: true } }, student: true },
      }),
      this.prisma.hostelRoom.findFirst({
        where: { id: dto.toRoomId, tenantId },
        include: { hostel: true },
      }),
    ]);
    if (!alloc) throw new NotFoundException('Active hostel allocation not found for this student.');
    if (!toRoom) throw new NotFoundException('Target hostel room not found.');
    if (alloc.roomId === toRoom.id) throw new BadRequestException('Student is already in that room.');
    if (toRoom.occupied >= toRoom.capacity) {
      throw new BadRequestException('Target room has no free beds.');
    }

    const stuGender = String(alloc.student?.gender || '').toUpperCase();
    const targetType = String(toRoom.hostel?.type || '').toUpperCase();
    if (stuGender && targetType && ((stuGender === 'MALE' && targetType === 'GIRLS') || (stuGender === 'FEMALE' && targetType === 'BOYS'))) {
      throw new BadRequestException(`Gender mismatch: cannot allot ${stuGender} student to ${targetType} hostel.`);
    }

    const requestedBy = String(user?.role || '').toUpperCase() === 'STUDENT' ? 'STUDENT' : 'WARDEN';
    return this.prisma.hostelRoomChange.create({
      data: {
        tenantId,
        studentId: dto.studentId,
        allocationId: alloc.id,
        fromRoomId: alloc.roomId,
        toRoomId: toRoom.id,
        fromBed: alloc.bedNumber || null,
        toBed: dto.toBed || null,
        reason: String(dto.reason).trim(),
        requestedBy,
        status: 'REQUESTED',
        effectiveDate: dto.effectiveDate ? new Date(dto.effectiveDate) : new Date(),
      },
    });
  }

  async decideHostelRoomChange(tenantId: string, id: string, decision: string, user?: any) {
    const req = await this.prisma.hostelRoomChange.findFirst({ where: { id, tenantId } });
    if (!req) throw new NotFoundException('Room change request not found.');
    const next = String(decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED', 'COMPLETED'].includes(next)) {
      throw new BadRequestException('Decision must be APPROVED, REJECTED, or COMPLETED.');
    }

    if (next === 'COMPLETED') {
      return this.prisma.$transaction(async (tx) => {
        const toRoom = await tx.hostelRoom.findFirst({ where: { id: req.toRoomId, tenantId } });
        if (!toRoom || toRoom.occupied >= toRoom.capacity) {
          throw new BadRequestException('Target room is now full.');
        }

        const oldAlloc = await tx.hostelAllocation.findFirst({ where: { id: req.allocationId, tenantId } });
        if (!oldAlloc) throw new NotFoundException('Original allocation not found.');

        await tx.hostelAllocation.update({
          where: { id: oldAlloc.id },
          data: { status: 'TRANSFERRED', allocatedTill: new Date() },
        });
        await tx.hostelRoom.update({
          where: { id: req.fromRoomId },
          data: { occupied: { decrement: 1 } },
        });
        await tx.hostelAllocation.create({
          data: {
            tenantId,
            roomId: req.toRoomId,
            studentId: req.studentId,
            bedNumber: req.toBed || `B-${toRoom.occupied + 1}`,
            status: 'ACTIVE',
          },
        });
        await tx.hostelRoom.update({
          where: { id: req.toRoomId },
          data: { occupied: { increment: 1 } },
        });

        return tx.hostelRoomChange.update({
          where: { id },
          data: { status: 'COMPLETED', decidedBy: user?.id || user?.userId || null, decidedAt: new Date() },
        });
      });
    }

    return this.prisma.hostelRoomChange.update({
      where: { id },
      data: { status: next, decidedBy: user?.id || user?.userId || null, decidedAt: new Date() },
    });
  }

  // ==========================================
  // 3. VEHICLE & DRIVER DOCUMENT EXPIRY
  // ==========================================
  async listVehicleDocuments(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.vehicleId) where.vehicleId = query.vehicleId;
    const docs = await this.prisma.vehicleDocument.findMany({
      where,
      orderBy: { expiresOn: 'asc' },
    });
    const now = new Date();
    return docs.map((d) => {
      const daysLeft = Math.ceil((new Date(d.expiresOn).getTime() - now.getTime()) / 86400000);
      const docStatus = daysLeft < 0 ? 'EXPIRED' : daysLeft <= Number(d.remindDaysBefore || 30) ? 'EXPIRING' : 'VALID';
      return { ...d, daysLeft, docStatus };
    });
  }

  async saveVehicleDocument(tenantId: string, dto: any) {
    if (!dto.docType || !dto.docNumber || !dto.expiresOn) {
      throw new BadRequestException('docType, docNumber, and expiresOn are required.');
    }
    const data = {
      tenantId,
      vehicleId: dto.vehicleId || null,
      driverStaffId: dto.driverStaffId || null,
      docType: String(dto.docType).toUpperCase(),
      docNumber: String(dto.docNumber).trim(),
      issuedOn: dto.issuedOn ? new Date(dto.issuedOn) : null,
      expiresOn: new Date(dto.expiresOn),
      fileId: dto.fileId || null,
      remindDaysBefore: Number(dto.remindDaysBefore ?? 30),
    };
    if (dto.id) {
      const existing = await this.prisma.vehicleDocument.findFirst({ where: { id: dto.id, tenantId } });
      if (!existing) throw new NotFoundException('Document not found.');
      return this.prisma.vehicleDocument.update({ where: { id: dto.id }, data });
    }
    return this.prisma.vehicleDocument.create({ data });
  }

  async deleteVehicleDocument(tenantId: string, id: string) {
    const existing = await this.prisma.vehicleDocument.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Document not found.');
    return this.prisma.vehicleDocument.delete({ where: { id } });
  }

  // ==========================================
  // 4. LIBRARY SETTINGS & LOST / DAMAGED BOOKS
  // ==========================================
  async getLibrarySettings(tenantId: string) {
    const existing = await this.prisma.librarySetting.findUnique({ where: { tenantId } });
    if (existing) return existing;
    return {
      tenantId,
      finePerDay: 2,
      graceDays: 0,
      maxFinePerBook: null,
      studentMaxBooks: 3,
      staffMaxBooks: 10,
      studentLoanDays: 14,
      staffLoanDays: 30,
      maxRenewals: 2,
      lostBookCharge: 'BOOK_PRICE_PLUS_FEE',
      processingFee: 100,
      maxUnpaidFineLimit: 500,
    };
  }

  async saveLibrarySettings(tenantId: string, dto: any) {
    const data = {
      finePerDay: Math.max(0, Number(dto.finePerDay ?? 2)),
      graceDays: Math.max(0, Number(dto.graceDays ?? 0)),
      maxFinePerBook: dto.maxFinePerBook !== undefined && dto.maxFinePerBook !== null && dto.maxFinePerBook !== ''
        ? Number(dto.maxFinePerBook)
        : null,
      studentMaxBooks: Math.max(1, Number(dto.studentMaxBooks ?? 3)),
      staffMaxBooks: Math.max(1, Number(dto.staffMaxBooks ?? 10)),
      studentLoanDays: Math.max(1, Number(dto.studentLoanDays ?? 14)),
      staffLoanDays: Math.max(1, Number(dto.staffLoanDays ?? 30)),
      maxRenewals: Math.max(0, Number(dto.maxRenewals ?? 2)),
      lostBookCharge: String(dto.lostBookCharge || 'BOOK_PRICE_PLUS_FEE').toUpperCase(),
      processingFee: Math.max(0, Number(dto.processingFee ?? 100)),
      maxUnpaidFineLimit: Math.max(0, Number(dto.maxUnpaidFineLimit ?? 500)),
    };
    return this.prisma.librarySetting.upsert({
      where: { tenantId },
      update: data,
      create: { tenantId, ...data },
    });
  }

  async markBookLostOrDamaged(
    tenantId: string,
    issueId: string,
    dto: { condition: 'LOST' | 'DAMAGED'; customCharge?: number; remarks?: string },
    user?: any,
  ) {
    const issue = await this.prisma.libraryIssue.findFirst({
      where: { id: issueId, tenantId },
      include: { book: true },
    });
    if (!issue) throw new NotFoundException('Library issue not found.');
    if (issue.status === 'RETURNED' || issue.status === 'LOST') {
      throw new BadRequestException('Issue is already closed.');
    }

    const cond = String(dto.condition || 'LOST').toUpperCase();
    const settings = await this.getLibrarySettings(tenantId);
    const bookPrice = Number((issue.book as any)?.price || 0);
    const procFee = Number(settings.processingFee || 100);
    const computedCharge =
      dto.customCharge !== undefined && dto.customCharge !== null && Number.isFinite(Number(dto.customCharge))
        ? Number(dto.customCharge)
        : settings.lostBookCharge === 'BOOK_PRICE'
          ? bookPrice
          : bookPrice + procFee;

    const result = await this.prisma.$transaction(async (tx) => {
      let adjId: string | null = null;
      if (issue.studentId && computedCharge > 0) {
        let inv = await tx.studentInvoice.findFirst({
          where: { tenantId, studentId: issue.studentId, status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] } },
          orderBy: { dueDate: 'asc' },
        });
        if (!inv) {
          const invNo = await generateTenantInvoiceNumber(tx, tenantId);
          inv = await tx.studentInvoice.create({
            data: {
              tenantId,
              studentId: issue.studentId,
              invoiceNumber: invNo,
              title: 'Institutional Fines & Dues',
              totalAmount: computedCharge,
              paidAmount: 0,
              balanceAmount: computedCharge,
              dueDate: new Date(),
              status: 'PENDING',
            },
          });
        } else {
          await tx.studentInvoice.update({
            where: { id: inv.id },
            data: {
              totalAmount: Number(inv.totalAmount) + computedCharge,
              balanceAmount: Number(inv.balanceAmount) + computedCharge,
            },
          });
        }
        const adj = await (tx as any).invoiceAdjustment.create({
          data: {
            tenantId,
            invoiceId: inv.id,
            type: 'LIBRARY_FINE',
            amount: computedCharge,
            reason: `${cond} book: "${issue.book?.title || 'Book'}"`,
            sourceType: 'LIBRARY_ISSUE',
            sourceId: issue.id,
            createdBy: user?.id || user?.userId || user?.sub || null,
          },
        });
        adjId = adj.id;
      }

      if (cond === 'LOST') {
        await tx.libraryBook.update({
          where: { id: issue.bookId },
          data: {
            totalCopies: Math.max(0, Number(issue.book?.totalCopies || 1) - 1),
          },
        });
      }

      return tx.libraryIssue.update({
        where: { id: issue.id },
        data: {
          status: cond,
          returnDate: new Date(),
          fineAmount: computedCharge,
          chargeAmount: computedCharge,
          chargeAdjustmentId: adjId,
          remarks: dto.remarks || `${cond} book charged ₹${computedCharge}`,
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Library',
      subModule: 'Circulation',
      action: 'UPDATE',
      recordId: issue.id,
      newValue: { status: cond, chargeAmount: computedCharge },
      performedBy: user?.email || user?.name || 'Librarian',
    });

    return result;
  }

  // ==========================================
  // 5. PUBLIC QR VERIFICATION (/verify/:token)
  // ==========================================
  async verifyPublicToken(token: string) {
    const clean = String(token || '').trim();
    if (!clean) throw new NotFoundException('Verification token missing.');

    const signed = parseDocToken(clean);
    if (signed?.kind === 'ht' && signed.parts.length === 2) {
      const [studentId, examId] = signed.parts;
      const [stu, exam] = await Promise.all([
        this.prisma.studentProfile.findFirst({
          where: { id: studentId },
          include: { tenant: { select: { name: true } }, program: { select: { name: true } } },
        }),
        this.prisma.exam.findFirst({ where: { id: examId } }),
      ]);
      if (!stu || !exam || exam.tenantId !== stu.tenantId) throw new NotFoundException('Verification record not found.');
      const app = await this.prisma.studentExamRegistration.findFirst({
        where: { tenantId: stu.tenantId, studentId, examId },
        select: { hallTicketNumber: true, status: true, createdAt: true },
      });
      const active = !['Discontinued', 'discontinued'].includes(stu.status);
      return {
        valid: active,
        status: active ? 'VALID' : 'REVOKED',
        documentType: 'HALL_TICKET',
        documentNumber: app?.hallTicketNumber || stu.rollNumber,
        holderName: `${stu.firstName} ${stu.lastName || ''}`.trim(),
        programName: stu.program?.name || null,
        examName: (exam as any).title || (exam as any).name || null,
        issuedAt: app?.createdAt || null,
        institutionName: stu.tenant?.name || 'Institution',
      };
    }
    if (signed?.kind === 'rc' && signed.parts.length === 1) {
      const payment: any = await this.prisma.feePayment.findFirst({
        where: { id: signed.parts[0] },
        include: {
          tenant: { select: { name: true } },
          invoice: { include: { student: { select: { firstName: true, lastName: true } } } },
        },
      });
      if (!payment) throw new NotFoundException('Verification record not found.');
      const cancelled = String(payment.status || '').toUpperCase() === 'CANCELLED';
      return {
        valid: !cancelled,
        status: cancelled ? 'CANCELLED' : 'VALID',
        documentType: 'FEE_RECEIPT',
        documentNumber: payment.receiptNumber,
        holderName: `${payment.invoice?.student?.firstName || ''} ${payment.invoice?.student?.lastName || ''}`.trim() || 'Student',
        amount: Number(payment.amountPaid || 0),
        issuedAt: payment.paidAt || payment.createdAt,
        institutionName: payment.tenant?.name || 'Institution',
      };
    }

    const transcript = await this.prisma.transcriptIssue.findFirst({
      where: { verificationToken: clean },
      include: { tenant: { select: { name: true } } },
    });
    if (transcript) {
      const snap: any = transcript.snapshotJson || {};
      return {
        valid: transcript.status === 'ACTIVE',
        status: transcript.status,
        documentType: transcript.kind,
        documentNumber: transcript.documentNo,
        holderName: snap.studentName || 'Student',
        programName: snap.programName || null,
        issuedAt: transcript.issuedAt,
        institutionName: transcript.tenant?.name || 'Institution',
      };
    }

    const student = await this.prisma.studentProfile.findFirst({
      where: { idCardVerificationToken: clean },
      include: { tenant: { select: { name: true } }, program: { select: { name: true } } },
    });
    if (student) {
      const active = !['Discontinued', 'discontinued'].includes(student.status);
      return {
        valid: active,
        status: active ? 'VALID' : 'REVOKED',
        documentType: 'STUDENT_ID_CARD',
        documentNumber: student.idCardNo || student.rollNumber,
        holderName: `${student.firstName} ${student.lastName || ''}`.trim(),
        programName: student.program?.name || null,
        issuedAt: student.idCardIssuedAt,
        institutionName: student.tenant?.name || 'Institution',
      };
    }

    const staff = await this.prisma.staffProfile.findFirst({
      where: { idCardVerificationToken: clean },
      include: { tenant: { select: { name: true } } },
    });
    if (staff) {
      const active = String(staff.status || '').toLowerCase() === 'active';
      return {
        valid: active,
        status: active ? 'VALID' : 'REVOKED',
        documentType: 'STAFF_ID_CARD',
        documentNumber: staff.idCardNo || staff.employeeCode,
        holderName: `${staff.firstName} ${staff.lastName || ''}`.trim(),
        issuedAt: staff.idCardIssuedAt,
        institutionName: staff.tenant?.name || 'Institution',
      };
    }

    throw new NotFoundException('Verification record not found.');
  }
}
