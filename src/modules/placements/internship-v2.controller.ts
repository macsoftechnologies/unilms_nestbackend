import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { InternshipV2Service } from './internship-v2.service';

@ApiTags('Internship Flow v2')
@ApiBearerAuth()
@Controller('placements/internships')
export class InternshipV2Controller {
  constructor(private readonly service: InternshipV2Service) {}

  // Grading settings (TPO / Admin)
  @Get('grading-settings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  getGradingSettings(@Req() req: any) {
    return this.service.getGradingSettings(req.tenantId);
  }

  @Put('grading-settings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  saveGradingSettings(@Req() req: any, @Body() dto: any) {
    return this.service.saveGradingSettings(req.tenantId, dto);
  }

  // TPO Postings & Roadmap Builder
  @Post('v2/postings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createPosting(@Req() req: any, @Body() dto: any) {
    return this.service.createPosting(req.tenantId, dto, req.user);
  }

  @Patch('v2/postings/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  updatePosting(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.updatePosting(req.tenantId, id, dto);
  }

  @Delete('v2/postings/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  deletePosting(@Req() req: any, @Param('id') id: string) {
    return this.service.deletePosting(req.tenantId, id);
  }

  @Post(':id/publish')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  publishPosting(@Req() req: any, @Param('id') id: string) {
    return this.service.setPostingStatus(req.tenantId, id, 'Published');
  }

  @Post(':id/close')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  closePosting(@Req() req: any, @Param('id') id: string) {
    return this.service.setPostingStatus(req.tenantId, id, 'Closed');
  }

  @Get(':id/roadmap')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  getRoadmap(@Req() req: any, @Param('id') id: string) {
    return this.service.getRoadmap(req.tenantId, id);
  }

  @Put(':id/roadmap')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  saveRoadmap(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.saveRoadmap(req.tenantId, id, dto);
  }

  // TPO Applications, Shortlist, Reject, Offer, Progress, Audit, Certificate
  @Get('v2/applications')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listApplications(@Req() req: any, @Query() query: any) {
    return this.service.listApplications(req.tenantId, query);
  }

  @Get('v2/applications/export')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  exportApplications(@Req() req: any, @Query() query: any, @Res() res: any) {
    return this.service.exportApplications(req.tenantId, query, res);
  }

  @Post('applications/:id/shortlist')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  shortlist(@Req() req: any, @Param('id') id: string) {
    return this.service.shortlistApplication(req.tenantId, id);
  }

  @Post('applications/:id/reject')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  reject(@Req() req: any, @Param('id') id: string, @Body() dto: { reason: string }) {
    return this.service.rejectApplication(req.tenantId, id, dto.reason);
  }

  @Post('applications/:id/offer')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  offer(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.offerApplication(req.tenantId, id, dto);
  }

  @Post('applications/:id/supervisor-invite')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  inviteSupervisor(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.inviteSupervisor(req.tenantId, id, dto, req.user);
  }

  @Patch('supervisor-tokens/:id/revoke')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  revokeSupervisorToken(@Req() req: any, @Param('id') id: string) {
    return this.service.revokeSupervisorToken(req.tenantId, id);
  }

  @Get('postings/:id/progress')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getPostingProgress(@Req() req: any, @Param('id') id: string) {
    return this.service.getPostingProgress(req.tenantId, id);
  }

  @Get('audit')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getAuditQueue(@Req() req: any) {
    return this.service.getAuditQueue(req.tenantId);
  }

  @Post('applications/:id/audit')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  audit(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.auditApplication(req.tenantId, id, dto, req.user);
  }

  @Post('applications/:id/certificate')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  issueCertificate(@Req() req: any, @Param('id') id: string) {
    return this.service.issueCertificate(req.tenantId, id, req.user);
  }

  @Post('applications/:id/certificate/revoke')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  revokeCertificate(@Req() req: any, @Param('id') id: string, @Body() dto: { reason: string }) {
    return this.service.revokeCertificate(req.tenantId, id, dto.reason);
  }

  // Student Endpoints
  @Get('v2/student-postings')
  @Roles('STUDENT')
  getStudentPostings(@Req() req: any) {
    return this.service.getStudentPostings(req.tenantId, req.user);
  }

  @Post('v2/:id/apply')
  @Roles('STUDENT')
  apply(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.apply(req.tenantId, id, dto, req.user);
  }

  @Post('applications/:id/withdraw')
  @Roles('STUDENT')
  withdraw(@Req() req: any, @Param('id') id: string) {
    return this.service.withdrawApplication(req.tenantId, id, req.user);
  }

  @Post('applications/:id/respond')
  @Roles('STUDENT')
  respond(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.respondToOffer(req.tenantId, id, dto, req.user);
  }

  @Get('applications/:id/workspace')
  @Roles('STUDENT')
  getWorkspace(@Req() req: any, @Param('id') id: string) {
    return this.service.getStudentWorkspace(req.tenantId, id, req.user);
  }

