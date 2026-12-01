import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { AttendanceService } from './attendance.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Operations & Telemetry: Attendance Engine')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for attendance operations.');
    return id;
  }

  @Get('records')
  @ApiOperation({ summary: 'List staff/hostel attendance logs by date' })
  async getRecords(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      query = { ...(query || {}), studentId: user.studentId };
    }
    return this.attendanceService.findAll(tenantId, query);
  }

  @Get('periods')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'List faculty period attendance rows for admin inspection & correction' })
  async getPeriods(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('sectionId') sectionId?: string,
    @Query('subjectId') subjectId?: string,
    @Query('studentId') studentId?: string,
    @Query('date') date?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.attendanceService.getPeriodRecords(tenantId, { sectionId, subjectId, studentId, date }, user);
  }

  @Patch('periods/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Correct one student period attendance status with mandatory reason' })
  async correctPeriod(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.attendanceService.correctPeriodAttendance(tenantId, id, dto, user);
  }

  @Post('on-duty')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Mark students ON_DUTY across a date range with reason' })
  async markOnDuty(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.attendanceService.markOnDuty(tenantId, dto, user);
  }

  @Get('shortage')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'List students below attendance threshold with condonable/condoned flags' })
  async getShortage(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('sectionId') sectionId?: string,
    @Query('subjectId') subjectId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.attendanceService.getShortageReport(tenantId, { sectionId, subjectId });
  }

  @Post('condonations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Approve attendance condonation for one student and subject' })
  async approveCondonation(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.attendanceService.approveCondonation(tenantId, dto, user);
  }

  @Post('mark-batch')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Batch mark staff/hostel attendance (daily student attendance retired)' })
  async markBatch(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.attendanceService.markBatch(tenantId, dto);
  }

  @Get('summary')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Live attendance telemetry summary (students from PeriodAttendance, staff from daily records)' })
  async getSummary(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('date') date?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.attendanceService.getDashboardSummary(tenantId, date);
  }
}
