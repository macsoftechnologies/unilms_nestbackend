import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Body,
  Param,
  Query,
  Res,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiHeader } from '@nestjs/swagger';
import { InterviewService } from './interview.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RequiresModule } from '../../common/decorators/requires-module.decorator';
import { RequiresLmsFeature } from '../../common/decorators/requires-lms-feature.decorator';
import { RateLimit } from '../../common/security/rate-limit.guard';
import { Tenant } from '@prisma/client';

@ApiTags('Interview Prep')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('interview')
export class InterviewController {
  constructor(private readonly interviewService: InterviewService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required.');
    return id;
  }

  private requireStudentId(user?: any): string {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return user.studentId;
  }

  private isSuperAdmin(user?: any): boolean {
    return String(user?.role || '').toUpperCase().replace(/-/g, '_') === 'SUPER_ADMIN';
  }

  // --- STUDENT ROUTES ---
  @Get('me/profile')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async getMyProfile(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.getStudentInterviewProfile(this.getTenantId(tenant, user), user.studentId);
  }

  @Post('sessions')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  @RateLimit({ name: 'interview_session', windowSeconds: 3600, perIdentifier: 20, perAddress: 60 })
  async createSession(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.createSession(this.getTenantId(tenant, user), user.studentId, dto);
  }

  @Get('sessions/:id/question/:n')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async getQuestion(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Param('n') n: string,
  ) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.getSessionQuestion(
      this.getTenantId(tenant, user),
      user.studentId,
      id,
      parseInt(n, 10),
    );
  }

  @Post('sessions/:id/answers')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async submitAnswer(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.submitAnswer(this.getTenantId(tenant, user), user.studentId, id, dto);
  }

  @Patch('sessions/:id/answers/:questionId/rating')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async rateAnswer(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Param('questionId') questionId: string,
    @Body('selfRating') selfRating: number,
  ) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.rateAnswer(
      this.getTenantId(tenant, user),
      user.studentId,
      id,
      questionId,
      selfRating,
    );
  }

  @Post('sessions/:id/complete')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async completeSession(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.completeSession(this.getTenantId(tenant, user), user.studentId, id);
  }

  @Post('sessions/:id/abandon')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async abandonSession(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.abandonSession(this.getTenantId(tenant, user), user.studentId, id);
  }

  @Get('sessions/:id/result')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async getResult(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.getSessionResult(this.getTenantId(tenant, user), user.studentId, id);
  }

  @Get('me/sessions')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async getMySessions(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.interviewService.getMySessions(this.getTenantId(tenant, user), user.studentId);
  }

  // --- Question sets by department (student cards) + college switch ---
  @Get('me/departments')
  @Roles('STUDENT')
  @RequiresModule('lms')
  @RequiresLmsFeature('interviewPrep')
  async myDepartments(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.interviewService.getPracticeDepartments(this.getTenantId(tenant, user), this.requireStudentId(user));
  }

  @Get('settings')
  @Roles('CAMPUS_ADMIN', 'STAFF')
  async getSettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.interviewService.getCollegeSettings(this.getTenantId(tenant, user));
  }

  @Put('settings')
  @Roles('CAMPUS_ADMIN', 'STAFF')
  async saveSettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.interviewService.saveCollegeSettings(this.getTenantId(tenant, user), dto, user);
  }

  // --- CONTENT CREATORS: write questions and send them to departments ---
  @Get('creator/context')
  @Roles('CREATOR')
  creatorContext(@CurrentUser() user: any) {
    return this.interviewService.creatorContext(user);
  }

  @Get('creator/colleges/:tenantId/departments')
  @Roles('CREATOR')
  creatorDepartments(@CurrentUser() user: any, @Param('tenantId') tenantId: string) {
    return this.interviewService.creatorCollegeDepartments(user, tenantId);
  }

  @Get('creator/questions')
  @Roles('CREATOR')
  creatorList(@CurrentUser() user: any, @Query() query: any) {
    return this.interviewService.creatorListQuestions(user, query);
  }

  @Post('creator/questions')
  @Roles('CREATOR')
  creatorCreate(@CurrentUser() user: any, @Body() dto: any) {
    return this.interviewService.creatorCreateQuestion(user, dto);
  }

  @Put('creator/questions/:id')
  @Roles('CREATOR')
  creatorUpdate(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.interviewService.creatorUpdateQuestion(user, id, dto);
  }

  @Patch('creator/questions/:id/active')
  @Roles('CREATOR')
  creatorActive(@CurrentUser() user: any, @Param('id') id: string, @Body('isActive') isActive: boolean) {
    return this.interviewService.creatorSetActive(user, id, Boolean(isActive));
  }

  @Post('creator/questions/import')
  @Roles('CREATOR')
  creatorImport(@CurrentUser() user: any, @Body() dto: any) {
    return this.interviewService.creatorImportCsv(user, dto);
  }

  @Get('creator/questions/template.csv')
  @Roles('CREATOR')
  creatorTemplate(@Res() res: Response) {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="interview_questions_template.csv"');
    res.send(this.interviewService.getCsvTemplate());
  }

  @Put('creator/domains')
  @Roles('CREATOR')
  creatorSaveDomains(@CurrentUser() user: any, @Body() body: any) {
    return this.interviewService.creatorSaveDomains(user, Array.isArray(body) ? body : body?.domains);
  }

  // --- DOMAINS & QUESTION BANK ---
  @Get('domains')
  @RequiresModule('lms')
  async getDomains() {
    return this.interviewService.getDomains();
  }

  @Put('domains')
  @Roles('SUPER_ADMIN')
  async saveDomains(@Body() body: any) {
    const domains = Array.isArray(body) ? body : body?.domains;
    return this.interviewService.saveDomains(domains);
  }

  @Get('questions')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  async listQuestions(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const isSuper = this.isSuperAdmin(user);
    return this.interviewService.listQuestions(isSuper ? null : this.getTenantId(tenant, user), isSuper, query);
  }

  @Post('questions')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  async createQuestion(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const isSuper = this.isSuperAdmin(user);
    return this.interviewService.createQuestion(
      isSuper ? null : this.getTenantId(tenant, user),
      isSuper,
      dto,
      user?.email || user?.name,
    );
  }

  @Put('questions/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  async updateQuestion(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const isSuper = this.isSuperAdmin(user);
    return this.interviewService.updateQuestion(isSuper ? null : this.getTenantId(tenant, user), isSuper, id, dto);
  }

  @Patch('questions/:id/active')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  async toggleActive(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body('isActive') isActive: boolean,
  ) {
    const isSuper = this.isSuperAdmin(user);
    return this.interviewService.toggleQuestionActive(
      isSuper ? null : this.getTenantId(tenant, user),
      isSuper,
      id,
      Boolean(isActive),
    );
  }

  @Post('questions/import')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  async importCsv(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body('csvText') csvText: string,
    @Query('partial') partial?: string,
  ) {
    const isSuper = this.isSuperAdmin(user);
    return this.interviewService.importQuestionsCsv(
      isSuper ? null : this.getTenantId(tenant, user),
      isSuper,
      csvText,
      partial === 'true',
      user?.email || user?.name,
    );
  }

  @Get('questions/template.csv')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  getTemplate(@Res() res: Response) {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="interview_questions_template.csv"');
    res.send(this.interviewService.getCsvTemplate());
  }

  @Get('reports/batch')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @RequiresModule('lms')
  async getBatchReport(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('cohortId') cohortId?: string,
  ) {
    return this.interviewService.getBatchReport(this.getTenantId(tenant, user), cohortId);
  }
}
