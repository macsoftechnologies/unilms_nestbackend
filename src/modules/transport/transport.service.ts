import { Injectable, NotFoundException, BadRequestException, InternalServerErrorException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';
import { ListQuery, parsePaging, isPagedRequest, pagedResult } from '../../common/helpers/paging.helper';

@Injectable()
export class TransportService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ==========================================
  // 1. FLEET VEHICLES
  // ==========================================
  async findVehicles(tenantId: string) {
    return this.prisma.transportVehicle.findMany({
      where: { tenantId },
      include: {
        routes: { select: { id: true, routeNumber: true, routeName: true } },
        logs: { select: { id: true, amount: true, expenseHead: true } },
      },
      orderBy: { vehicleNo: 'asc' },
    });
  }

  async createVehicle(tenantId: string, dto: any) {
    const gpsTrackingId = dto.gpsTrackingId || dto.gps_tracking_id || null;
    const created = await this.prisma.transportVehicle.create({
      data: {
        tenantId,
        vehicleNo: dto.vehicleNo || dto.vehicle_no,
        type: dto.type || 'Bus',
        capacity: Number(dto.capacity || 50),
        modelYear: dto.modelYear || dto.model_year || null,
        fuelType: dto.fuelType || dto.fuel_type || 'Diesel',
        driverName: dto.driverName || dto.driver_name || null,
        driverPhone: dto.driverPhone || dto.driver_phone || null,
        gpsTrackingId,
        insuranceExpiry: dto.insuranceExpiry || dto.insurance_expiry ? new Date(dto.insuranceExpiry || dto.insurance_expiry) : null,
        permitExpiry: dto.permitExpiry || dto.permit_expiry ? new Date(dto.permitExpiry || dto.permit_expiry) : null,
        status: dto.status || 'In Service',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Vehicles',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Vehicle: ${created.vehicleNo} (${created.type})`,
    });
    return created;
  }

  async updateVehicle(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.transportVehicle.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Vehicle not found in this institution');

    const updated = await this.prisma.transportVehicle.update({
      where: { id },
      data: {
        ...(dto.vehicleNo || dto.vehicle_no ? { vehicleNo: dto.vehicleNo || dto.vehicle_no } : {}),
        ...(dto.type ? { type: dto.type } : {}),
        ...(dto.capacity !== undefined ? { capacity: Number(dto.capacity) } : {}),
        ...(dto.modelYear || dto.model_year ? { modelYear: dto.modelYear || dto.model_year } : {}),
        ...(dto.fuelType || dto.fuel_type ? { fuelType: dto.fuelType || dto.fuel_type } : {}),
        ...(dto.driverName !== undefined ? { driverName: dto.driverName } : {}),
        ...(dto.driverPhone !== undefined ? { driverPhone: dto.driverPhone } : {}),
        ...(dto.gpsTrackingId !== undefined ? { gpsTrackingId: dto.gpsTrackingId || null } : {}),
        ...(dto.insuranceExpiry !== undefined || dto.insurance_expiry !== undefined
          ? { insuranceExpiry: dto.insuranceExpiry || dto.insurance_expiry ? new Date(dto.insuranceExpiry || dto.insurance_expiry) : null }
          : {}),
        ...(dto.permitExpiry !== undefined || dto.permit_expiry !== undefined
          ? { permitExpiry: dto.permitExpiry || dto.permit_expiry ? new Date(dto.permitExpiry || dto.permit_expiry) : null }
          : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Transport',
      subModule: 'Vehicles',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Vehicle: ${updated.vehicleNo}`,
      before: existing,
      after: updated,
      fields: ['vehicleNo', 'type', 'capacity', 'driverName', 'driverPhone', 'status'],
    });
    return updated;
  }

  async deleteVehicle(tenantId: string, id: string) {
    const existing = await this.prisma.transportVehicle.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Vehicle not found in this institution');
    const deleted = await this.prisma.transportVehicle.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Vehicles',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Vehicle deleted: ${existing.vehicleNo}`,
      oldValue: existing.vehicleNo,
    });
    return deleted;
  }

  // ==========================================
  // 2. BUS ROUTES
  // ==========================================
  async findRoutes(tenantId: string) {
    return this.prisma.transportRoute.findMany({
      where: { tenantId },
      include: {
        vehicle: true,
        stops: { orderBy: { sequence: 'asc' } },
        subscriptions: { select: { id: true, status: true } },
      },
      orderBy: { routeNumber: 'asc' },
    });
  }

  async createRoute(tenantId: string, dto: any) {
    let routeNumber = dto.routeNumber || dto.route_number || dto.id;
    if (!routeNumber) {
      const seqRows = await this.prisma.$queryRaw<Array<{ seq: bigint }>>`SELECT nextval('transport_route_seq')::bigint AS seq`;
      routeNumber = `R-${String(Number(seqRows?.[0]?.seq || 1)).padStart(4, '0')}`;
    }
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['transportVehicle', dto.vehicleId || dto.vehicle_id || null, 'Vehicle']]);
    const created = await this.prisma.transportRoute.create({
      data: {
        tenantId,
        vehicleId: dto.vehicleId || dto.vehicle_id || null,
        routeNumber,
        routeName: dto.routeName || dto.name,
        startPoint: dto.startPoint || dto.start_point,
        endPoint: dto.endPoint || dto.end_point || 'Campus Main Terminal',
        departureMorning: dto.departureMorning || dto.departure_morning || '07:15 AM',
        departureEvening: dto.departureEvening || dto.departure_evening || '04:45 PM',
        totalKm: Number(dto.totalKm || dto.total_km || 25.0),
        status: dto.status || 'Active',
      },
      include: {
        vehicle: true,
        stops: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Routes',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Route ${created.routeNumber}: ${created.routeName}`,
    });
    return created;
  }

  async updateRoute(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.transportRoute.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Route not found in this institution');
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['transportVehicle', dto.vehicleId || dto.vehicle_id, 'Vehicle']]);

    const updated = await this.prisma.transportRoute.update({
      where: { id },
      data: {
        ...(dto.vehicleId !== undefined
          ? { vehicleId: dto.vehicleId || null }
          : dto.vehicle_id !== undefined
            ? { vehicleId: dto.vehicle_id || null }
            : {}),
        ...(dto.routeNumber || dto.route_number || dto.id ? { routeNumber: dto.routeNumber || dto.route_number || dto.id } : {}),
        ...(dto.routeName || dto.name ? { routeName: dto.routeName || dto.name } : {}),
        ...(dto.startPoint || dto.start_point ? { startPoint: dto.startPoint || dto.start_point } : {}),
        ...(dto.endPoint || dto.end_point ? { endPoint: dto.endPoint || dto.end_point } : {}),
        ...(dto.departureMorning || dto.departure_morning ? { departureMorning: dto.departureMorning || dto.departure_morning } : {}),
        ...(dto.departureEvening || dto.departure_evening ? { departureEvening: dto.departureEvening || dto.departure_evening } : {}),
        ...(dto.totalKm !== undefined || dto.total_km !== undefined ? { totalKm: Number(dto.totalKm || dto.total_km) } : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
      include: {
        vehicle: true,
        stops: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Transport',
      subModule: 'Routes',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Route ${updated.routeNumber}: ${updated.routeName}`,
      before: existing,
      after: updated,
      fields: ['routeNumber', 'routeName', 'startPoint', 'endPoint', 'vehicleId', 'status'],
    });
    return updated;
  }

  async deleteRoute(tenantId: string, id: string) {
    const existing = await this.prisma.transportRoute.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Route not found in this institution');
    const deleted = await this.prisma.transportRoute.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Routes',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Route deleted: ${existing.routeNumber} (${existing.routeName})`,
      oldValue: existing.routeName,
    });
    return deleted;
  }

  // ==========================================
  // 3. BUS STOPS / HALTS
  // ==========================================
  async findStops(tenantId: string, routeId?: string) {
    return this.prisma.transportStop.findMany({
      where: {
        tenantId,
        ...(routeId ? { routeId } : {}),
      },
      include: {
        route: { select: { id: true, routeNumber: true, routeName: true } },
        subscriptions: { select: { id: true } },
      },
      orderBy: { sequence: 'asc' },
    });
  }

  async createStop(tenantId: string, dto: any) {
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['transportRoute', dto.routeId || dto.route_id, 'Route']]);
    const created = await this.prisma.transportStop.create({
      data: {
        tenantId,
        routeId: dto.routeId || dto.route_id,
        stopName: dto.stopName || dto.name,
        pickupTime: dto.pickupTime || dto.morning_pickup || '07:30 AM',
        dropTime: dto.dropTime || dto.evening_drop || '04:30 PM',
        distanceKm: Number(dto.distanceKm || dto.distance_km || 5.0),
        stopFee: Number(dto.stopFee || dto.annual_fee || 15000),
        sequence: Number(dto.sequence || 1),
      },
      include: {
        route: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Bus Stops',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Stop: ${created.stopName} (Route ${created.route?.routeNumber || created.routeId})`,
    });
    return created;
  }

  async updateStop(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.transportStop.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Stop not found in this institution');
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['transportRoute', dto.routeId || dto.route_id, 'Route']]);

    const updated = await this.prisma.transportStop.update({
      where: { id },
      data: {
        ...(dto.routeId || dto.route_id ? { routeId: dto.routeId || dto.route_id } : {}),
        ...(dto.stopName || dto.name ? { stopName: dto.stopName || dto.name } : {}),
        ...(dto.pickupTime || dto.morning_pickup ? { pickupTime: dto.pickupTime || dto.morning_pickup } : {}),
        ...(dto.dropTime || dto.evening_drop ? { dropTime: dto.dropTime || dto.evening_drop } : {}),
        ...(dto.distanceKm !== undefined || dto.distance_km !== undefined ? { distanceKm: Number(dto.distanceKm || dto.distance_km) } : {}),
        ...(dto.stopFee !== undefined || dto.annual_fee !== undefined ? { stopFee: Number(dto.stopFee || dto.annual_fee) } : {}),
        ...(dto.sequence !== undefined ? { sequence: Number(dto.sequence) } : {}),
      },
      include: {
        route: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Transport',
      subModule: 'Bus Stops',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Stop: ${updated.stopName}`,
      before: existing,
      after: updated,
      fields: ['stopName', 'pickupTime', 'dropTime', 'stopFee', 'sequence'],
    });
    return updated;
  }

  async deleteStop(tenantId: string, id: string) {
    const existing = await this.prisma.transportStop.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Stop not found in this institution');
    const deleted = await this.prisma.transportStop.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Bus Stops',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Stop deleted: ${existing.stopName}`,
      oldValue: existing.stopName,
    });
    return deleted;
  }

  // ==========================================
  // 4. STUDENT BUS SUBSCRIPTIONS / PASSES
  // ==========================================
  private buildSubscriptionWhere(tenantId: string, query?: ListQuery & { routeId?: string; studentId?: string }) {
    const where: any = {
      tenantId,
      ...(query?.routeId && query.routeId !== 'ALL' ? { routeId: query.routeId } : {}),
      ...(query?.studentId ? { studentId: query.studentId } : {}),
      ...(query?.status && query.status !== 'ALL' ? { status: { equals: query.status, mode: 'insensitive' } } : {}),
    };
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { passNumber: { contains: searchTerm, mode: 'insensitive' } },
        { student: { rollNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { firstName: { contains: searchTerm, mode: 'insensitive' } } },
        { student: { lastName: { contains: searchTerm, mode: 'insensitive' } } },
        { route: { routeNumber: { contains: searchTerm, mode: 'insensitive' } } },
        { stop: { stopName: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async findSubscriptions(tenantId: string, routeIdOrQuery?: string | (ListQuery & { routeId?: string; studentId?: string }), studentId?: string) {
    const query: ListQuery & { routeId?: string; studentId?: string } =
      typeof routeIdOrQuery === 'object' ? routeIdOrQuery : { routeId: routeIdOrQuery, studentId };
    const where = this.buildSubscriptionWhere(tenantId, query);
    const include = {
      student: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          rollNumber: true,
          phone: true,
          email: true,
          program: { select: { name: true } },
        },
      },
      route: { select: { id: true, routeNumber: true, routeName: true } },
      stop: { select: { id: true, stopName: true, pickupTime: true, dropTime: true, stopFee: true } },
    };
    if (!isPagedRequest(query)) {
      return this.prisma.transportSubscription.findMany({ where, include, orderBy: { createdAt: 'desc' } });
    }
    const { page, pageSize, skip, take, orderBy } = parsePaging(query, ['createdAt', 'passNumber', 'status'], 'createdAt:desc');
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;
    const [items, total, groups] = await Promise.all([
      this.prisma.transportSubscription.findMany({ where, skip, take, orderBy, include }),
      this.prisma.transportSubscription.count({ where }),
      wantCounts ? this.prisma.transportSubscription.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } }) : Promise.resolve(null),
    ]);
    let counts: Record<string, number> | undefined;
    if (groups) {
      counts = {};
      for (const r of groups as any[]) counts[String(r.status || 'Active')] = r._count?._all ?? 0;
    }
    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportSubscriptions(tenantId: string, query?: ListQuery & { routeId?: string; studentId?: string }) {
    const where = this.buildSubscriptionWhere(tenantId, query);
    return this.prisma.transportSubscription.findMany({
      where,
      take: 50_001,
      orderBy: { createdAt: 'desc' },
      include: {
        student: { select: { firstName: true, lastName: true, rollNumber: true, phone: true } },
        route: { select: { routeNumber: true, routeName: true } },
        stop: { select: { stopName: true, stopFee: true } },
      },
    });
  }

  async createSubscription(tenantId: string, dto: any) {
    let passNumber = dto.passNumber || dto.id;
    if (!passNumber) {
      // Same counter and format as passes issued from approved student requests.
      const seqRows = await this.prisma.$queryRaw<Array<{ seq: bigint }>>`SELECT nextval('transport_pass_number_seq')::bigint AS seq`;
      passNumber = `PASS-${new Date().getUTCFullYear()}-${String(Number(seqRows?.[0]?.seq || 1)).padStart(6, '0')}`;
    }
    const rfidCardNo = dto.rfidCardNo || dto.rfid_card_no || null;
    const activeAy = dto.academicYear ? null : await getActiveAcademicYear(this.prisma, tenantId);
    const fallbackAy = `${new Date().getFullYear()}-${String(new Date().getFullYear() + 1).slice(-2)}`;
    const academicYear = dto.academicYear || activeAy?.name || fallbackAy;
    const studentId = dto.studentId || dto.student_id;
    const routeId = dto.routeId || dto.route_id;
    const stopId = dto.stopId || dto.halt_id;

    const activeHostel = await this.prisma.hostelAllocation.findFirst({
      where: { tenantId, studentId, status: 'ACTIVE' },
    });
    if (activeHostel) {
      throw new BadRequestException(
        'Cannot add to Transport: this student already has an active Hostel allocation. Vacate their hostel bed first.',
      );
    }

    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['transportRoute', routeId, 'Route'], ['transportStop', stopId, 'Stop'], ['studentProfile', studentId, 'Student']]);
    const stopRow = await this.prisma.transportStop.findFirst({
      where: { id: stopId, tenantId },
      select: { stopFee: true },
    });
    const fee = Number(dto.annualFee ?? dto.annual_fee ?? stopRow?.stopFee ?? 0);

    const created = await this.prisma.transportSubscription.create({
      data: {
        tenant: { connect: { id: tenantId } },
        student: { connect: { id: studentId } },
        route: { connect: { id: routeId } },
        stop: { connect: { id: stopId } },
        academicYear,
        rfidCardNo,
        feeStatus: dto.feeStatus || dto.fee_status || (fee > 0 ? 'Invoiced' : 'Free'),
        annualFee: fee,
        validTill: dto.validTill || dto.valid_till ? new Date(dto.validTill || dto.valid_till) : new Date('2027-05-31'),
        passNumber,
        status: dto.status || 'Active',
      },
      include: {
        student: { select: { id: true, firstName: true, lastName: true, rollNumber: true, currentSemester: true } },
        route: true,
        stop: true,
      },
    });

    let invoice: any = null;
    if (fee > 0) {
      const invNum = await generateTenantInvoiceNumber(this.prisma, tenantId);
      invoice = await this.prisma.studentInvoice.create({
        data: {
          tenantId,
          studentId,
          invoiceNumber: invNum,
          title: `Transport Pass (${passNumber}): Route ${created.route?.routeNumber || ''}`,
          academicYear,
          semester: String(created.student?.currentSemester || 1),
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
      module: 'Transport',
      subModule: 'Bus Subscriptions',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Bus Pass ${created.passNumber}: ${created.student?.rollNumber || ''} on ${created.route?.routeNumber || ''}`,
    });
    return { ...created, invoice };
  }

  async updateSubscription(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.transportSubscription.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Subscription not found in this institution');
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['transportRoute', dto.routeId || dto.route_id, 'Route'], ['transportStop', dto.stopId || dto.halt_id, 'Stop']]);

    const updated = await this.prisma.transportSubscription.update({
      where: { id },
      data: {
        ...(dto.routeId || dto.route_id ? { routeId: dto.routeId || dto.route_id } : {}),
        ...(dto.stopId || dto.halt_id ? { stopId: dto.stopId || dto.halt_id } : {}),
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.feeStatus || dto.fee_status ? { feeStatus: dto.feeStatus || dto.fee_status } : {}),
        ...(dto.rfidCardNo || dto.rfid_card_no ? { rfidCardNo: dto.rfidCardNo || dto.rfid_card_no } : {}),
        ...(dto.annualFee !== undefined || dto.annual_fee !== undefined ? { annualFee: Number(dto.annualFee || dto.annual_fee) } : {}),
      },
      include: {
        student: { select: { id: true, firstName: true, lastName: true, rollNumber: true } },
        route: true,
        stop: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Transport',
      subModule: 'Bus Subscriptions',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Bus Pass ${updated.passNumber}`,
      before: existing,
      after: updated,
      fields: ['routeId', 'stopId', 'feeStatus', 'annualFee', 'status'],
    });
    return updated;
  }

  async deleteSubscription(tenantId: string, id: string) {
    const existing = await this.prisma.transportSubscription.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Subscription not found in this institution');
    const deleted = await this.prisma.transportSubscription.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Bus Subscriptions',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Bus Pass deleted: ${existing.passNumber}`,
      oldValue: existing.passNumber,
    });
    return deleted;
  }

  // ==========================================
  // 5. FLEET LOGBOOK & EXPENSES
  // ==========================================
  async findLogs(tenantId: string, vehicleId?: string) {
    return this.prisma.transportLog.findMany({
      where: {
        tenantId,
        ...(vehicleId ? { vehicleId } : {}),
      },
      include: {
        vehicle: { select: { id: true, vehicleNo: true, type: true, driverName: true } },
      },
      orderBy: { expenseDate: 'desc' },
    });
  }

  async createLog(tenantId: string, dto: any) {
    // Linked records must belong to this institution.
    const vehicleId = dto.vehicleId || dto.vehicle_id;
    await assertSameTenant(this.prisma, tenantId, [['transportVehicle', vehicleId, 'Vehicle']]);
    const odometerKm = Number(dto.odometerKm || dto.odometer_km || 0);
    if (odometerKm > 0) {
      const lastLog = await this.prisma.transportLog.findFirst({
        where: { tenantId, vehicleId },
        orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
        select: { odometerKm: true },
      });
      if (lastLog && Number(lastLog.odometerKm || 0) > odometerKm) {
        throw new BadRequestException(
          `Odometer reading (${odometerKm} km) cannot be lower than the previous reading (${lastLog.odometerKm} km).`,
        );
      }
    }
    const created = await this.prisma.transportLog.create({
      data: {
        tenantId,
        vehicleId,
        expenseDate: dto.expenseDate || dto.expense_date ? new Date(dto.expenseDate || dto.expense_date) : new Date(),
        expenseHead: dto.expenseHead || dto.expense_head || 'Fuel',
        amount: Number(dto.amount || 0),
        odometerKm: Number(dto.odometerKm || dto.odometer_km || 0),
        description: dto.description || '',
      },
      include: {
        vehicle: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Logbook & Fuel',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Vehicle Log: ${created.vehicle?.vehicleNo || created.vehicleId} (${created.expenseHead}, ₹${Number(created.amount || 0).toLocaleString('en-IN')})`,
    });
    return created;
  }

  async updateLog(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.transportLog.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Log not found in this institution');
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['transportVehicle', dto.vehicleId || dto.vehicle_id, 'Vehicle']]);

    const updated = await this.prisma.transportLog.update({
      where: { id },
      data: {
        ...(dto.vehicleId !== undefined
          ? { vehicleId: dto.vehicleId || null }
          : dto.vehicle_id !== undefined
            ? { vehicleId: dto.vehicle_id || null }
            : {}),
        ...(dto.expenseDate || dto.expense_date ? { expenseDate: new Date(dto.expenseDate || dto.expense_date) } : {}),
        ...(dto.expenseHead || dto.expense_head ? { expenseHead: dto.expenseHead || dto.expense_head } : {}),
        ...(dto.amount !== undefined ? { amount: Number(dto.amount) } : {}),
        ...(dto.odometerKm !== undefined || dto.odometer_km !== undefined ? { odometerKm: Number(dto.odometerKm || dto.odometer_km) } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
      },
      include: {
        vehicle: true,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Transport',
      subModule: 'Logbook & Fuel',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Vehicle Log: ${updated.expenseHead} (₹${Number(updated.amount || 0).toLocaleString('en-IN')})`,
      before: existing,
      after: updated,
      fields: ['expenseHead', 'amount', 'odometerKm', 'description'],
    });
    return updated;
  }

  async deleteLog(tenantId: string, id: string) {
    const existing = await this.prisma.transportLog.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Log not found in this institution');
    const deleted = await this.prisma.transportLog.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Logbook & Fuel',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Vehicle Log deleted: ${existing.expenseHead} (₹${Number(existing.amount || 0).toLocaleString('en-IN')})`,
    });
    return deleted;
  }

  // ==========================================
  // 6. STUDENT TRANSPORT REQUESTS (Student -> tr_subscriptions Desk)
  // ==========================================
  async getMyRequests(tenantId: string, studentId: string) {
    return this.prisma.transportRequest.findMany({
      where: { tenantId, studentId },
      include: {
        route: { select: { id: true, routeNumber: true, routeName: true, annualFee: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createTransportRequest(
    tenantId: string,
    studentId: string,
    dto: { routeId: string; stopId?: string; academicYear?: string; reason?: string },
  ) {
    if (!dto?.routeId) {
      throw new BadRequestException('Route is required.');
    }
    const route = await this.prisma.transportRoute.findFirst({
      where: { id: dto.routeId, tenantId },
      select: { id: true, routeNumber: true, routeName: true },
    });
    if (!route) throw new NotFoundException('Transport route not found.');

    if (dto?.stopId) {
      const stop = await this.prisma.transportStop.findFirst({
        where: { id: dto.stopId, routeId: route.id, tenantId },
        select: { id: true },
      });
      if (!stop) throw new BadRequestException('Selected stop does not belong to the chosen route.');
    }

    const existingOpen = await this.prisma.transportRequest.findFirst({
      where: { tenantId, studentId, status: 'Pending' },
      select: { id: true },
    });
    if (existingOpen) {
      throw new BadRequestException('You already have a Pending transport pass request.');
    }

    const activeSub = await this.prisma.transportSubscription.findFirst({
      where: { tenantId, studentId, status: { in: ['Active', 'ACTIVE'] } },
      select: { id: true },
    });
    if (activeSub) {
      throw new BadRequestException('You already have an active transport subscription.');
    }

    const created = await this.prisma.transportRequest.create({
      data: {
        tenantId,
        studentId,
        routeId: route.id,
        stopId: dto?.stopId || null,
        academicYear: dto?.academicYear
          ? String(dto.academicYear).trim()
          : (await getActiveAcademicYear(this.prisma, tenantId))?.name ||
            `${new Date().getFullYear()}-${String(new Date().getFullYear() + 1).slice(-2)}`,
        reason: dto?.reason ? String(dto.reason).trim() : null,
        status: 'Pending',
      },
      include: {
        route: { select: { id: true, routeNumber: true, routeName: true, annualFee: true } },
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Transport Requests',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Transport Request: Route ${route.routeNumber} (${route.routeName})`,
    });

    return created;
  }

  async cancelTransportRequest(tenantId: string, studentId: string, id: string) {
    const res = await this.prisma.transportRequest.updateMany({
      where: { id, tenantId, studentId, status: 'Pending' },
      data: { status: 'Cancelled' },
    });
    if (res.count === 0) {
      const existing = await this.prisma.transportRequest.findFirst({
        where: { id, tenantId, studentId },
        select: { id: true, status: true },
      });
      if (!existing) throw new NotFoundException('Transport request not found.');
      throw new BadRequestException(`Cannot cancel a transport request that is already ${existing.status}.`);
    }
    return this.prisma.transportRequest.findFirst({ where: { id, tenantId } });
  }

  async getTransportRequests(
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

    const rows = await this.prisma.transportRequest.findMany({
      where,
      include: {
        student: {
          select: {
            id: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            program: { select: { id: true, name: true } },
            cohort: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        },
        route: { select: { id: true, routeNumber: true, routeName: true, annualFee: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const stopIds = Array.from(new Set(rows.map((r) => r.stopId).filter((id): id is string => Boolean(id))));
    const stops = stopIds.length > 0
      ? await this.prisma.transportStop.findMany({
          where: { id: { in: stopIds } },
          select: { id: true, stopName: true, stopFee: true },
        })
      : [];
    const stopMap = new Map(stops.map((s) => [s.id, s]));

    return rows
      .map((r) => ({ ...r, stop: r.stopId ? stopMap.get(r.stopId) || null : null }))
      .sort((a, b) => {
      const aPend = a.status === 'Pending' ? 0 : 1;
      const bPend = b.status === 'Pending' ? 0 : 1;
      if (aPend !== bPend) return aPend - bPend;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }

  async decideTransportRequest(
    tenantId: string,
    user: any,
    id: string,
    dto: { decision: string; stopId?: string; rejectReason?: string },
  ) {
    const decision = String(dto?.decision || '').trim();
    if (decision !== 'Approved' && decision !== 'Rejected') {
      throw new BadRequestException('Decision must be Approved or Rejected.');
    }
    const rejectReason = String(dto?.rejectReason || '').trim();
    if (decision === 'Rejected' && !rejectReason) {
      throw new BadRequestException('Rejection reason is required.');
    }

    const req = await this.prisma.transportRequest.findFirst({
      where: { id, tenantId },
      include: {
        student: { select: { id: true, userId: true, rollNumber: true, firstName: true, lastName: true } },
        route: { select: { id: true, routeNumber: true, routeName: true, annualFee: true } },
      },
    });
    if (!req) throw new NotFoundException('Transport request not found.');
    if (req.status !== 'Pending') {
      throw new BadRequestException(`This transport request is already ${req.status}.`);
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
      : user?.name || user?.email || 'Transport Desk';

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.transportRequest.updateMany({
        where: { id, tenantId, status: 'Pending' },
        data: {
          status: decision,
          decidedByStaffId: staff?.id || null,
          decidedAt: new Date(),
          decisionNote: decision === 'Rejected' ? rejectReason : null,
        },
      });
      if (claim.count !== 1) {
        throw new BadRequestException('This transport request has already been decided or cancelled.');
      }

      let passNumber: string | null = null;
      if (decision === 'Approved') {
        const activeHostel = await tx.hostelAllocation.findFirst({
          where: { tenantId, studentId: req.studentId, status: { in: ['ACTIVE', 'Active', 'active'] } },
          select: { id: true },
        });
        if (activeHostel) {
          throw new BadRequestException(
            'Student has an active hostel allocation. Vacate hostel before approving transport.',
          );
        }
        const targetStopId = dto?.stopId || req.stopId;
        const stop = targetStopId
          ? await tx.transportStop.findFirst({ where: { id: targetStopId, routeId: req.routeId, tenantId } })
          : await tx.transportStop.findFirst({ where: { routeId: req.routeId, tenantId }, orderBy: { sequence: 'asc' } });
        if (!stop) {
          throw new BadRequestException('No bus stop configured for this route.');
        }

        const passSeqRows = await tx.$queryRaw<Array<{ seq: bigint }>>`
          SELECT nextval('transport_pass_number_seq')::bigint AS seq
        `;
        const passRawSeq = passSeqRows?.[0]?.seq;
        if (!passRawSeq) {
          throw new InternalServerErrorException('Failed to generate transport pass number from sequence.');
        }
        const year = new Date().getUTCFullYear();
        passNumber = `PASS-${year}-${String(Number(passRawSeq)).padStart(6, '0')}`;

        const routeFee = Number(req.route?.annualFee ?? 0);
        const fee = routeFee > 0 ? routeFee : Number(stop.stopFee ?? 0);

        const activeAy = req.academicYear ? null : await getActiveAcademicYear(this.prisma, tenantId);
        const fallbackAy = `${new Date().getFullYear()}-${String(new Date().getFullYear() + 1).slice(-2)}`;
        const resolvedYear = req.academicYear || activeAy?.name || fallbackAy;
        const sub = await tx.transportSubscription.create({
          data: {
            tenantId,
            studentId: req.studentId,
            routeId: req.routeId,
            stopId: stop.id,
            academicYear: resolvedYear,
            passNumber,
            annualFee: fee,
            feeStatus: fee > 0 ? 'Invoiced' : 'Free',
            status: 'Active',
          },
        });

        let invoiceId: string | null = null;
        if (fee > 0) {
          const invNum = await generateTenantInvoiceNumber(tx, tenantId);
          const inv = await tx.studentInvoice.create({
            data: {
              tenantId,
              studentId: req.studentId,
              invoiceNumber: invNum,
              title: `Transport Pass (${passNumber}): Route ${req.route?.routeNumber}`,
              academicYear: resolvedYear,
              semester: '1',
              totalAmount: fee,
              paidAmount: 0,
              balanceAmount: fee,
              dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
              status: 'PENDING',
            },
          });
          invoiceId = inv.id;
        }

        await tx.transportRequest.update({
          where: { id },
          data: { stopId: stop.id, subscriptionId: sub.id, invoiceId },
        });
      }

      if (req.student.userId) {
        await tx.notification.create({
          data: {
            tenantId,
            userId: req.student.userId,
            title:
              decision === 'Approved'
                ? `Transport Pass Approved (${passNumber})`
                : 'Transport Request Rejected',
            message:
              decision === 'Approved'
                ? `Your bus pass request for Route ${req.route?.routeNumber} is approved. Pass: ${passNumber}.`
                : `Your transport request was rejected: ${rejectReason}`,
            type: 'transport',
          },
        });
      }

      return tx.transportRequest.findFirst({
        where: { id, tenantId },
        include: {
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
          route: { select: { id: true, routeNumber: true, routeName: true } },
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Transport',
      subModule: 'Transport Requests',
      action: decision === 'Approved' ? 'APPROVE' : 'REJECT',
      recordId: id,
      recordLabel: `${req.student.rollNumber} transport request ${decision}`,
      oldValue: 'Pending',
      newValue: decision,
      performedBy: staffName,
    });

    return updated;
  }
}
