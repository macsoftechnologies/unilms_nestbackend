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
import { HostelService } from './hostel.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Campus Facilities: Hostel')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('hostel')
export class HostelController {
  constructor(private readonly hostelService: HostelService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for hostel operations.');
    return id;
  }

  // --- HOSTEL BLOCKS ---
  @Get()
  @ApiOperation({ summary: 'List all hostel buildings & blocks' })
  async findHostels(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.findHostels(tenantId);
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create new hostel block' })
  async createHostel(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.createHostel(tenantId, dto);
  }

  @Put(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update hostel block' })
  async updateHostel(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.updateHostel(tenantId, id, dto);
  }

  @Delete(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete hostel block' })
  async deleteHostel(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.deleteHostel(tenantId, id);
  }

  // --- ROOMS ---
  @Get('rooms')
  @ApiOperation({ summary: 'List hostel rooms' })
  async findRooms(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query('hostelId') hostelId?: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.findRooms(tenantId, hostelId);
  }

  @Post('rooms')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create room in hostel block' })
  async createRoom(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.createRoom(tenantId, dto);
  }

  @Put('rooms/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update hostel room' })
  async updateRoom(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.updateRoom(tenantId, id, dto);
  }

  @Delete('rooms/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete hostel room' })
  async deleteRoom(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.deleteRoom(tenantId, id);
  }

  // --- ALLOCATIONS ---
  @Get('allocations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STUDENT')
  @ApiOperation({ summary: 'List active student hostel allocations' })
  async findAllocations(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase();
    const studentFilter = role === 'STUDENT' ? user.studentId : query?.studentId;
    return this.hostelService.findAllocations(tenantId, { ...(query || {}), studentId: studentFilter });
  }

  @Get('allocations/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Export hostel allocations as XLSX or CSV' })
  async exportAllocations(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any, @Res() res: Response) {
    const tenantId = this.getTenantId(tenant, user);
    const rows = await this.hostelService.exportAllocations(tenantId, query);
    return sendTabularExport(res, {
      filename: 'hostel_allocations_export',
      sheetName: 'Hostel Allocations',
      format: query?.format,
      rows,
      columns: [
        { header: 'Roll Number', value: (a) => a.student?.rollNumber || '' },
        { header: 'Student Name', value: (a) => a.student ? `${a.student.firstName} ${a.student.lastName || ''}`.trim() : '' },
        { header: 'Hostel Block', value: (a) => a.room?.hostel?.name || '' },
        { header: 'Room No', value: (a) => a.room?.roomNumber || '' },
        { header: 'Bed No', value: (a) => a.bedNumber || '' },
        { header: 'Status', value: (a) => a.status },
        { header: 'Allocated On', value: (a) => a.createdAt },
      ],
    });
  }

  @Post('allocations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Allocate student to hostel bed' })
  async createAllocation(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.createAllocation(tenantId, dto);
  }

  @Delete('allocations/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Vacate / Delete hostel bed allocation' })
  async deleteAllocation(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.deleteAllocation(tenantId, id);
  }

  // --- OUTINGS & GATEPASSES ---
  @Get('outings')
  @Roles('STUDENT', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'List student outing & gate pass requests' })
  async findOutings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'STUDENT') {
      if (!user?.studentId) {
        throw new ForbiddenException('Student profile not linked to your account.');
      }
      return this.hostelService.findOutings(tenantId, { ...(query || {}), studentId: user.studentId });
    }
    return this.hostelService.findOutings(tenantId, { ...(query || {}), studentId: query?.studentId });
  }

  @Get('outings/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Export hostel outings as XLSX or CSV' })
  async exportOutings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any, @Res() res: Response) {
    const tenantId = this.getTenantId(tenant, user);
    const rows = await this.hostelService.exportOutings(tenantId, query);
    return sendTabularExport(res, {
      filename: 'hostel_outings_export',
      sheetName: 'Hostel Outings',
      format: query?.format,
      rows,
      columns: [
        { header: 'Roll Number', value: (o) => o.student?.rollNumber || '' },
        { header: 'Student Name', value: (o) => o.student ? `${o.student.firstName} ${o.student.lastName || ''}`.trim() : '' },
        { header: 'Purpose', value: (o) => o.purpose || '' },
        { header: 'Out Time', value: (o) => o.outTime },
        { header: 'Status', value: (o) => o.status },
      ],
    });
  }

  @Post('outings')
  @Roles('STUDENT', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Submit new student outing request' })
  async createOuting(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase().replace(/-/g, '_');
    const safeDto = { ...(dto || {}) };
    if (role === 'STUDENT') {
      if (!user?.studentId) {
        throw new ForbiddenException('Student profile not linked to your account.');
      }
      safeDto.studentId = user.studentId;
      safeDto.status = 'PENDING';
      safeDto.parentApproved = false;
    }
    return this.hostelService.createOuting(tenantId, safeDto);
  }

  @Put('outings/:id/status')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Approve, reject or mark student returned from outing' })
  async updateOutingStatus(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body('status') status: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.updateOutingStatus(tenantId, id, status);
  }

  @Delete('outings/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete student outing log' })
  async deleteOuting(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.deleteOuting(tenantId, id);
  }

  // --- HOSTEL REQUESTS (Student -> Warden Desk) ---
  @Get('my-requests')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'List hostel requests submitted by the signed-in student' })
  async getMyRequests(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.hostelService.getMyRequests(tenantId, user.studentId);
  }

  @Get('room-options')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Room types, fees and free beds the signed-in student can apply for (D5)' })
  async getRoomOptions(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.hostelService.getRoomOptionsForStudent(tenantId, user.studentId);
  }

  @Post('requests')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Submit a new hostel accommodation request as the signed-in student' })
  async createRequest(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.hostelService.createHostelRequest(tenantId, user.studentId, dto);
  }

  @Patch('requests/:id/cancel')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Cancel a pending hostel request as the signed-in student' })
  async cancelRequest(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked to user account.');
    return this.hostelService.cancelHostelRequest(tenantId, user.studentId, id);
  }

  @Get('requests')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List student hostel requests for Hostel Warden desk' })
  async getRequests(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('programId') programId?: string,
    @Query('cohortId') cohortId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('status') status?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.getHostelRequests(tenantId, { programId, cohortId, sectionId, status });
  }

  @Patch('requests/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Approve (allot bed + create fee invoice) or reject a hostel request' })
  async decideRequest(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string; roomId?: string; bedNumber?: string; rejectReason?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.hostelService.decideHostelRequest(tenantId, user, id, dto);
  }
}
