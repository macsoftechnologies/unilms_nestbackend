import { Injectable, NotFoundException, BadRequestException, InternalServerErrorException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';

@Injectable()
export class HostelService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // --- HOSTEL BLOCKS ---
  async findHostels(tenantId: string) {
    return this.prisma.hostel.findMany({
      where: { tenantId },
      include: {
        rooms: {
          select: {
            id: true,
            roomNumber: true,
            capacity: true,
            occupied: true,
            status: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });
  }

  async createHostel(tenantId: string, dto: any) {
    const created = await this.prisma.hostel.create({
      data: {
        tenantId,
        name: dto.name,
        type: dto.type || 'BOYS',
        location: dto.location || 'Campus Quadrangle',
        wardenName: dto.wardenName || dto.warden_name || 'Hostel Warden',
        wardenContact: dto.wardenContact || dto.warden_contact || '+91 98450 11001',
        capacity: Number(dto.capacity || 0),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Hostel Blocks',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Hostel Block: ${created.name} (${created.type})`,
    });
    return created;
  }

  async updateHostel(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.hostel.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Hostel block not found in this institution');

    const updated = await this.prisma.hostel.update({
      where: { id },
      data: {
        ...(dto.name ? { name: dto.name } : {}),
        ...(dto.type ? { type: dto.type } : {}),
        ...(dto.location !== undefined ? { location: dto.location } : {}),
        ...(dto.wardenName || dto.warden_name ? { wardenName: dto.wardenName || dto.warden_name } : {}),
        ...(dto.wardenContact || dto.warden_contact ? { wardenContact: dto.wardenContact || dto.warden_contact } : {}),
        ...(dto.capacity ? { capacity: Number(dto.capacity) } : {}),
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Hostel',
      subModule: 'Hostel Blocks',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Hostel Block: ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'type', 'location', 'wardenName', 'wardenContact', 'capacity'],
    });
    return updated;
  }

  async deleteHostel(tenantId: string, id: string) {
    const existing = await this.prisma.hostel.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Hostel block not found in this institution');
    const deleted = await this.prisma.hostel.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Hostel Blocks',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Hostel Block deleted: ${existing.name}`,
      oldValue: existing.name,
    });
    return deleted;
  }

  // --- ROOMS ---
  async findRooms(tenantId: string, hostelId?: string) {
    return this.prisma.hostelRoom.findMany({
      where: {
        tenantId,
        ...(hostelId && hostelId !== 'all' ? { hostelId } : {}),
      },
      include: {
        hostel: { select: { id: true, name: true, type: true } },
        allocations: {
          where: { status: 'ACTIVE' },
          include: { student: { select: { id: true, firstName: true, lastName: true, rollNumber: true, phone: true } } },
        },
      },
      orderBy: { roomNumber: 'asc' },
    });
  }

  async createRoom(tenantId: string, dto: any) {
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['hostel', dto.hostelId || dto.hostel_id, 'Hostel']]);
    const room = await this.prisma.hostelRoom.create({
      data: {
        tenantId,
        hostelId: dto.hostelId || dto.hostel_id,
        roomNumber: dto.roomNumber || dto.room_number,
        floor: dto.floor || '1st Floor',
        roomType: dto.roomType || dto.room_type || 'Double Sharing (AC)',
        capacity: Number(dto.capacity || 2),
        monthlyFee: Number(dto.monthlyFee ?? dto.monthly_fee ?? 0),
        occupied: 0,
        status: 'AVAILABLE',
      },
      include: { hostel: true },
    });

    await this.prisma.hostel.update({
      where: { id: room.hostelId },
      data: { capacity: { increment: room.capacity } },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Rooms',
      action: 'CREATE',
      recordId: room.id,
      recordLabel: `Room ${room.roomNumber} added to ${room.hostel?.name || room.hostelId} (Cap ${room.capacity})`,
    });

    return room;
  }

  async updateRoom(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.hostelRoom.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Hostel room not found in this institution');

    const updated = await this.prisma.hostelRoom.update({
      where: { id },
      data: {
        ...(dto.roomNumber || dto.room_number ? { roomNumber: dto.roomNumber || dto.room_number } : {}),
        ...(dto.floor ? { floor: dto.floor } : {}),
        ...(dto.roomType || dto.room_type ? { roomType: dto.roomType || dto.room_type } : {}),
        ...(dto.capacity ? { capacity: Number(dto.capacity) } : {}),
        ...(dto.monthlyFee !== undefined || dto.monthly_fee !== undefined ? { monthlyFee: Number(dto.monthlyFee ?? dto.monthly_fee ?? 0) } : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Hostel',
      subModule: 'Rooms',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Room ${updated.roomNumber}`,
      before: existing,
      after: updated,
      fields: ['roomNumber', 'floor', 'roomType', 'capacity', 'status'],
    });
    return updated;
  }

  async deleteRoom(tenantId: string, id: string) {
    const existing = await this.prisma.hostelRoom.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Hostel room not found in this institution');
    const deleted = await this.prisma.hostelRoom.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Rooms',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Room deleted: ${existing.roomNumber}`,
      oldValue: existing.roomNumber,
    });
    return deleted;
  }

  // --- ALLOCATIONS ---
  async findAllocations(tenantId: string, roomId?: string, studentId?: string) {
    return this.prisma.hostelAllocation.findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
        ...(roomId ? { roomId } : {}),
        ...(studentId ? { studentId } : {}),
      },
      include: {
        room: {
          include: {
            hostel: true,
          },
        },
        student: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            rollNumber: true,
            email: true,
            phone: true,
            program: { select: { name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private assertHostelGenderMatch(studentGender?: string | null, hostelType?: string | null, hostelName?: string | null) {
    const g = String(studentGender || '').trim().toUpperCase();
    const h = `${String(hostelType || '')} ${String(hostelName || '')}`.trim().toUpperCase();
    if (!g || !h) return;
    const isFemale = g === 'FEMALE' || g === 'F' || g.includes('GIRL') || g.includes('WOMAN');
    const isMale = !isFemale && (g === 'MALE' || g === 'M' || g.includes('BOY') || g.includes('MAN'));
    const isBoysHostel = /\b(BOYS|MEN|MENS|MALE)\b/.test(h) && !/\b(GIRLS|WOMEN|FEMALE|CO-ED|COED)\b/.test(h);
    const isGirlsHostel = /\b(GIRLS|WOMEN|WOMENS|FEMALE|LADIES)\b/.test(h) && !/\b(CO-ED|COED)\b/.test(h);

    if (isFemale && isBoysHostel) {
      throw new BadRequestException(`Gender mismatch: Female students cannot be allotted to "${hostelName || 'Boys Hostel'}".`);
    }
    if (isMale && isGirlsHostel) {
      throw new BadRequestException(`Gender mismatch: Male students cannot be allotted to "${hostelName || 'Girls Hostel'}".`);
    }
  }

  async createAllocation(tenantId: string, dto: any) {
    const studentId = dto.studentId || dto.student_id;
    const roomId = dto.roomId || dto.room_id;

    const [room, targetStudent] = await Promise.all([
      this.prisma.hostelRoom.findFirst({
        where: { id: roomId, tenantId },
        include: { hostel: { select: { id: true, name: true, type: true } } },
      }),
      this.prisma.studentProfile.findFirst({
        where: { id: studentId, tenantId },
        select: { id: true, gender: true, currentSemester: true },
      }),
    ]);
    if (!room) {
      throw new NotFoundException('Hostel room not found in this institution.');
    }
    this.assertHostelGenderMatch(targetStudent?.gender, room.hostel?.type, room.hostel?.name);

    const activeTransport = await this.prisma.transportSubscription.findFirst({
      where: { tenantId, studentId, status: { equals: 'Active', mode: 'insensitive' } },
    });
    if (activeTransport) {
      throw new BadRequestException(
        'Cannot allocate hostel: this student already has an active Transport subscription. Cancel or deactivate their bus pass first.',
      );
    }

    const existing = await this.prisma.hostelAllocation.findFirst({
      where: { tenantId, studentId, status: 'ACTIVE' },
    });

    if (existing) {
      await this.prisma.hostelAllocation.update({
        where: { id: existing.id },
        data: { status: 'TRANSFERRED' },
      });
      await this.prisma.hostelRoom.update({
        where: { id: existing.roomId },
        data: { occupied: { decrement: 1 } },
      });
    }

    const allocation = await this.prisma.hostelAllocation.create({
      data: {
        tenantId,
        roomId,
        studentId,
        bedNumber: dto.bedNumber || dto.bed_number || 'Bed 1',
        allocatedTill: dto.allocatedTill ? new Date(dto.allocatedTill) : new Date('2027-05-31'),
        status: 'ACTIVE',
      },
      include: { room: true, student: true },
    });

    const nextOccupied = room.occupied + 1;
    await this.prisma.hostelRoom.update({
      where: { id: roomId },
      data: {
        occupied: nextOccupied,
        status: nextOccupied >= room.capacity ? 'OCCUPIED' : 'AVAILABLE',
      },
    });

    const fee = Number(room.monthlyFee ?? 0);
    let invoice: any = null;
    if (fee > 0) {
      const invNum = await generateTenantInvoiceNumber(this.prisma, tenantId);
      const [activeYear, studentRow] = await Promise.all([
        getActiveAcademicYear(this.prisma, tenantId, true),
        this.prisma.studentProfile.findFirst({
          where: { id: studentId, tenantId },
          select: { currentSemester: true },
        }),
      ]);
      invoice = await this.prisma.studentInvoice.create({
        data: {
          tenantId,
          studentId,
          invoiceNumber: invNum,
          title: `Hostel Fee: Room ${room.roomNumber}`,
          academicYear: activeYear?.name || String(new Date().getUTCFullYear()),
          semester: String(studentRow?.currentSemester || 1),
          totalAmount: fee,
          paidAmount: 0,
          balanceAmount: fee,
          dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          status: 'PENDING',
        },
      });
    }

    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Room Allocations',
      action: 'CREATE',
      recordId: allocation.id,
      recordLabel: `Room ${room.roomNumber} allocated to ${allocation.student?.rollNumber || studentId} (${allocation.student?.firstName || ''})`.trim(),
    });

    return { ...allocation, invoice };
  }

  async deleteAllocation(tenantId: string, id: string) {
    const allocation = await this.prisma.hostelAllocation.findFirst({
      where: { id, tenantId },
    });

    if (allocation) {
      await this.prisma.hostelAllocation.update({
        where: { id },
        data: { status: 'VACATED', allocatedTill: new Date() },
      });

      await this.prisma.hostelRoom.update({
        where: { id: allocation.roomId },
        data: {
          occupied: { decrement: 1 },
          status: 'AVAILABLE',
        },
      });

      await this.auditService?.log({
        tenantId,
        module: 'Hostel',
        subModule: 'Room Allocations',
        action: 'DELETE',
        recordId: id,
        recordLabel: `Hostel bed vacated for student ${allocation.studentId}`,
        fieldChanged: 'status',
        oldValue: allocation.status,
        newValue: 'VACATED',
      });
    }

    return { success: true };
  }

  // --- OUTINGS & GATEPASSES ---
  async findOutings(tenantId: string, status?: string, studentId?: string) {
    return this.prisma.hostelOuting.findMany({
      where: {
        tenantId,
        ...(status && status !== 'all' ? { status } : {}),
        ...(studentId ? { studentId } : {}),
      },
      include: {
        student: { select: { id: true, firstName: true, lastName: true, rollNumber: true, phone: true } },
      },
      orderBy: { outTime: 'desc' },
    });
  }

  async createOuting(tenantId: string, dto: any) {
    const studentId = dto.studentId || dto.student_id;

    const created = await this.prisma.hostelOuting.create({
      data: {
        tenantId,
        studentId,
        purpose: dto.purpose || dto.reason || 'General Campus Outing',
        outTime: dto.outTime || dto.out_time ? new Date(dto.outTime || dto.out_time) : new Date(),
        parentApproved: dto.parentApproved === true,
        status: dto.status || 'PENDING',
      },
      include: { student: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Outing Passes',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Outing Pass: ${created.student?.rollNumber || studentId} (${created.purpose})`,
    });
    return created;
  }

  async updateOutingStatus(tenantId: string, id: string, status: string) {
    const existing = await this.prisma.hostelOuting.findFirst({
      where: { id, tenantId },
      include: { student: true },
    });
    if (!existing) throw new NotFoundException('Outing record not found in this institution');

    const updated = await this.prisma.hostelOuting.update({
      where: { id },
      data: {
        status,
        ...(status === 'RETURNED' ? { inTime: new Date() } : {}),
      },
      include: { student: true },
    });
    const norm = status.toUpperCase();
    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Outing Passes',
      action: norm === 'APPROVED' ? 'APPROVE' : (norm === 'REJECTED' ? 'REJECT' : 'UPDATE'),
      recordId: id,
      recordLabel: `Outing Pass ${norm}: ${existing.student?.rollNumber || existing.studentId}`,
      fieldChanged: 'status',
      oldValue: existing.status,
      newValue: updated.status,
    });
    return updated;
  }

  async deleteOuting(tenantId: string, id: string) {
    const existing = await this.prisma.hostelOuting.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Outing record not found in this institution');
    const deleted = await this.prisma.hostelOuting.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Outing Passes',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Outing Pass deleted (#${id})`,
    });
    return deleted;
  }

  // --- HOSTEL REQUESTS (Student -> Warden Desk) ---
  async getMyRequests(tenantId: string, studentId: string) {
    return this.prisma.hostelRequest.findMany({
      where: { tenantId, studentId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createHostelRequest(
    tenantId: string,
    studentId: string,
    dto: { hostelId?: string; preferredHostelId?: string; roomType?: string; fromDate?: string; preferences?: string; reason?: string },
  ) {
    const existingOpen = await this.prisma.hostelRequest.findFirst({
      where: { tenantId, studentId, status: 'Pending' },
      select: { id: true },
    });
    if (existingOpen) {
      throw new BadRequestException('You already have a Pending hostel request.');
    }

    const activeAlloc = await this.prisma.hostelAllocation.findFirst({
      where: { tenantId, studentId, status: { in: ['ACTIVE', 'Active'] } },
      select: { id: true },
    });
    if (activeAlloc) {
      throw new BadRequestException('You already have an active hostel room allocation.');
    }

    const fromDate = dto?.fromDate ? new Date(dto.fromDate) : new Date();
    if (Number.isNaN(fromDate.getTime())) {
      throw new BadRequestException('Invalid move-in date.');
    }

    const created = await this.prisma.hostelRequest.create({
      data: {
        tenantId,
        studentId,
        preferredHostelId: dto?.preferredHostelId || dto?.hostelId || null,
        roomType: String(dto?.roomType || 'Double Sharing').trim(),
        fromDate,
        reason: dto?.reason || dto?.preferences ? String(dto?.reason || dto?.preferences).trim() : null,
        status: 'Pending',
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Hostel Requests',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Hostel Request (${created.roomType})`,
    });

    return created;
  }

  async cancelHostelRequest(tenantId: string, studentId: string, id: string) {
    const res = await this.prisma.hostelRequest.updateMany({
      where: { id, tenantId, studentId, status: 'Pending' },
      data: { status: 'Cancelled' },
    });
    if (res.count === 0) {
      const existing = await this.prisma.hostelRequest.findFirst({
        where: { id, tenantId, studentId },
        select: { id: true, status: true },
      });
      if (!existing) throw new NotFoundException('Hostel request not found.');
      throw new BadRequestException(`Cannot cancel a hostel request that is already ${existing.status}.`);
    }
    return this.prisma.hostelRequest.findFirst({ where: { id, tenantId } });
  }

  async getHostelRequests(
    tenantId: string,
    query?: { programId?: string; cohortId?: string; sectionId?: string; status?: string },
  ) {
    const studentWhere: any = {};
    if (query?.sectionId) studentWhere.sectionId = query.sectionId;
    if (query?.cohortId) studentWhere.cohortId = query.cohortId;
    if (query?.programId) studentWhere.programId = query.programId;

    const where: any = { tenantId };
    if (Object.keys(studentWhere).length > 0) where.student = studentWhere;
    if (query?.status && query.status !== 'All') where.status = query.status;

    const rows = await this.prisma.hostelRequest.findMany({
      where,
      include: {
        student: {
          select: {
            id: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            email: true,
            programId: true,
            cohortId: true,
            sectionId: true,
            program: { select: { id: true, name: true, code: true } },
            cohort: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return rows.sort((a, b) => {
      const aPend = a.status === 'Pending' ? 0 : 1;
      const bPend = b.status === 'Pending' ? 0 : 1;
      if (aPend !== bPend) return aPend - bPend;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }

  async decideHostelRequest(
    tenantId: string,
    user: any,
    id: string,
    dto: { decision: string; roomId?: string; bedNumber?: string; rejectReason?: string },
  ) {
    const decision = String(dto?.decision || '').trim();
    if (decision !== 'Approved' && decision !== 'Rejected') {
      throw new BadRequestException('Decision must be Approved or Rejected.');
    }
    const rejectReason = String(dto?.rejectReason || '').trim();
    if (decision === 'Rejected' && !rejectReason) {
      throw new BadRequestException('Rejection reason is required.');
    }

    const req = await this.prisma.hostelRequest.findFirst({
      where: { id, tenantId },
      include: {
        student: { select: { id: true, userId: true, rollNumber: true, firstName: true, lastName: true } },
      },
    });
    if (!req) {
      throw new NotFoundException('Hostel request not found.');
    }
    if (req.status !== 'Pending') {
      throw new BadRequestException(`This hostel request is already ${req.status}.`);
    }

    const userId = user?.id || user?.userId || user?.sub;
    const staff = userId
      ? await this.prisma.staffProfile.findFirst({
          where: { tenantId, userId },
          select: { id: true, firstName: true, lastName: true },
        })
      : null;
    const staffName = staff
      ? `${staff.firstName} ${staff.lastName || ''}`.trim()
      : user?.name || user?.email || 'Hostel Warden';

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.hostelRequest.updateMany({
        where: { id, tenantId, status: 'Pending' },
        data: {
          status: decision,
          decidedByStaffId: staff?.id || null,
          decidedAt: new Date(),
          decisionNote: decision === 'Rejected' ? rejectReason : null,
        },
      });
      if (claim.count !== 1) {
        throw new BadRequestException('This hostel request has already been decided or cancelled.');
      }

      let allocationId: string | null = null;
      let invoiceId: string | null = null;
      let roomLabel = '';

      if (decision === 'Approved') {
        const targetRoomId = dto?.roomId;
        if (!targetRoomId) {
          throw new BadRequestException('Please select a hostel room to allot.');
        }

        const [room, reqStudent] = await Promise.all([
          tx.hostelRoom.findFirst({
            where: { id: targetRoomId, tenantId },
            include: { hostel: { select: { id: true, name: true, type: true } } },
          }),
          tx.studentProfile.findFirst({
            where: { id: req.studentId, tenantId },
            select: { id: true, gender: true },
          }),
        ]);
        if (!room) {
          throw new NotFoundException('Selected hostel room not found.');
        }
        this.assertHostelGenderMatch(reqStudent?.gender, room.hostel?.type, room.hostel?.name);

        const seatRes = await tx.$executeRaw`
          UPDATE "hostel_rooms"
          SET "occupied" = "occupied" + 1
          WHERE "id" = ${room.id}::uuid AND "tenantId" = ${tenantId}::uuid AND "occupied" < "capacity"
        `;
        if (seatRes !== 1) {
          throw new BadRequestException('Selected hostel room has no free beds available.');
        }

        await tx.hostelRoom.updateMany({
          where: { id: room.id, occupied: { gte: room.capacity } },
          data: { status: 'OCCUPIED' },
        });

        const activeAllocs = await tx.hostelAllocation.findMany({
          where: { tenantId, roomId: room.id, status: { in: ['ACTIVE', 'Active'] } },
          select: { bedNumber: true },
        });
        const takenBeds = new Set(
          activeAllocs.map((a) => String(a.bedNumber || '').trim().toLowerCase()).filter(Boolean),
        );
        let bedNumber = String(dto?.bedNumber || '').trim();
        if (bedNumber) {
          if (takenBeds.has(bedNumber.toLowerCase())) {
            throw new BadRequestException(`Bed "${bedNumber}" is already occupied in this room.`);
          }
        } else {
          for (let i = 1; i <= room.capacity; i++) {
            const candidate = `Bed-${i}`;
            if (!takenBeds.has(candidate.toLowerCase())) {
              bedNumber = candidate;
              break;
            }
          }
          if (!bedNumber) {
            throw new BadRequestException('No free beds available in this room.');
          }
        }

        const alloc = await tx.hostelAllocation.create({
          data: {
            tenantId,
            studentId: req.studentId,
            roomId: room.id,
            bedNumber,
            status: 'ACTIVE',
          },
        });
        allocationId = alloc.id;
        roomLabel = `${room.hostel?.name || 'Hostel'} Room ${room.roomNumber} (${bedNumber})`;

        const fee = Number(room.monthlyFee ?? 0);
        if (fee > 0) {
          const invNum = await generateTenantInvoiceNumber(tx, tenantId);
          const [activeYear, studentRow] = await Promise.all([
            getActiveAcademicYear(tx, tenantId, true),
            tx.studentProfile.findFirst({
              where: { id: req.studentId, tenantId },
              select: { currentSemester: true },
            }),
          ]);
          if (!activeYear) {
            throw new BadRequestException('Set an active academic year first.');
          }
          const currentAcadYear = activeYear.name;
          const currentSem = String(studentRow?.currentSemester || 1);
          const inv = await tx.studentInvoice.create({
            data: {
              tenantId,
              studentId: req.studentId,
              invoiceNumber: invNum,
              title: `Hostel Fee: ${roomLabel}`,
              academicYear: currentAcadYear,
              semester: currentSem,
              totalAmount: fee,
              paidAmount: 0,
              balanceAmount: fee,
              dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
              status: 'PENDING',
            },
          });
          invoiceId = inv.id;
        }

        await tx.hostelRequest.update({
          where: { id },
          data: {
            allocationId,
            invoiceId,
          },
        });
      }

      if (req.student.userId) {
        await tx.notification.create({
          data: {
            tenantId,
            userId: req.student.userId,
            title:
              decision === 'Approved'
                ? 'Hostel Request Approved'
                : 'Hostel Request Rejected',
            message:
              decision === 'Approved'
                ? `Your hostel request has been approved. Allotted: ${roomLabel}.`
                : `Your hostel request was rejected: ${rejectReason}`,
            type: 'hostel',
          },
        });
      }

      return tx.hostelRequest.findFirst({
        where: { id, tenantId },
        include: {
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Hostel',
      subModule: 'Hostel Requests',
      action: decision === 'Approved' ? 'APPROVE' : 'REJECT',
      recordId: id,
      recordLabel: `${req.student.rollNumber} hostel request ${decision}`,
      oldValue: 'Pending',
      newValue: decision,
      performedBy: staffName,
    });

    return updated;
  }
}
