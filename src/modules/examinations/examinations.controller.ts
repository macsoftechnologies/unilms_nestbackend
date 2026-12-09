import { Controller, Get, Post, Patch, Delete, Body, Param, Query, NotFoundException, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { ExaminationsService } from './examinations.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Tenant } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@ApiTags('Academics: Examinations')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier (e.g. ORG1, AIT, SXG)' })
@Controller('examinations')
export class ExaminationsController {
  constructor(
    private readonly examsService: ExaminationsService,
    private readonly prisma: PrismaService,
  ) {}

  private ensureTenant(tenant: Tenant): string {
    if (!tenant) {
      throw new NotFoundException('Institution could not be resolved. Please provide a valid X-Tenant-Code header.');
    }
    return tenant.id;
  }

  // --- EXAM CYCLES ---
  @Get()
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STUDENT', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List all institutional exam cycles' })
  async findAllExams(@CurrentTenant() tenant: Tenant) {
    return this.examsService.findAllExams(this.ensureTenant(tenant));
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create a new examination cycle' })
  async createExam(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.examsService.createExam(this.ensureTenant(tenant), dto);
  }

  @Patch(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update an examination cycle' })
  async updateExam(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.examsService.updateExam(this.ensureTenant(tenant), id, dto);
  }

  @Post(':id/publish-results')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Publish or unpublish results for an examination cycle' })
  async publishResults(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: { published?: boolean; publishDate?: string },
  ) {
    return this.examsService.publishExamResults(
      this.ensureTenant(tenant),
      id,
      dto?.published !== undefined ? Boolean(dto.published) : true,
      dto?.publishDate,
    );
  }

  @Delete(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete an examination cycle' })
  async deleteExam(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
  ) {
    return this.examsService.deleteExam(this.ensureTenant(tenant), id);
  }

  // --- EXAM SCHEDULES ---
  @Get('schedules')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STUDENT', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List scheduled examination slots' })
  async findSchedules(@CurrentTenant() tenant: Tenant, @Query('examId') examId?: string) {
    return this.examsService.findSchedules(this.ensureTenant(tenant), examId);
  }

  @Post('schedules')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create a scheduled exam slot for a subject' })
  async createSchedule(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.examsService.createSchedule(this.ensureTenant(tenant), dto);
  }

  @Patch('schedules/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update a scheduled exam slot' })
  async updateSchedule(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.examsService.updateSchedule(this.ensureTenant(tenant), id, dto);
  }

  @Delete('schedules/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete a scheduled exam slot' })
  async deleteSchedule(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
  ) {
    return this.examsService.deleteSchedule(this.ensureTenant(tenant), id);
  }

  // --- MARKS ENTRY ---
  @Get('schedules/:id/marks')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Get marks entered for an examination slot' })
  async findMarks(@CurrentTenant() tenant: Tenant, @Param('id') scheduleId: string) {
    return this.examsService.findMarks(this.ensureTenant(tenant), scheduleId);
  }

  @Post('schedules/:id/marks')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Batch save student examination marks' })
  async recordMarks(
    @CurrentTenant() tenant: Tenant,
    @Param('id') scheduleId: string,
    @Body() dto: { marks: any[] },
  ) {
    return this.examsService.recordMarksBatch(this.ensureTenant(tenant), scheduleId, dto.marks || []);
  }

  // --- HALL TICKET WITH FEE CLEARANCE GATE ---
  @Get('hall-ticket')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STUDENT', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Generate digital verifiable hall ticket for a student with fee clearance verification' })
  async generateHallTicket(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') studentId: string,
    @Query('examId') examId: string,
  ) {
    const role = (user?.role || '').toUpperCase().replace(/-/g, '_');
    let effectiveStudentId = studentId;
    if (role === 'STUDENT') {
      if (!user?.studentId) {
        throw new ForbiddenException('Student profile not found for authenticated user.');
      }
      effectiveStudentId = user.studentId;
    }
    return this.examsService.generateHallTicket(this.ensureTenant(tenant), effectiveStudentId, examId);
  }

  @Get('hall-tickets/attendance-summary')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Bulk attendance eligibility summary for hall ticket desk' })
  async getHallTicketAttendanceSummary(@CurrentTenant() tenant: Tenant) {
    return this.examsService.getHallTicketAttendanceSummary(this.ensureTenant(tenant));
  }

  // --- REPORTS & GAZETTE ---
  @Get('reports')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Get examination result reports, gazette summary, and fee defaulters' })
  async getReports(
    @CurrentTenant() tenant: Tenant,
    @Query('examId') examId?: string,
  ) {
    return this.examsService.getReports(this.ensureTenant(tenant), examId);
  }

  // --- ARREARS & BACKLOGS ---
  @Get('backlogs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List all academic backlogs and arrears (students restricted to self)' })
  async findBacklogs(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') queryStudentId?: string,
  ) {
    const tenantId = this.ensureTenant(tenant);
    const filterStudentId = (user?.role || '').toUpperCase() === 'STUDENT'
      ? (user.studentId || user.id)
      : queryStudentId;
    return this.examsService.findAllBacklogs(tenantId, filterStudentId);
  }

  @Post('backlogs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Record student academic backlog / arrear' })
  async createBacklog(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.ensureTenant(tenant);
    return this.examsService.createBacklog(tenantId, dto);
  }

  @Patch('backlogs/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update backlog status or attempt count' })
  async updateBacklog(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.ensureTenant(tenant);
    return this.examsService.updateBacklog(tenantId, id, dto);
  }

  @Delete('backlogs/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete backlog record' })
  async deleteBacklog(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.ensureTenant(tenant);
    return this.examsService.deleteBacklog(tenantId, id);
  }

  // --- EXAM APPLICATIONS DESK ---
  @Get('applications')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List student exam registration applications for Examinations desk' })
  async getApplications(
    @CurrentTenant() tenant: Tenant,
    @Query('programId') programId?: string,
    @Query('cohortId') cohortId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('examId') examId?: string,
    @Query('status') status?: string,
  ) {
    const tenantId = this.ensureTenant(tenant);
    return this.examsService.getApplications(tenantId, { programId, cohortId, sectionId, examId, status });
  }

  @Patch('applications/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Approve or reject a student exam application (issues hall ticket number on approval)' })
  async decideApplication(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string; rejectReason?: string },
  ) {
    const tenantId = this.ensureTenant(tenant);
    return this.examsService.decideApplication(tenantId, user, id, dto);
  }

  @Get('invigilation')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List examination invigilation duties' })
  async getInvigilation(@CurrentTenant() tenant: Tenant) {
    return this.examsService.getInvigilationDuties(this.ensureTenant(tenant));
  }

  @Post('invigilation')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Create examination invigilation duty' })
  async createInvigilation(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.examsService.createInvigilationDuty(this.ensureTenant(tenant), dto);
  }

  @Patch('invigilation/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Update examination invigilation duty status' })
  async updateInvigilation(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    return this.examsService.updateInvigilationDuty(this.ensureTenant(tenant), id, dto);
  }

  @Delete('invigilation/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Delete examination invigilation duty' })
  async deleteInvigilation(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.examsService.deleteInvigilationDuty(this.ensureTenant(tenant), id);
  }

  @Get('papers')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List examination question papers (faculty scoped to assigned papers; locked questions hidden)' })
  async getPapers(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.examsService.getQuestionPapers(this.ensureTenant(tenant), user);
  }

  @Post('papers')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Create examination question paper' })
  async createPaper(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.examsService.createQuestionPaper(this.ensureTenant(tenant), dto, user);
  }

  @Patch('papers/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Update examination question paper (faculty restricted to own unlocked papers)' })
  async updatePaper(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.examsService.updateQuestionPaper(this.ensureTenant(tenant), id, dto, user);
  }

  @Delete('papers/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Delete examination question paper' })
  async deletePaper(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.examsService.deleteQuestionPaper(this.ensureTenant(tenant), id);
  }

  @Get('external-registrations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'List external examination registrations' })
  async getExternalRegistrations(@CurrentTenant() tenant: Tenant) {
    return this.examsService.getExternalRegistrations(this.ensureTenant(tenant));
  }

  @Post('external-registrations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Create external examination registration with sequence number' })
  async createExternalRegistration(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.examsService.createExternalRegistration(this.ensureTenant(tenant), dto);
  }

  @Patch('external-registrations/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Update external examination registration' })
  async updateExternalRegistration(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    return this.examsService.updateExternalRegistration(this.ensureTenant(tenant), id, dto);
  }

  @Delete('external-registrations/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Delete external examination registration' })
  async deleteExternalRegistration(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.examsService.deleteExternalRegistration(this.ensureTenant(tenant), id);
  }

  @Get('finance')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'List examination finance & remuneration records' })
  async getExamFinance(@CurrentTenant() tenant: Tenant) {
    return this.examsService.getExamFinanceRecords(this.ensureTenant(tenant));
  }

  @Post('finance')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Create examination finance record' })
  async createExamFinance(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.examsService.createExamFinanceRecord(this.ensureTenant(tenant), dto);
  }

  @Patch('finance/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Update examination finance record' })
  async updateExamFinance(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    return this.examsService.updateExamFinanceRecord(this.ensureTenant(tenant), id, dto);
  }

  @Delete('finance/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Delete examination finance record' })
  async deleteExamFinance(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.examsService.deleteExamFinanceRecord(this.ensureTenant(tenant), id);
  }

  @Get('grading-scales')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List grading scales (optionally filtered by scheduleId)' })
  async getGradingScales(@CurrentTenant() tenant: Tenant, @Query('scheduleId') scheduleId?: string) {
    return this.examsService.getGradingScales(this.ensureTenant(tenant), scheduleId);
  }

  @Post('grading-scales')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Save or update grading scale in database' })
  async saveGradingScale(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.examsService.saveGradingScale(this.ensureTenant(tenant), dto);
  }
}
