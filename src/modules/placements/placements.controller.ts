import {
  Controller,
  Get,
  Post,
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
import { PlacementsService } from './placements.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Phase 12: Campus Placements & Career Portal')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('placements')
export class PlacementsController {
  constructor(
    private readonly placementsService: PlacementsService,
  ) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) {
      throw new UnauthorizedException('Tenant context required for placements operations.');
    }
    return id;
  }

  // --- PLACEMENT SETTINGS (ONE-OFFER RULE) ---
  @Get('settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'Get campus placement policy settings (e.g. oneOfferRule)' })
  async getSettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.getPlacementSettings(tenantId);
  }

  @Patch('settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Update campus placement policy settings' })
  async updateSettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.updatePlacementSettings(tenantId, dto);
  }

  // --- COMPANIES ---
  @Get('companies')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List all placement partner companies' })
  async getCompanies(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.findAllCompanies(tenantId);
  }

  @Post('companies')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create partner company' })
  async createCompany(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.createCompany(tenantId, dto);
  }

  @Patch('companies/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update partner company details' })
  async updateCompany(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.updateCompany(tenantId, id, dto);
  }

  @Delete('companies/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete partner company' })
  async deleteCompany(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.deleteCompany(tenantId, id);
  }

  // --- RECRUITMENT DRIVES ---
  @Get('drives')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List all placement drives (with server-computed student eligibility when student calls)' })
  async getDrives(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const studentId = role === 'STUDENT' ? user?.studentId : undefined;
    return this.placementsService.findAllDrives(tenantId, studentId);
  }

  @Get('drives/:id/export-shortlist')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Export shortlist CSV for a placement drive' })
  async exportShortlist(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const csv = await this.placementsService.exportShortlistCsv(tenantId, id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="shortlist-${id}.csv"`);
    res.send(csv);
  }

  @Post('drives')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Create recruitment drive' })
  async createDrive(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.createDrive(tenantId, dto);
  }

  @Patch('drives/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Update recruitment drive' })
  async updateDrive(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.updateDrive(tenantId, id, dto);
  }

  @Delete('drives/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete recruitment drive' })
  async deleteDrive(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.deleteDrive(tenantId, id);
  }

  // --- CANDIDATE APPLICATIONS ---
  @Get('applications')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List candidate job applications (Strictly scoped by student for student caller)' })
  async getApplications(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('driveId') driveId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const isStudent = String(user?.baseRole || user?.role || '').toUpperCase() === 'STUDENT';
    const effectiveStudentId = isStudent ? (user.studentId || '00000000-0000-0000-0000-000000000000') : undefined;
    return this.placementsService.findAllApplications(tenantId, driveId, effectiveStudentId);
  }

  @Post('applications')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STUDENT')
  @ApiOperation({ summary: 'Submit candidate job application (Enforces eligibility, deadline, one-offer rule, and unique student+drive)' })
  async createApplication(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    const isStudent = String(user?.baseRole || user?.role || '').toUpperCase() === 'STUDENT';
    const userId = user?.id || user?.userId || user?.sub;
    if (isStudent) {
      if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
      dto.studentId = user.studentId;
    }
    return this.placementsService.createApplication(tenantId, dto, isStudent ? userId : undefined);
  }

  @Patch('applications/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Advance candidate selection stage (enforces sequential stage transitions)' })
  async updateApplication(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.updateApplicationStage(tenantId, id, dto, user);
  }

  @Patch('applications/:id/respond')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Student accepts or declines an issued offer' })
  async respondToOffer(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.placementsService.respondToOffer(tenantId, user.studentId, id, dto?.decision);
  }

  @Delete('applications/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STUDENT')
  @ApiOperation({ summary: 'Withdraw / remove application (Scoped to owning student if student caller)' })
  async deleteApplication(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    const isStudent = (user?.role || '').toUpperCase() === 'STUDENT';
    const effectiveStudentId = isStudent ? (user.studentId || '00000000-0000-0000-0000-000000000000') : undefined;
    return this.placementsService.deleteApplication(tenantId, id, effectiveStudentId);
  }

  // --- OFFERS ---
  @Get('offers')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List all issued placement offers (Scoped for student callers)' })
  async getOffers(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    const isStudent = (user?.role || '').toUpperCase() === 'STUDENT';
    const effectiveStudentId = isStudent ? (user.studentId || '00000000-0000-0000-0000-000000000000') : undefined;
    return this.placementsService.findAllOffers(tenantId, effectiveStudentId);
  }

  @Post('offers')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Record placement job offer' })
  async createOffer(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.createOffer(tenantId, dto, user);
  }

  @Patch('offers/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update placement offer details' })
  async updateOffer(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.updateOffer(tenantId, id, dto, user);
  }

  @Patch('offers/:id/respond')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Student accepts or declines their own offer (campus or off-campus)' })
  async respondToOfferById(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.placementsService.respondToOfferById(tenantId, user.studentId, id, dto?.decision, user);
  }

  @Delete('offers/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Revoke placement offer' })
  async deleteOffer(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.deleteOffer(tenantId, id);
  }

  // --- INTERNSHIPS ---
  @Get('internships')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List all internship postings' })
  async getInternships(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    const isStudent = String(user?.role || '').toUpperCase() === 'STUDENT';
    return this.placementsService.findAllInternships(tenantId, { onlyPublished: isStudent });
  }

  @Get('internships/my-applications')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Signed-in student: own internship applications and their status' })
  async getMyInternshipApplications(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.placementsService.getMyInternshipApplications(tenantId, user.studentId);
  }

  @Patch('internships/applications/:id/respond')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Signed-in student accepts or declines an internship they were selected for' })
  async respondToInternship(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision?: string; reason?: string; declineReason?: string; joiningLetterFileId?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.placementsService.respondToInternship(
      tenantId,
      user.studentId,
      id,
      dto?.decision,
      dto?.declineReason || dto?.reason,
      dto?.joiningLetterFileId,
    );
  }

  @Post('internships')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create internship posting' })
  async createInternship(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.createInternship(tenantId, dto);
  }

  @Patch('internships/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update internship posting' })
  async updateInternship(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.updateInternship(tenantId, id, dto);
  }

  @Delete('internships/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete internship posting' })
  async deleteInternship(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.deleteInternship(tenantId, id);
  }

  // --- INTERNSHIP WORKSPACE, MILESTONES, MENTORS & SUPERVISOR LINKS ---
  @Get('internships/workspace')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Get active (Selected/Accepted/Completed) internship workspace for signed-in student' })
  async getMyInternshipWorkspace(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('applicationId') applicationId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.placementsService.getMyInternshipWorkspace(tenantId, user.studentId, applicationId);
  }

  @Post('internships/:id/apply')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Apply to an internship posting as signed-in student' })
  async applyForInternship(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    const userId = user?.id || user?.userId || user?.sub;
    return this.placementsService.applyForInternship(tenantId, id, user.studentId, userId, dto);
  }

  @Get('internships/mentors')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List faculty members eligible to be assigned as internship mentors' })
  async getInternshipMentors(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.getInternshipMentors(tenantId);
  }

  @Get('internships/applications')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List internship applications (Faculty see only mentees; TPO/Admin see all)' })
  async getInternshipApplications(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.getInternshipApplications(tenantId, user);
  }

  @Patch('internships/applications/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Update internship application status and/or assign mentorStaffId' })
  async updateInternshipApplication(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { status?: string; mentorStaffId?: string | null; remarks?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.updateInternshipApplication(tenantId, id, dto);
  }

  @Post('internships/:id/milestones')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Define a milestone on an internship posting (TPO or assigned mentor)' })
  async createInternshipMilestone(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.createInternshipMilestone(tenantId, id, user, dto);
  }

  @Patch('internships/milestones/:milestoneId')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Update an internship milestone (title, dueDate, weight, fileRequired)' })
  async updateInternshipMilestone(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.updateInternshipMilestone(tenantId, milestoneId, user, dto);
  }

  @Delete('internships/milestones/:milestoneId')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Delete an internship milestone (when no submissions exist)' })
  async deleteInternshipMilestone(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('milestoneId') milestoneId: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.deleteInternshipMilestone(tenantId, milestoneId, user);
  }

  @Post('internships/milestones/:milestoneId/submit')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Submit milestone deliverable (StoredFile + note) for active internship' })
  async submitMilestone(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: { fileId?: string; note?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    const userId = user?.id || user?.userId || user?.sub;
    return this.placementsService.submitMilestone(tenantId, user.studentId, userId, milestoneId, dto);
  }

  @Patch('internships/submissions/:id/review')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Review and score a student milestone submission (Mentors limited to own mentees)' })
  async reviewMilestoneSubmission(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { score?: number; feedback?: string; decision?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.reviewMilestoneSubmission(tenantId, user, id, dto);
  }

  @Post('internships/applications/:id/weekly-log')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Student logs weekly internship hours and activity' })
  async addWeeklyLog(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { week?: number | string; hours?: number; summary: string; attendancePct?: number },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.placementsService.addInternshipWeeklyLog(tenantId, user.studentId, id, dto);
  }

  @Post('internships/applications/:id/final-report')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Student submits final internship report' })
  async submitFinalReport(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { finalReportFileId?: string; finalReportNote?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.placementsService.submitInternshipFinalReport(tenantId, user.studentId, id, dto);
  }

  @Patch('internships/applications/:id/final-grade')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'Mentor/TPO records report & viva scores and credits' })
  async gradeFinalInternship(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { reportScore?: number; vivaScore?: number; creditsEarned?: number },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.gradeFinalInternship(tenantId, user, id, dto);
  }

  @Post('internships/applications/:id/complete')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'TPO/HOD marks internship Completed and issues completion certificate' })
  async completeInternship(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { creditsEarned?: number },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.completeInternshipWithCertificate(tenantId, id, dto);
  }

  @Post('internships/applications/:id/supervisor-token')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Generate scoped expiring industry supervisor token for one internship application' })
  async createSupervisorToken(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { supervisorName?: string; supervisorEmail?: string; expiresInDays?: number },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.createSupervisorToken(tenantId, id, dto);
  }

  @Patch('internships/supervisor-tokens/:tokenId/revoke')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Revoke an industry supervisor token' })
  async revokeSupervisorToken(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('tokenId') tokenId: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.placementsService.revokeSupervisorToken(tenantId, tokenId);
  }

  @Get('supervisor/portal')
  @Public()
  @ApiOperation({ summary: 'Industry supervisor portal data scoped by expiring/revocable token' })
  async getSupervisorPortal(@Query('token') token: string) {
    return this.placementsService.getSupervisorPortal(token);
  }

  @Patch('supervisor/milestones/:submissionId')
  @Public()
  @ApiOperation({ summary: 'Score/comment or request revision on a milestone submission via valid supervisor token' })
  async scoreMilestoneAsSupervisor(
    @Query('token') token: string,
    @Param('submissionId') submissionId: string,
    @Body() dto: { score?: number; feedback?: string; decision?: string },
  ) {
    return this.placementsService.scoreMilestoneAsSupervisor(token, submissionId, dto);
  }

  @Post('supervisor/final-eval')
  @Public()
  @ApiOperation({ summary: 'Submit industry supervisor final evaluation via valid token' })
  async submitSupervisorFinalEval(
    @Query('token') token: string,
    @Body() dto: any,
  ) {
    return this.placementsService.submitSupervisorFinalEval(token, dto);
  }
}
