import {
  Controller,
  UnauthorizedException,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  NotFoundException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { AcademicsService } from './academics.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@ApiTags('Academic Structure & Campus Systems')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier (e.g. AIT, SXG, HAE, ORG1)' })
@Controller('academics')
export class AcademicsController {
  constructor(
    private readonly academicsService: AcademicsService,
    private readonly prisma: PrismaService,
  ) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (id) return id;
    throw new UnauthorizedException('Tenant context required for academic operations.');
  }

  // --- DEPARTMENTS ---
  @Get('departments')
  @ApiOperation({ summary: 'List all departments for current institution' })
  async getDepartments(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getDepartments(tenantId);
  }

  @Post('departments')
  @ApiOperation({ summary: 'Create department under current institution' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createDepartment(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createDepartment(tenantId, dto);
  }

  @Put('departments/:id')
  @ApiOperation({ summary: 'Update department' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateDepartment(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateDepartment(tenantId, id, dto);
  }

  @Delete('departments/:id')
  @ApiOperation({ summary: 'Delete department' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteDepartment(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteDepartment(tenantId, id);
  }

  // --- PROGRAMS ---
  @Get('programs')
  @ApiOperation({ summary: 'List academic programs / degrees' })
  async getPrograms(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getPrograms(tenantId);
  }

  @Post('programs')
  @ApiOperation({ summary: 'Create academic program' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createProgram(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createProgram(tenantId, dto);
  }

  @Put('programs/:id')
  @ApiOperation({ summary: 'Update academic program' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateProgram(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateProgram(tenantId, id, dto);
  }

  @Get('setup-status')
  @ApiOperation({ summary: 'College setup checklist (what is set up and what is missing)' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async getSetupStatus(@CurrentTenant() tenant: Tenant) {
    return this.academicsService.getSetupStatus(this.getTenantId(tenant));
  }

  @Get('rollover')
  @ApiOperation({ summary: 'Year-end rollover checklist' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async getRollover(@CurrentTenant() tenant: Tenant, @Query('from') from: string, @Query('to') to: string) {
    return this.academicsService.getRolloverStatus(this.getTenantId(tenant), from, to);
  }

  @Post('rollover/copy-fees')
  @ApiOperation({ summary: 'Copy last intake fee structures to the new intake batch' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async rolloverCopyFees(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.academicsService.rolloverCopyFees(this.getTenantId(tenant), dto);
  }

  @Post('rollover/activate')
  @ApiOperation({ summary: 'Make the new academic year active and default' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async rolloverActivate(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.academicsService.rolloverActivate(this.getTenantId(tenant), String(dto?.to || ''));
  }

  @Put('programs/:id/intakes')
  @ApiOperation({ summary: 'Save sanctioned intake per academic year' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async saveProgramIntakes(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.saveProgramIntakes(tenantId, id, dto);
  }

  @Delete('programs/:id')
  @ApiOperation({ summary: 'Delete academic program' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteProgram(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteProgram(tenantId, id);
  }

  // --- ACADEMIC YEARS ---
  @Get('academic-years')
  @ApiOperation({ summary: 'List academic calendar years' })
  async getAcademicYears(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getAcademicYears(tenantId);
  }

  @Post('academic-years')
  @ApiOperation({ summary: 'Create academic year' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createAcademicYear(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createAcademicYear(tenantId, dto);
  }

  @Put('academic-years/:id')
  @ApiOperation({ summary: 'Update academic year' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateAcademicYear(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateAcademicYear(tenantId, id, dto);
  }

  @Delete('academic-years/:id')
  @ApiOperation({ summary: 'Delete academic year' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteAcademicYear(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteAcademicYear(tenantId, id);
  }

  // --- SEMESTERS ---
  @Get('semesters')
  @ApiOperation({ summary: 'List standard semesters' })
  async getSemesters(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getSemesters(tenantId);
  }

  @Post('semesters')
  @ApiOperation({ summary: 'Create semester definition' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createSemester(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createSemester(tenantId, dto);
  }

  @Put('semesters/:id')
  @ApiOperation({ summary: 'Update semester' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateSemester(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateSemester(tenantId, id, dto);
  }

  @Delete('semesters/:id')
  @ApiOperation({ summary: 'Delete semester' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteSemester(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteSemester(tenantId, id);
  }

  // --- COHORTS ---
  @Get('cohorts')
  @ApiOperation({ summary: 'List student batches and cohorts' })
  async getCohorts(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getCohorts(tenantId);
  }

  @Post('cohorts')
  @ApiOperation({ summary: 'Create cohort / student batch' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createCohort(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createCohort(tenantId, dto);
  }

  @Post('cohorts/clone-from-previous')
  @ApiOperation({ summary: 'Create a batch from a previous batch (sections, fees, allocations, timetable draft)' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async cloneCohortFromPrevious(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.cloneCohortFromPrevious(tenantId, dto, user);
  }

  @Put('cohorts/:id')
  @ApiOperation({ summary: 'Update cohort' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateCohort(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateCohort(tenantId, id, dto);
  }

  @Delete('cohorts/:id')
  @ApiOperation({ summary: 'Delete cohort' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteCohort(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteCohort(tenantId, id);
  }

  // --- SECTIONS ---
  @Get('sections')
  @ApiOperation({ summary: 'List class sections' })
  async getSections(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getSections(tenantId);
  }

  @Post('sections')
  @ApiOperation({ summary: 'Create class section' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createSection(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createSection(tenantId, dto);
  }

  @Put('sections/:id')
  @ApiOperation({ summary: 'Update class section' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateSection(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateSection(tenantId, id, dto);
  }

  @Delete('sections/:id')
  @ApiOperation({ summary: 'Delete class section' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteSection(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteSection(tenantId, id);
  }

  @Get('sections/:id/class-teacher')
  @ApiOperation({ summary: 'Get active class teacher for a section' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  async getSectionClassTeacher(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.academicsService.getSectionClassTeacher(this.getTenantId(tenant), id);
  }

  @Put('sections/:id/class-teacher')
  @ApiOperation({ summary: 'Assign or replace class teacher for a section (409 on conflict unless replace=true)' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async setSectionClassTeacher(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { staffId: string; replace?: boolean },
  ) {
    return this.academicsService.setSectionClassTeacher(
      this.getTenantId(tenant, user),
      id,
      dto?.staffId,
      Boolean(dto?.replace),
      user?.email || user?.name,
    );
  }

  @Delete('sections/:id/class-teacher')
  @ApiOperation({ summary: 'Remove active class teacher from a section' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async removeSectionClassTeacher(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    return this.academicsService.removeSectionClassTeacher(this.getTenantId(tenant), id);
  }

  // --- SUBJECTS ---
  @Get('subjects')
  @ApiOperation({ summary: 'List curriculum subjects and courses' })
  async getSubjects(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getSubjects(tenantId);
  }

  @Post('subjects')
  @ApiOperation({ summary: 'Create curriculum subject' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createSubject(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createSubject(tenantId, dto);
  }

  @Put('subjects/:id')
  @ApiOperation({ summary: 'Update curriculum subject' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateSubject(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateSubject(tenantId, id, dto);
  }

  @Delete('subjects/:id')
  @ApiOperation({ summary: 'Delete curriculum subject' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteSubject(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteSubject(tenantId, id);
  }

  // --- ACCESS GROUPS (RBAC) ---
  @Get('access-groups')
  @ApiOperation({ summary: 'List the institution access groups and their permissions' })
  async getAccessGroups(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getAccessGroups(tenantId);
  }

  @Post('access-groups')
  @ApiOperation({ summary: 'Create an access group' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createAccessGroup(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createAccessGroup(tenantId, dto, user);
  }

  @Put('access-groups/:id')
  @ApiOperation({ summary: 'Update an access group (name, description, permissions)' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateAccessGroup(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateAccessGroup(tenantId, id, dto, user);
  }

  @Delete('access-groups/:id')
  @ApiOperation({ summary: 'Delete an access group (?force=true when it still has members)' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteAccessGroup(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Query('force') force?: string,
  ) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteAccessGroup(tenantId, id, user, force === 'true' || force === '1');
  }

  // --- REGULATIONS ---
  @Get('regulations')
  @ApiOperation({ summary: 'List academic regulations' })
  async getRegulations(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getRegulations(tenantId);
  }

  @Post('regulations')
  @ApiOperation({ summary: 'Create academic regulation' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createRegulation(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createRegulation(tenantId, dto);
  }

  @Post('regulations/:id/clone')
  @ApiOperation({ summary: 'New regulation copied from an existing one (rules, subjects, COs, CO-PO mapping)' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async cloneRegulation(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.cloneRegulation(tenantId, id, dto);
  }

  @Put('regulations/:id')
  @ApiOperation({ summary: 'Update academic regulation' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateRegulation(@CurrentTenant() tenant: Tenant, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateRegulation(tenantId, id, dto);
  }

  @Delete('regulations/:id')
  @ApiOperation({ summary: 'Delete academic regulation' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteRegulation(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteRegulation(tenantId, id);
  }

  // --- TIMETABLE & PERIODS ---
  @Get('timetable/periods')
  @ApiOperation({ summary: 'List timetable periods' })
  async getTimetablePeriods(@CurrentTenant() tenant: Tenant) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getTimetablePeriods(tenantId);
  }

  @Post('timetable/periods')
  @ApiOperation({ summary: 'Create timetable period' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async createTimetablePeriod(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.createTimetablePeriod(tenantId, dto);
  }

  @Put('timetable/periods/:id')
  @ApiOperation({ summary: 'Update timetable period' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async updateTimetablePeriod(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.updateTimetablePeriod(tenantId, id, dto);
  }

  @Delete('timetable/periods/:id')
  @ApiOperation({ summary: 'Delete timetable period' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteTimetablePeriod(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteTimetablePeriod(tenantId, id);
  }

  @Get('timetable/slots')
  @ApiOperation({ summary: 'List timetable slots' })
  async getTimetableSlots(@CurrentTenant() tenant: Tenant, @Query() query: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.getTimetableSlots(tenantId, query);
  }

  @Post('timetable/slots')
  @ApiOperation({ summary: 'Create or update timetable slot' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async saveTimetableSlot(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.saveTimetableSlot(tenantId, dto);
  }

  @Delete('timetable/slots/:id')
  @ApiOperation({ summary: 'Delete timetable slot' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteTimetableSlot(@CurrentTenant() tenant: Tenant, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant);
    return this.academicsService.deleteTimetableSlot(tenantId, id);
  }

  // --- STUDY MATERIALS ---
  @Get('materials')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List study materials (staff/faculty only)' })
  async getStudyMaterials(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.getStudyMaterials(tenantId, query, user);
  }

  @Post('materials')
  @ApiOperation({ summary: 'Create study material' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  async createStudyMaterial(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.createStudyMaterial(tenantId, dto, user);
  }

  @Delete('materials/:id')
  @ApiOperation({ summary: 'Delete study material' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  async deleteStudyMaterial(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.deleteStudyMaterial(tenantId, id, user);
  }

  @Patch('materials/:id')
  @ApiOperation({ summary: 'Update study material' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  async updateStudyMaterial(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.updateStudyMaterial(tenantId, id, dto, user);
  }

  // --- ASSIGNMENTS & CONTINUOUS ASSESSMENTS ---
  @Get('assessments')
  @ApiOperation({ summary: 'List course assignments and continuous assessments (faculty: own; HOD: department; class teacher: own sections)' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  async getAssessments(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.getAssessments(tenantId, query, user);
  }

  @Post('assessments')
  @ApiOperation({ summary: 'Create course assignment / continuous assessment' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  async createAssessment(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.createAssessment(tenantId, dto, user);
  }

  @Patch('assessments/:id')
  @ApiOperation({ summary: 'Update course assignment' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  async updateAssessment(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.updateAssessment(tenantId, id, dto, user);
  }

  @Delete('assessments/:id')
  @ApiOperation({ summary: 'Delete course assignment' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  async deleteAssessment(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.deleteAssessment(tenantId, id, user);
  }

  @Get('assessments/:id/marks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'Get student marks and submissions for an assessment (students restricted to self)' })
  async getAssessmentMarks(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const studentId = (user?.role || '').toUpperCase() === 'STUDENT' ? (user.studentId || user.id) : undefined;
    return this.academicsService.getAssessmentMarks(tenantId, id, studentId);
  }

  @Post('assessments/:id/marks')
  @ApiOperation({ summary: 'Batch grade student assessment submissions' })
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  async saveAssessmentMarks(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { marks: any[] },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.saveAssessmentMarks(tenantId, id, dto.marks || [], user);
  }

  @Get('assessments/:id/submissions')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List all section students and their submission status for an assignment' })
  async getAssessmentSubmissions(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.getAssessmentSubmissions(tenantId, id, user);
  }

  @Patch('submissions/:id/grade')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Grade a student assignment submission (owning faculty only)' })
  async gradeSubmission(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { score: number; feedback?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.gradeSubmission(tenantId, id, dto, user);
  }

  @Post('assessments/:id/publish-results')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Publish or hide quiz/video assessment results and answer keys for students' })
  async publishAssessmentResults(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { published?: boolean },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.academicsService.publishAssessmentResults(
      tenantId,
      id,
      dto?.published !== undefined ? Boolean(dto.published) : true,
      user,
    );
  }

  @Patch('assessments/:id/progress')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Persist draft answers and server-bounded video watch progress' })
  async saveAssessmentProgress(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { answers?: any; deltaSeconds?: number },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const studentId = user?.studentId;
    if (!studentId) throw new UnauthorizedException('Student profile required.');
    return this.academicsService.saveAssessmentProgress(tenantId, id, studentId, dto);
  }

  @Post('assessments/:id/submit')
  @ApiOperation({ summary: 'Submit student assignment deliverable, essay, MCQ quiz, or interactive video checkpoints' })
  @Roles('STUDENT')
  async submitAssessment(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { text?: string; essayText?: string; fileId?: string; answers?: any; videoWatchedSeconds?: number },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const studentId = user?.studentId;
    if (!studentId) throw new UnauthorizedException('Student profile required for submission.');
    return this.academicsService.submitAssessment(tenantId, id, studentId, dto, user);
  }

  @Get('assessments/:id/my-submission')
  @ApiOperation({ summary: 'Get current student submission for an assessment' })
  @Roles('STUDENT')
  async getMySubmission(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const studentId = user?.studentId;
    if (!studentId) throw new UnauthorizedException('Student profile required.');
    return this.academicsService.getStudentSubmission(tenantId, id, studentId);
  }
}
