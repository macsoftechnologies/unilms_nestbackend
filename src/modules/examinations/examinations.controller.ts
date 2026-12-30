import { Controller, Get, Post, Patch, Delete, Body, Param, Query, NotFoundException, ForbiddenException, Res } from '@nestjs/common';
import { docQr } from '../../common/helpers/qr.helper';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { ExaminationsService } from './examinations.service';
import { ParentService } from '../parent/parent.service';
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
    private readonly parentService: ParentService,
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

  @Get('results/nad-export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Export exam results in official NAD CSV format (or list students missing APAAR ID)' })
  async exportNadResults(
    @CurrentTenant() tenant: Tenant,
    @Query('examId') examId: string,
    @Query('mode') mode: string,
    @Res() res: Response,
  ) {
    return this.examsService.exportNadResults(this.ensureTenant(tenant), examId, mode, res);
  }

  // --- REVALUATION / RECOUNTING ---
  @Get('revaluations/my-options')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Published results the student can apply to revalue / recount' })
  async myRevaluationOptions(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.examsService.getMyRevaluationOptions(this.ensureTenant(tenant), user?.studentId);
  }

  @Get('revaluations/my')
  @Roles('STUDENT')
  @ApiOperation({ summary: "Student's revaluation / recounting requests" })
  async myRevaluations(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.examsService.listMyRevaluations(this.ensureTenant(tenant), user?.studentId);
  }

  @Post('revaluations')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Apply for revaluation or recounting of one subject' })
  async applyRevaluation(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: { examMarkId: string; type?: string; reason?: string }) {
    return this.examsService.applyRevaluation(this.ensureTenant(tenant), user?.studentId, dto);
  }

  @Patch('revaluations/:id/cancel')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Cancel a waiting revaluation request' })
  async cancelRevaluation(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    return this.examsService.cancelMyRevaluation(this.ensureTenant(tenant), user?.studentId, id);
  }

  @Get('revaluations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Revaluation / recounting requests (exam cell)' })
  async listRevaluations(@CurrentTenant() tenant: Tenant, @Query('status') status: string, @Query('examId') examId: string) {
    return this.examsService.listRevaluations(this.ensureTenant(tenant), { status, examId });
  }

  @Patch('revaluations/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Complete (with re-checked marks) or reject a revaluation request' })
  async decideRevaluation(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { action: string; newMarks?: any; remarks?: string },
  ) {
    return this.examsService.decideRevaluation(this.ensureTenant(tenant), id, dto, user);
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
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Get marks entered for an examination slot' })
  async findMarks(@CurrentTenant() tenant: Tenant, @Param('id') scheduleId: string) {
    return this.examsService.findMarks(this.ensureTenant(tenant), scheduleId);
  }

  @Post('schedules/:id/marks')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Batch save student examination marks' })
  async recordMarks(
    @CurrentTenant() tenant: Tenant,
    @Param('id') scheduleId: string,
    @Body() dto: { marks: any[] },
  ) {
    return this.examsService.recordMarksBatch(this.ensureTenant(tenant), scheduleId, dto.marks || []);
  }

  @Post('schedules/:id/lock')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Lock or unlock external marks for an examination schedule' })
  async lockScheduleMarks(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') scheduleId: string,
    @Body() dto: { locked: boolean; reason?: string },
  ) {
    return this.examsService.setScheduleMarksLock(this.ensureTenant(tenant), scheduleId, Boolean(dto?.locked), dto?.reason, user);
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
    const ticket: any = await this.examsService.generateHallTicket(this.ensureTenant(tenant), effectiveStudentId, examId);
    if (ticket && effectiveStudentId && examId) {
      ticket.qr = await docQr('ht', [effectiveStudentId, examId]);
    }
    return ticket;
  }

  @Get('hall-tickets/attendance-summary')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Bulk attendance eligibility summary for hall ticket desk' })
  async getHallTicketAttendanceSummary(@CurrentTenant() tenant: Tenant) {
    return this.examsService.getHallTicketAttendanceSummary(this.ensureTenant(tenant));
  }

  // --- REPORTS & GAZETTE ---
  @Get('reports')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Get examination result reports, gazette summary, and fee defaulters' })
  async getReports(
    @CurrentTenant() tenant: Tenant,
    @Query('examId') examId?: string,
  ) {
    return this.examsService.getReports(this.ensureTenant(tenant), examId);
  }

  @Get('student-grade-card/:studentId')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Exam cell view of a student grade card' })
  async getStudentGradeCard(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('studentId') studentId: string,
  ) {
    return this.parentService.getMarks(this.ensureTenant(tenant), studentId, undefined, { ...user, role: 'CAMPUS_ADMIN', isOrgAdmin: true });
  }

  // --- ARREARS & BACKLOGS ---
  @Get('backlogs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List all academic backlogs and arrears (students restricted to self)' })
  async findBacklogs(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    const tenantId = this.ensureTenant(tenant);
    const filterStudentId = (user?.role || '').toUpperCase() === 'STUDENT'
      ? (user.studentId || user.id)
      : query?.studentId;
    return this.examsService.findAllBacklogs(tenantId, { ...(query || {}), studentId: filterStudentId });
  }

  @Get('backlogs/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Export filtered academic backlogs as XLSX or CSV' })
  async exportBacklogs(
    @CurrentTenant() tenant: Tenant,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.ensureTenant(tenant);
    const rows = await this.examsService.exportBacklogs(tenantId, query);
    return sendTabularExport(res, {
      filename: 'exam_backlogs_export',
      sheetName: 'Backlogs',
      format: query?.format,
      rows,
      columns: [
        { header: 'Roll Number', value: (b) => b.student?.rollNumber || '' },
        { header: 'Student Name', value: (b) => b.student ? `${b.student.firstName} ${b.student.lastName || ''}`.trim() : '' },
        { header: 'Program', value: (b) => b.student?.program?.name || '' },
        { header: 'Batch', value: (b) => b.student?.cohort?.name || '' },
        { header: 'Subject Code', value: (b) => b.subject?.code || '' },
        { header: 'Subject Name', value: (b) => b.subject?.name || '' },
        { header: 'Semester', value: (b) => b.semester },
        { header: 'Attempt', value: (b) => b.attempt },
        { header: 'Status', value: (b) => b.status },
      ],
    });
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
    @Query() query: any,
  ) {
    const tenantId = this.ensureTenant(tenant);
    return this.examsService.getApplications(tenantId, query);
  }

  @Get('applications/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Export exam registration applications as XLSX or CSV' })
  async exportApplications(
    @CurrentTenant() tenant: Tenant,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.ensureTenant(tenant);
    const rows = await this.examsService.exportApplications(tenantId, query);
    return sendTabularExport(res, {
      filename: 'exam_applications_export',
      sheetName: 'Exam Applications',
      format: query?.format,
      rows,
      columns: [
        { header: 'Roll Number', value: (r) => r.student?.rollNumber || '' },
        { header: 'Student Name', value: (r) => `${r.student?.firstName || ''} ${r.student?.lastName || ''}`.trim() },
        { header: 'Program', value: (r) => r.student?.program?.name || '' },
        { header: 'Batch', value: (r) => r.student?.cohort?.name || '' },
        { header: 'Section', value: (r) => r.student?.section?.name || '' },
        { header: 'Hall Ticket No', value: (r) => r.hallTicketNumber || '' },
        { header: 'Status', value: (r) => r.status },
        { header: 'Applied At', value: (r) => r.createdAt },
      ],
    });
  }

  @Post('applications')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Register a student exam candidature' })
  async createApplication(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.examsService.createApplication(this.ensureTenant(tenant), user, dto);
  }

  @Patch('applications/:id/fee')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Toggle or update exam application fee clearance' })
  async toggleApplicationFee(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    return this.examsService.toggleApplicationFee(this.ensureTenant(tenant), id, dto);
  }

  @Patch('applications/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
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
  async getInvigilation(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.examsService.getInvigilationDuties(this.ensureTenant(tenant), user);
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
