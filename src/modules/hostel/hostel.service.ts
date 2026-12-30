import { Injectable, NotFoundException, BadRequestException, InternalServerErrorException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';
import { ListQuery, parsePaging, isPagedRequest, pagedResult } from '../../common/helpers/paging.helper';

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
        wardenName: dto.wardenName || dto.warden_name || '',
        wardenContact: dto.wardenContact || dto.warden_contact || '',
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

    const [hostel, rooms] = await Promise.all([
      this.prisma.hostel.findFirst({ where: { id: room.hostelId }, select: { capacity: true } }),
      this.prisma.hostelRoom.findMany({ where: { hostelId: room.hostelId, tenantId }, select: { capacity: true } }),
    ]);
    const roomsTotalCap = rooms.reduce((sum, r) => sum + Number(r.capacity || 0), 0);
    if (roomsTotalCap > Number(hostel?.capacity || 0)) {
      await this.prisma.hostel.update({
        where: { id: room.hostelId },
        data: { capacity: roomsTotalCap },
      });
    }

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

    const activeCount = await this.prisma.hostelAllocation.count({
      where: { tenantId, roomId: id, status: { in: ['ACTIVE', 'Active'] } },
    });
    if (activeCount > 0 || existing.occupied > 0) {
      throw new BadRequestException('Cannot delete a room with active student allotments. Vacate students first.');
    }

    const deleted = await this.prisma.$transaction(async (tx) => {
      const removed = await tx.hostelRoom.delete({ where: { id } });
      if (existing.hostelId && existing.capacity > 0) {
        const hostel = await tx.hostel.findUnique({ where: { id: existing.hostelId }, select: { capacity: true } });
        if (hostel) {
          await tx.hostel.update({
            where: { id: existing.hostelId },
            data: { capacity: Math.max(0, Number(hostel.capacity || 0) - Number(existing.capacity || 0)) },
          });
        }
      }
      return removed;
    });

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
  private buildAllocationWhere(tenantId: string, query?: ListQuery & { roomId?: string; studentId?: string }) {
    const where: any = {
      tenantId,
      status: 'ACTIVE',
      ...(query?.roomId && query.roomId !== 'ALL' ? { roomId: query.roomId } : {}),
      ...(query?.studentId ? { studentId: query.studentId } : {}),
    };
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
        { room: { roomNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { room: { hostel: { name: { contains: searchTerm, mode: 'insensitive' } } } },
      ];
    }
    return where;
  }

  async findAllocations(tenantId: string, roomIdOrQuery?: string | (ListQuery & { roomId?: string; studentId?: string }), studentId?: string) {
    const query: ListQuery & { roomId?: string; studentId?: string } =
      typeof roomIdOrQuery === 'object' ? roomIdOrQuery : { roomId: roomIdOrQuery, studentId };
    const where = this.buildAllocationWhere(tenantId, query);
    const include = {
      room: { include: { hostel: true } },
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
    };
    if (!isPagedRequest(query)) {
      return this.prisma.hostelAllocation.findMany({ where, include, orderBy: { createdAt: 'desc' } });
    }
    const { page, pageSize, skip, take, orderBy } = parsePaging(query, ['createdAt'], 'createdAt:desc');
    const [items, total] = await Promise.all([
      this.prisma.hostelAllocation.findMany({ where, skip, take, orderBy, include }),
      this.prisma.hostelAllocation.count({ where }),
    ]);
    return pagedResult(items, total, page, pageSize);
  }

  async exportAllocations(tenantId: string, query?: ListQuery & { roomId?: string; studentId?: string }) {
    const where = this.buildAllocationWhere(tenantId, query);
    return this.prisma.hostelAllocation.findMany({
      where,
      take: 50_001,
      orderBy: { createdAt: 'desc' },
      include: {
        room: { include: { hostel: true } },
        student: { select: { firstName: true, lastName: true, rollNumber: true, program: { select: { name: true } } } },
      },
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

    const result = await this.prisma.$transaction(async (tx) => {
      const freshRoom = await tx.hostelRoom.findFirst({ where: { id: roomId, tenantId } });
      if (!freshRoom) throw new NotFoundException('Hostel room not found in this institution.');

      const existing = await tx.hostelAllocation.findFirst({
        where: { tenantId, studentId, status: 'ACTIVE' },
      });

      const activeInTarget = await tx.hostelAllocation.findMany({
        where: { tenantId, roomId, status: 'ACTIVE' },
        select: { bedNumber: true, studentId: true },
      });

      const occupiedCount = activeInTarget.filter((a) => a.studentId !== studentId).length;
      if (occupiedCount >= freshRoom.capacity) {
        throw new BadRequestException(`Room ${freshRoom.roomNumber} is full (${occupiedCount}/${freshRoom.capacity} beds occupied).`);
      }

      const normBed = (b: any) => String(b || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
      const takenBeds = new Set(activeInTarget.filter((a) => a.studentId !== studentId).map((a) => normBed(a.bedNumber)));
      let chosenBed = String(dto.bedNumber || dto.bed_number || '').trim();
      if (chosenBed && takenBeds.has(normBed(chosenBed))) {
        throw new BadRequestException(`Bed "${chosenBed}" is already occupied in room ${freshRoom.roomNumber}.`);
      }
      if (!chosenBed) {
        for (let b = 1; b <= freshRoom.capacity; b++) {
          const candidate = `Bed ${b}`;
          if (!takenBeds.has(normBed(candidate))) {
            chosenBed = candidate;
            break;
          }
        }
        if (!chosenBed) chosenBed = `Bed ${occupiedCount + 1}`;
      }

      if (existing) {
        await tx.hostelAllocation.update({
          where: { id: existing.id },
          data: { status: 'TRANSFERRED' },
        });
        await tx.hostelRoom.update({
          where: { id: existing.roomId },
          data: { occupied: { decrement: 1 }, status: 'AVAILABLE' },
        });
      }

      const allocation = await tx.hostelAllocation.create({
        data: {
          tenantId,
          roomId,
          studentId,
          bedNumber: chosenBed,
          allocatedTill: dto.allocatedTill ? new Date(dto.allocatedTill) : new Date('2027-05-31'),
          status: 'ACTIVE',
        },
        include: { room: true, student: true },
      });

      const nextOccupied = occupiedCount + 1;
      await tx.hostelRoom.update({
        where: { id: roomId },
        data: {
          occupied: nextOccupied,
          status: nextOccupied >= freshRoom.capacity ? 'OCCUPIED' : 'AVAILABLE',
        },
      });

      const fee = Number(freshRoom.monthlyFee ?? 0);
      let invoice: any = null;
      if (fee > 0) {
        const invNum = await generateTenantInvoiceNumber(tx, tenantId);
        const activeYear = await getActiveAcademicYear(tx, tenantId, true);
        invoice = await tx.studentInvoice.create({
          data: {
            tenantId,
            studentId,
            invoiceNumber: invNum,
            title: `Hostel Fee: Room ${freshRoom.roomNumber}`,
            academicYear: activeYear?.name || String(new Date().getUTCFullYear()),
            semester: String(targetStudent?.currentSemester || 1),
            totalAmount: fee,
            paidAmount: 0,
            balanceAmount: fee,
            dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
            status: 'PENDING',
          },
        });
      }

      return { allocation, invoice };
    });

    const { allocation, invoice } = result;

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
  private buildOutingWhere(tenantId: string, query?: ListQuery & { status?: string; studentId?: string }) {
    const where: any = {
      tenantId,
      ...(query?.status && query.status !== 'all' && query.status !== 'ALL' ? { status: query.status } : {}),
      ...(query?.studentId ? { studentId: query.studentId } : {}),
    };
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { purpose: { contains: searchTerm, mode: 'insensitive' } },
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async findOutings(tenantId: string, statusOrQuery?: string | (ListQuery & { status?: string; studentId?: string }), studentId?: string) {
    const query: ListQuery & { status?: string; studentId?: string } =
      typeof statusOrQuery === 'object' ? statusOrQuery : { status: statusOrQuery, studentId };
    const where = this.buildOutingWhere(tenantId, query);
    const include = {
      student: { select: { id: true, firstName: true, lastName: true, rollNumber: true, phone: true } },
    };
    if (!isPagedRequest(query)) {
      return this.prisma.hostelOuting.findMany({ where, include, orderBy: { outTime: 'desc' } });
    }
    const { page, pageSize, skip, take, orderBy } = parsePaging(query, ['outTime', 'status'], 'outTime:desc');
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;
    const [items, total, groups] = await Promise.all([
      this.prisma.hostelOuting.findMany({ where, skip, take, orderBy, include }),
      this.prisma.hostelOuting.count({ where }),
      wantCounts ? this.prisma.hostelOuting.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } }) : Promise.resolve(null),
    ]);
    let counts: Record<string, number> | undefined;
    if (groups) {
      counts = {};
      for (const r of groups as any[]) counts[String(r.status || 'PENDING')] = r._count?._all ?? 0;
    }
    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportOutings(tenantId: string, query?: ListQuery & { status?: string; studentId?: string }) {
    const where = this.buildOutingWhere(tenantId, query);
    return this.prisma.hostelOuting.findMany({
      where,
      take: 50_001,
      orderBy: { outTime: 'desc' },
      include: { student: { select: { firstName: true, lastName: true, rollNumber: true, phone: true } } },
    });
  }

  async createOuting(tenantId: string, dto: any) {
    const studentId = dto.studentId || dto.student_id;
    await assertSameTenant(this.prisma, tenantId, [['studentProfile', studentId, 'Student']]);

    const created = await this.prisma.hostelOuting.create({
      data: {
        tenantId,
        studentId,
        purpose: dto.purpose || dto.reason || 'General Campus Outing',
        outTime: dto.outTime || dto.out_time ? new Date(dto.outTime || dto.out_time) : new Date(),
        expectedReturnTime: dto.expectedReturnTime || dto.expected_return_time ? new Date(dto.expectedReturnTime || dto.expected_return_time) : null,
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

  // D5: the room types a student can ask for come from this college's own hostel rooms.
  async getRoomOptionsForStudent(tenantId: string, studentId: string) {
    const student = await this.prisma.studentProfile.findFirst({ where: { id: studentId, tenantId }, select: { gender: true } });
    const g = String(student?.gender || '').toUpperCase();
    const rooms = await this.prisma.hostelRoom.findMany({
      where: { tenantId, status: { notIn: ['MAINTENANCE', 'Maintenance', 'CLOSED', 'Closed', 'INACTIVE', 'Inactive'] } },
      select: { roomType: true, capacity: true, occupied: true, monthlyFee: true, hostel: { select: { id: true, name: true, type: true } } },
    });
    const fits = (hostelType: string) => {
      const t = String(hostelType || '').toUpperCase();
      if (!g) return true;
      if (t.startsWith('BOY') || t === 'MALE') return g.startsWith('M');
      if (t.startsWith('GIRL') || t === 'FEMALE') return g.startsWith('F');
      return true; // co-ed or unspecified
    };
    const groups = new Map<string, { hostelId: string; hostelName: string; hostelType: string; roomType: string; monthlyFee: number; freeBeds: number }>();
    for (const r of rooms) {
      if (!r.hostel || !fits(r.hostel.type)) continue;
      const fee = Number(r.monthlyFee || 0);
      const key = `${r.hostel.id}|${r.roomType}|${fee}`;
      const g2 = groups.get(key) || { hostelId: r.hostel.id, hostelName: r.hostel.name, hostelType: r.hostel.type, roomType: r.roomType, monthlyFee: fee, freeBeds: 0 };
      g2.freeBeds += Math.max(0, Number(r.capacity || 0) - Number(r.occupied || 0));
      groups.set(key, g2);
    }
    return Array.from(groups.values()).sort((a, b) => a.hostelName.localeCompare(b.hostelName) || a.monthlyFee - b.monthlyFee);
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

    // D5: when the college has set up rooms, the request must name one of its room types (and hostel).
    const options = await this.getRoomOptionsForStudent(tenantId, studentId);
    if (options.length > 0) {
      const wantType = String(dto?.roomType || '').trim();
      const wantHostel = dto?.preferredHostelId || dto?.hostelId || null;
      const match = options.find((o) => o.roomType === wantType && (!wantHostel || o.hostelId === wantHostel));
      if (!match) {
        throw new BadRequestException('Choose one of the room types offered by your college hostel.');
      }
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
        const activeTransport = await tx.transportSubscription.findFirst({
          where: { tenantId, studentId: req.studentId, status: { in: ['Active', 'ACTIVE', 'active'] } },
          select: { id: true },
        });
        if (activeTransport) {
          throw new BadRequestException(
            'Student has an active transport subscription. Cancel transport before allotting a hostel bed.',
          );
        }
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
        const normBed = (b: any) => String(b || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
        const takenBeds = new Set(
          activeAllocs.map((a) => normBed(a.bedNumber)).filter(Boolean),
        );
        let bedNumber = String(dto?.bedNumber || '').trim();
        if (bedNumber) {
          if (takenBeds.has(normBed(bedNumber))) {
            throw new BadRequestException(`Bed "${bedNumber}" is already occupied in this room.`);
          }
        } else {
          for (let i = 1; i <= room.capacity; i++) {
            const candidate = `Bed-${i}`;
            if (!takenBeds.has(normBed(candidate))) {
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
