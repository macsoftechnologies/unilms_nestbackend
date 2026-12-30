import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UnauthorizedException,
  ForbiddenException,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { TransportService } from './transport.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Campus Facilities: Transport')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('transport')
export class TransportController {
  constructor(private readonly transportService: TransportService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for transport operations.');
    return id;
  }

  // ==========================================
  // 1. FLEET VEHICLES
  // ==========================================
  @Get('vehicles')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List institutional fleet vehicles & buses' })
  async findVehicles(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.findVehicles(tenantId);
  }

  @Post('vehicles')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Register new vehicle into fleet' })
  async createVehicle(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.createVehicle(tenantId, dto);
  }

  @Put('vehicles/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update fleet vehicle details' })
  async updateVehicle(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.updateVehicle(tenantId, id, dto);
  }

  @Delete('vehicles/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Decommission/Delete fleet vehicle' })
  async deleteVehicle(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.deleteVehicle(tenantId, id);
  }

  // ==========================================
  // 2. BUS ROUTES
  // ==========================================
  @Get('routes')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'List transport bus routes & stops' })
  async findRoutes(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.findRoutes(tenantId);
  }

  @Post('routes')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create new bus route' })
  async createRoute(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.createRoute(tenantId, dto);
  }

  @Put('routes/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update bus route information' })
  async updateRoute(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.updateRoute(tenantId, id, dto);
  }

  @Delete('routes/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete bus route' })
  async deleteRoute(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.deleteRoute(tenantId, id);
  }

  // ==========================================
  // 3. BUS STOPS / HALTS
  // ==========================================
  @Get('stops')
  @ApiOperation({ summary: 'List bus halts and pickup timings' })
  async findStops(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query('routeId') routeId?: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.findStops(tenantId, routeId);
  }

  @Post('stops')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Add stop to bus route' })
  async createStop(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.createStop(tenantId, dto);
  }

  @Put('stops/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update bus halt / stop' })
  async updateStop(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.updateStop(tenantId, id, dto);
  }

  @Delete('stops/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete bus halt' })
  async deleteStop(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.deleteStop(tenantId, id);
  }

  // ==========================================
  // 4. STUDENT BUS SUBSCRIPTIONS / PASSES
  // ==========================================
  @Get('subscriptions')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STUDENT')
  @ApiOperation({ summary: 'List student bus passes & route subscriptions' })
  async findSubscriptions(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase();
    const studentFilter = role === 'STUDENT' ? (user.studentId || user.id) : query?.studentId;
    return this.transportService.findSubscriptions(tenantId, { ...(query || {}), studentId: studentFilter });
  }

  @Get('subscriptions/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Export transport subscriptions as XLSX or CSV' })
  async exportSubscriptions(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any, @Res() res: Response) {
    const tenantId = this.getTenantId(tenant, user);
    const rows = await this.transportService.exportSubscriptions(tenantId, query);
    return sendTabularExport(res, {
      filename: 'transport_subscriptions_export',
      sheetName: 'Bus Subscriptions',
      format: query?.format,
      rows,
      columns: [
        { header: 'Pass No', value: (s) => s.passNumber },
        { header: 'Roll Number', value: (s) => s.student?.rollNumber || '' },
        { header: 'Student Name', value: (s) => s.student ? `${s.student.firstName} ${s.student.lastName || ''}`.trim() : '' },
        { header: 'Route', value: (s) => s.route ? `${s.route.routeNumber} - ${s.route.routeName}` : '' },
        { header: 'Stop', value: (s) => s.stop?.stopName || '' },
        { header: 'Fee', value: (s) => Number(s.stop?.stopFee || 0) },
        { header: 'Status', value: (s) => s.status },
      ],
    });
  }

  @Post('subscriptions')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Subscribe student to bus route and generate pass (Staff/Admin only)' })
  async createSubscription(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.createSubscription(tenantId, dto);
  }

  @Put('subscriptions/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update student bus subscription / pass' })
  async updateSubscription(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.updateSubscription(tenantId, id, dto);
  }

  @Delete('subscriptions/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Revoke student bus pass subscription' })
  async deleteSubscription(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.deleteSubscription(tenantId, id);
  }

  // ==========================================
  // 5. FLEET LOGBOOK & EXPENSES
  // ==========================================
  @Get('logs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List vehicle maintenance and fuel logs' })
  async findLogs(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query('vehicleId') vehicleId?: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.findLogs(tenantId, vehicleId);
  }

  @Post('logs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Record fleet maintenance or fuel expense' })
  async createLog(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.createLog(tenantId, dto);
  }

  @Put('logs/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update fleet log entry' })
  async updateLog(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.updateLog(tenantId, id, dto);
  }

  @Delete('logs/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete fleet log entry' })
  async deleteLog(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.deleteLog(tenantId, id);
  }

  // ==========================================
  // 6. STUDENT TRANSPORT REQUESTS (Student -> tr_subscriptions Desk)
  // ==========================================
  @Get('my-requests')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'List transport pass requests submitted by the signed-in student' })
  async getMyRequests(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.transportService.getMyRequests(tenantId, user.studentId);
  }

  @Post('requests')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Submit a new transport pass request as the signed-in student' })
  async createRequest(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.transportService.createTransportRequest(tenantId, user.studentId, dto);
  }

  @Patch('requests/:id/cancel')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Cancel a pending transport request as the signed-in student' })
  async cancelRequest(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.transportService.cancelTransportRequest(tenantId, user.studentId, id);
  }

  @Get('requests')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List student transport requests for Transport desk' })
  async getRequests(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('programId') programId?: string,
    @Query('cohortId') cohortId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('status') status?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.getTransportRequests(tenantId, { programId, cohortId, sectionId, status });
  }

  @Patch('requests/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Approve (issue pass + invoice from route fee) or reject a transport request' })
  async decideRequest(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string; stopId?: string; rejectReason?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.transportService.decideTransportRequest(tenantId, user, id, dto);
  }
}
