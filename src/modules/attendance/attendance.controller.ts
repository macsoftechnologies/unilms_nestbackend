import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  UnauthorizedException,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { sendTabularExport } from '../../common/helpers/export.helper';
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
    return this.attendanceService.findAll(tenantId, query, user);
  }

  @Get('records/export')
  @ApiOperation({ summary: 'Export attendance logs as XLSX or CSV' })
  async exportRecords(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      query = { ...(query || {}), studentId: user.studentId };
    }
    const rows = await this.attendanceService.exportRecords(tenantId, query);
    return sendTabularExport(res, {
      filename: 'attendance_records_export',
      sheetName: 'Attendance',
      format: query?.format,
      rows,
      columns: [
        { header: 'Date', value: (r) => r.date },
        { header: 'Type', value: (r) => r.entityType },
        { header: 'Code / Roll No', value: (r) => r.student?.rollNumber || r.staff?.employeeCode || '' },
        { header: 'Name', value: (r) => r.student ? `${r.student.firstName} ${r.student.lastName || ''}`.trim() : (r.staff ? `${r.staff.firstName} ${r.staff.lastName || ''}`.trim() : '') },
        { header: 'Section', value: (r) => r.section?.name || '' },
        { header: 'Subject', value: (r) => r.subject?.code || r.subject?.name || '' },
        { header: 'Status', value: (r) => r.status },
      ],
    });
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

  @Post('condonation-recommendations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'F08-10: class teacher / HOD recommends attendance condonation for a student' })
  async recommendCondonation(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.attendanceService.recommendCondonation(this.getTenantId(tenant, user), dto, user);
  }

  @Get('condonation-recommendations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'List condonation recommendations' })
  async listCondonationRecommendations(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('status') status?: string,
    @Query('studentId') studentId?: string,
  ) {
    return this.attendanceService.listCondonationRecommendations(this.getTenantId(tenant, user), { status, studentId }, user);
  }

  @Patch('condonation-recommendations/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Approve or reject a condonation recommendation' })
  async decideCondonationRecommendation(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.attendanceService.decideCondonationRecommendation(this.getTenantId(tenant, user), id, dto?.status, user);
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