  @Post('tasks/:taskId/submit')
  @Roles('STUDENT')
  submitTask(@Req() req: any, @Param('taskId') taskId: string, @Body() dto: any) {
    return this.service.submitTask(req.tenantId, taskId, dto, req.user);
  }

  @Post('tasks/:taskId/timer/start')
  @Roles('STUDENT')
  startTimer(@Req() req: any, @Param('taskId') taskId: string, @Body() dto: { applicationId: string }) {
    return this.service.startTimer(req.tenantId, taskId, dto.applicationId, req.user);
  }

  @Post('tasks/:taskId/timer/stop')
  @Roles('STUDENT')
  stopTimer(@Req() req: any, @Param('taskId') taskId: string, @Body() dto: { applicationId: string }) {
    return this.service.stopTimer(req.tenantId, taskId, dto.applicationId, req.user);
  }

  @Post('submissions/:id/comments')
  @Roles('STUDENT', 'FACULTY', 'STAFF', 'CAMPUS_ADMIN', 'SUPER_ADMIN')
  addComment(@Req() req: any, @Param('id') id: string, @Body() dto: { message: string }) {
    const role = String(req.user?.role || '').toUpperCase();
    const authorType = role === 'STUDENT' ? 'STUDENT' : role === 'FACULTY' ? 'MENTOR' : 'TPO';
    const authorId = req.user?.id || req.user?.userId || req.user?.sub || null;
    const authorName = req.user?.name || req.user?.email || authorType;
    return this.service.addComment(req.tenantId, id, dto.message, authorType, authorId, authorName, req.user);
  }

  @Put('applications/:id/weekly-logs/:weekNo')
  @Roles('STUDENT')
  upsertWeeklyLog(@Req() req: any, @Param('id') id: string, @Param('weekNo') weekNo: string, @Body() dto: any) {
    return this.service.upsertWeeklyLog(req.tenantId, id, Number(weekNo), dto, req.user);
  }

  @Post('applications/:id/mid-self-review')
  @Roles('STUDENT')
  submitMidSelfReview(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.submitMidSelfReview(req.tenantId, id, dto, req.user);
  }

  @Post('applications/:id/v2/final-report')
  @Roles('STUDENT')
  submitFinalReport(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.submitFinalReport(req.tenantId, id, dto, req.user);
  }

  @Get('applications/:id/certificate.pdf')
  @Roles('STUDENT', 'FACULTY', 'STAFF', 'CAMPUS_ADMIN', 'SUPER_ADMIN')
  downloadCert(@Req() req: any, @Param('id') id: string, @Res() res: any) {
    return this.service.downloadCertificateHtml(req.tenantId, id, res, req.user);
  }

  // Faculty Mentor Endpoints (service enforces mentorStaffId)
  @Get('mentees')
  @Roles('FACULTY', 'STAFF', 'CAMPUS_ADMIN')
  getMentees(@Req() req: any) {
    return this.service.getMentees(req.tenantId, req.user);
  }

  @Get('applications/:id/mentor-workspace')
  @Roles('FACULTY', 'STAFF', 'CAMPUS_ADMIN', 'SUPER_ADMIN')
  getMentorWorkspace(@Req() req: any, @Param('id') id: string) {
    return this.service.getMentorWorkspace(req.tenantId, id, req.user);
  }

  @Post('submissions/:id/mentor-review')
  @Roles('FACULTY', 'STAFF', 'CAMPUS_ADMIN')
  mentorReview(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.mentorReviewSubmission(req.tenantId, id, dto, req.user);
  }

  @Post('tasks/:taskId/approve')
  @Roles('FACULTY', 'STAFF', 'CAMPUS_ADMIN')
  approveCompanyTask(@Req() req: any, @Param('taskId') taskId: string) {
    return this.service.decideCompanyTask(req.tenantId, taskId, 'APPROVED', undefined, req.user);
  }

  @Post('tasks/:taskId/reject')
  @Roles('FACULTY', 'STAFF', 'CAMPUS_ADMIN')
  rejectCompanyTask(@Req() req: any, @Param('taskId') taskId: string, @Body() dto: { reason: string }) {
    return this.service.decideCompanyTask(req.tenantId, taskId, 'REJECTED', dto.reason, req.user);
  }

  @Post('applications/:id/mid-gate')
  @Roles('FACULTY', 'STAFF', 'CAMPUS_ADMIN')
  decideMidGate(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.decideMidpointGate(req.tenantId, id, dto, req.user);
  }

  @Patch('weekly-logs/:id/note')
  @Roles('FACULTY', 'STAFF', 'CAMPUS_ADMIN')
  noteWeeklyLog(@Req() req: any, @Param('id') id: string, @Body() dto: { note: string }) {
    return this.service.noteWeeklyLog(req.tenantId, id, dto.note, req.user);
  }

  @Post('applications/:id/rubric')
  @Roles('FACULTY', 'STAFF', 'CAMPUS_ADMIN')
  submitRubric(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.submitFinalRubric(req.tenantId, id, dto, req.user);
  }
}
