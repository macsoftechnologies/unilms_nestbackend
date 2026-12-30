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
import { FacultyService } from './faculty.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Module 16: Faculty Workspace & Lesson Planner')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('faculty')
export class FacultyController {
  constructor(private readonly facultyService: FacultyService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for faculty operations.');
    return id;
  }

  // --- 1. Overview Telemetry & Stats ---
  @Get('stats')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Get faculty workspace telemetry, syllabus delivery, and defaulter rates' })
  async getStats(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('staffId') staffId?: string,
    @Query('scope') scope?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const actor = await this.facultyService.getActorScope(tenantId, user);
    if (scope === 'hod') {
      if (actor.hodDepartmentId) return this.facultyService.getStats(tenantId, undefined, actor.hodDepartmentId);
      if (!actor.isAdmin) throw new ForbiddenException('HOD privilege and assigned department are required.');
      return this.facultyService.getStats(tenantId);
    }
    if (actor.isAdmin) return this.facultyService.getStats(tenantId, staffId || undefined);
    if (!actor.staffId) throw new ForbiddenException('Staff profile not linked to your account.');
    return this.facultyService.getStats(tenantId, actor.staffId);
  }

  // --- 1B. Faculty Dynamic Multi-Role Privileges ---
  @Get('me/privileges')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Get current faculty verified permissions (isClassTeacher, isHOD, department)' })
  async getMyPrivileges(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const identifier = user?.email || user?.staffId || user?.sub;
    return this.facultyService.getPrivileges(tenantId, identifier);
  }

  @Get('privileges')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Get verified faculty permissions by staffId or email' })
  async getPrivileges(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('email') email?: string,
    @Query('staffId') staffId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase();
    if (role !== 'CAMPUS_ADMIN' && role !== 'SUPER_ADMIN') {
      const identifier = user?.email || user?.staffId || user?.sub;
      return this.facultyService.getPrivileges(tenantId, identifier);
    }
    return this.facultyService.getPrivileges(tenantId, email || staffId);
  }

  // --- 2. Subject Allocations ---
  @Get('allocations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List subject allocations for faculty' })
  async findAllocations(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('staffId') staffId?: string,
    @Query('subjectId') subjectId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('scope') scope?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const actor = await this.facultyService.getActorScope(tenantId, user);
    if (actor.isAdmin && scope !== 'faculty') {
      return this.facultyService.findAllocations(tenantId, { staffId, subjectId, departmentId });
    }
    // Non-admins never widen their scope through query parameters.
    if (scope === 'hod') {
      if (!actor.hodDepartmentId) throw new ForbiddenException('HOD privilege and assigned department are required.');
      return this.facultyService.findAllocations(tenantId, { subjectId, departmentId: actor.hodDepartmentId });
    }
    if (scope === 'class_teacher') {
      if (!actor.classTeacherSectionIds.length) return [];
      return this.facultyService.findAllocations(tenantId, { subjectId, sectionIds: actor.classTeacherSectionIds });
    }
    if (!actor.staffId) return [];
    return this.facultyService.findAllocations(tenantId, { staffId: actor.staffId, subjectId });
  }

  @Get('class-teacher/curriculum')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Batch curriculum of a section: every subject, its faculty and syllabus progress' })
  async getSectionCurriculum(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('sectionId') sectionId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    let target = sectionId;
    if (!target) {
      const actor = await this.facultyService.getActorScope(tenantId, user);
      target = actor.classTeacherSectionIds[0];
      if (!target) throw new ForbiddenException('You are not class teacher of any section.');
    }
    return this.facultyService.getSectionCurriculum(tenantId, user, target);
  }

  @Get('academic-rules')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'College academic rules: attendance threshold and default marks/weightage' })
  async getAcademicRules(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.getAcademicRules(tenantId);
  }

  private async resolveHodDepartmentScope(tenantId: string, user: any): Promise<string | null> {
    const actor = await this.facultyService.getActorScope(tenantId, user);
    if (actor.isAdmin) return null;
    if (!actor.hodDepartmentId) {
      throw new ForbiddenException('HOD leadership privilege is required to modify faculty allocations.');
    }
    return actor.hodDepartmentId;
  }

  @Post('allocations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Create new faculty subject allocation' })
  async createAllocation(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    const hodDepartmentId = await this.resolveHodDepartmentScope(tenantId, user);
    return this.facultyService.createAllocation(tenantId, dto, hodDepartmentId);
  }

  @Patch('allocations/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Update faculty subject allocation (e.g. Class Teacher flag)' })
  async updateAllocation(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const hodDepartmentId = await this.resolveHodDepartmentScope(tenantId, user);
    return this.facultyService.updateAllocation(tenantId, id, dto, hodDepartmentId);
  }

  @Delete('allocations/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Delete a faculty subject allocation' })
  async deleteAllocation(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    const hodDepartmentId = await this.resolveHodDepartmentScope(tenantId, user);
    return this.facultyService.deleteAllocation(tenantId, id, hodDepartmentId);
  }

  // --- 3. Class Sessions & Period Attendance ---
  @Get('sessions')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List class lecture sessions and period attendance' })
  async findSessions(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('staffId') staffId?: string,
    @Query('subjectId') subjectId?: string,
    @Query('cohortName') cohortName?: string,
    @Query('sectionId') sectionId?: string,
    @Query('scope') scope?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const actor = await this.facultyService.getActorScope(tenantId, user);
    if (actor.isAdmin) return this.facultyService.findSessions(tenantId, { staffId, subjectId, cohortName, sectionId });
    // Default: own sessions. scope=hod → department; scope=class_teacher → own sections.
    // The service also applies the visibility filter, so params can only narrow.
    if (scope === 'hod' && actor.hodDepartmentId) {
      return this.facultyService.findSessions(tenantId, { departmentId: actor.hodDepartmentId, subjectId, cohortName, sectionId }, user);
    }
    if (scope === 'class_teacher') {
      if (!sectionId && !actor.classTeacherSectionIds.length) return [];
      return this.facultyService.findSessions(tenantId, { subjectId, cohortName, sectionId }, user);
    }
    return this.facultyService.findSessions(tenantId, { staffId: actor.staffId || undefined, subjectId, cohortName, sectionId }, user);
  }

  @Get('sessions/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Get session details with full attendance roster' })
  async getSessionById(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.getSessionById(tenantId, id, user);
  }

  @Post('sessions')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Record new class session and submit student attendance' })
  async createSession(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.createSession(tenantId, dto, user);
  }

  @Delete('sessions/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Delete a class session (requires reason if attendance is marked; audited)' })
  async deleteSession(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() body?: { reason?: string },
    @Query('reason') queryReason?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.deleteSession(tenantId, id, user, body?.reason ?? queryReason);
  }

  @Get('attendance/report')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Students x Sessions attendance grid report for a subject and section' })
  async getAttendanceReport(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.getAttendanceReport(tenantId, query, user);
  }

  @Get('attendance/report/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Export students x sessions attendance grid as XLSX or CSV' })
  async exportAttendanceReport(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const report = await this.facultyService.getAttendanceReport(tenantId, query, user);
    const columns = [
      { header: 'Roll Number', value: (r: any) => r.rollNumber },
      { header: 'Student Name', value: (r: any) => r.name },
      ...report.sessions.map((s) => ({
        header: `${s.dateLabel} P${s.periodNumber}`,
        value: (r: any) => r.statuses[s.id] || '-',
      })),
      { header: 'Attended', value: (r: any) => r.presentCount },
      { header: 'Conducted', value: (r: any) => r.totalCount },
      { header: 'Session %', value: (r: any) => (r.percentage !== null ? `${r.percentage}%` : '—') },
    ];
    return sendTabularExport(res, {
      filename: `attendance_report_${report.subject.code}_${report.section.name}`,
      sheetName: 'Attendance Report',
      format: query?.format,
      columns,
      rows: report.students,
    });
  }

  // --- 4. Continuous Assessments & Marks ---
  @Get('assessments')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List continuous evaluation assessments (IA1, IA2, Practical, etc.)' })
  async findAssessments(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('subjectId') subjectId?: string,
    @Query('cohortName') cohortName?: string,
    @Query('sectionId') sectionId?: string,
    @Query('scope') scope?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.findAssessments(tenantId, { subjectId, cohortName, sectionId, scope }, user);
  }

  @Post('assessments')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Create continuous assessment' })
  async createAssessment(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.createAssessment(tenantId, dto, user);
  }

  @Get('assessments/:id/marks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'Get marks roster for an assessment (students restricted to self)' })
  async getAssessmentMarks(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    if ((user?.role || '').toUpperCase() === 'STUDENT') {
      return this.facultyService.getAssessmentMarks(tenantId, id, user.studentId || user.id);
    }
    return this.facultyService.getAssessmentMarks(tenantId, id, undefined, user);
  }

  @Post('assessments/:id/marks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Save or update student marks for an assessment' })
  async saveAssessmentMarks(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() body: { marks: any[] },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.saveAssessmentMarks(tenantId, id, body.marks || [], user);
  }

  @Patch('assessments/:id/lock')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Lock or unlock assessment marks with audit trail' })
  async lockAssessment(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() body: { locked?: boolean; reason?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.lockAssessment(tenantId, id, Boolean(body?.locked), body?.reason, user);
  }

  @Delete('assessments/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Delete continuous assessment' })
  async deleteAssessment(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.deleteAssessment(tenantId, id, user);
  }

  // --- 5. Lesson Plans / Syllabus Delivery ---
  @Get('lesson-plans')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List syllabus lesson plans for courses' })
  async findLessonPlans(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('subjectId') subjectId?: string,
    @Query('staffId') staffId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.findLessonPlans(tenantId, { subjectId, staffId }, user);
  }

  @Post('lesson-plans')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Create lesson plan module or topic' })
  async createLessonPlan(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.createLessonPlan(tenantId, dto, user);
  }

  @Patch('lesson-plans/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Update lesson plan progress / status' })
  async updateLessonPlan(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.updateLessonPlan(tenantId, id, dto, user);
  }

  @Delete('lesson-plans/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Delete a lesson plan unit' })
  async deleteLessonPlan(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.deleteLessonPlan(tenantId, id, user);
  }

  // --- 6. Class Teacher Monitor & Defaulters ---
  @Get('monitor/defaulters')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Students attendance rates; defaulters are below the college attendance threshold' })
  async getCohortDefaulters(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('cohortName') cohortName?: string,
    @Query('sectionId') sectionId?: string,
    @Query('scope') scope?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const actor = await this.facultyService.getActorScope(tenantId, user);
    if (actor.isAdmin) {
      return this.facultyService.getCohortDefaulters(tenantId, cohortName, undefined, false, undefined, sectionId);
    }
    let allowedSectionIds: string[];
    if (scope === 'hod') {
      if (!actor.hodDepartmentId) throw new ForbiddenException('HOD privilege and assigned department are required.');
      allowedSectionIds = await this.facultyService.getDepartmentSectionIds(tenantId, actor.hodDepartmentId);
    } else if (scope === 'class_teacher') {
      allowedSectionIds = actor.classTeacherSectionIds.length > 0
        ? actor.classTeacherSectionIds
        : Array.from(new Set(actor.allocations.map((a) => a.sectionId).filter(Boolean) as string[]));
    } else {
      // Faculty: sections they teach.
      allowedSectionIds = Array.from(
        new Set(actor.allocations.map((a) => a.sectionId).filter(Boolean) as string[]),
      );
    }
    if (sectionId && sectionId !== 'all' && !allowedSectionIds.includes(sectionId)) {
      throw new ForbiddenException('You can only view students of your own sections.');
    }
    return this.facultyService.getCohortDefaulters(tenantId, cohortName, undefined, true, allowedSectionIds, sectionId);
  }

  @Post('monitor/attendance-warning')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Send an in-app attendance warning to a student and their parents' })
  async sendAttendanceWarning(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() body: { studentId: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.sendAttendanceWarning(tenantId, user, body?.studentId);
  }

  // --- 7. Faculty Timetable ---
  @Get('timetable')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Get faculty weekly timetable schedule' })
  async getTimetable(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('staffId') staffId?: string,
    @Query('day') day?: string,
    @Query('scope') scope?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const actor = await this.facultyService.getActorScope(tenantId, user);
    if (scope === 'department') {
      if (actor.hodDepartmentId) {
        return this.facultyService.getTimetable(tenantId, { departmentId: actor.hodDepartmentId, day });
      }
      if (!actor.isAdmin) throw new ForbiddenException('HOD privilege is required to view full department timetable.');
      return this.facultyService.getTimetable(tenantId, { day });
    }
    if (scope === 'class_teacher') {
      if (!actor.classTeacherSectionIds.length) return [];
      return this.facultyService.getTimetable(tenantId, { sectionIds: actor.classTeacherSectionIds, day });
    }
    const targetStaffId = actor.isAdmin ? staffId || actor.staffId : actor.staffId;
    if (!targetStaffId) return [];
    return this.facultyService.getTimetable(tenantId, { staffId: targetStaffId, day });
  }

  // --- 8. Faculty Leaves & Applications ---
  @Get('leaves')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List faculty leave applications' })
  async findLeaves(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('staffId') staffId?: string,
    @Query('status') status?: string,
    @Query('all') all?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const wantAll = all === 'true' || all === '1';
    const filter = await this.facultyService.resolveLeaveListScope(tenantId, user, wantAll, staffId);
    return this.facultyService.findLeaves(tenantId, { ...filter, status });
  }

  @Get('leaves/balance')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'My leave types and balance for the year (from HR Settings leave policies)' })
  async getMyLeaveBalance(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query('year') year?: string) {
    const tenantId = this.getTenantId(tenant, user);
    const actor = await this.facultyService.getActorScope(tenantId, user);
    if (!actor.staffId) throw new ForbiddenException('A linked staff profile is required.');
    return this.facultyService.getMyLeaveBalance(tenantId, actor.staffId, year ? parseInt(year, 10) : undefined);
  }

  @Post('leaves')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Submit new leave application' })
  async applyLeave(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    const actor = await this.facultyService.getActorScope(tenantId, user);
    // Always the signed-in staff member; status and approver are never taken from the body.
    if (!actor.staffId) throw new ForbiddenException('A linked staff profile is required to apply for leave.');
    return this.facultyService.applyLeave(tenantId, {
      staffId: actor.staffId,
      leave_type: dto?.leave_type ?? dto?.leaveType,
      start_date: dto?.start_date ?? dto?.startDate,
      end_date: dto?.end_date ?? dto?.endDate,
      reason: dto?.reason,
    });
  }

  @Patch('leaves/:id/status')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'Update leave status (Approve / Reject)' })
  async updateLeaveStatus(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() body: { status: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.updateLeaveStatus(tenantId, id, body.status, user);
  }

  @Delete('leaves/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Cancel / delete leave application' })
  async deleteLeave(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.deleteLeave(tenantId, id, user);
  }

  // --- 8B. Student Leave Requests (Class Teacher / HOD Desk) ---
  @Get('student-leaves')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List student leave requests scoped to Class Teacher sections or HOD department' })
  async getStudentLeaves(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('programId') programId?: string,
    @Query('cohortId') cohortId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('status') status?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.getStudentLeaves(tenantId, user, { programId, cohortId, sectionId, status });
  }

  @Get('student-leaves/on-date')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List student IDs with approved leave on a given date for attendance roll' })
  async getApprovedStudentLeavesOnDate(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('date') date?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.getApprovedStudentLeavesForDate(tenantId, date, user);
  }

  @Patch('student-leaves/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Approve or reject a student leave request (Class Teacher / HOD / Admin)' })
  async decideStudentLeave(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string; rejectReason?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.decideStudentLeave(tenantId, user, id, dto);
  }

  // --- 9. Faculty Profiles Directory ---
  @Get('profiles')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'List faculty directory profiles' })
  async findProfiles(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('departmentId') departmentId?: string,
    @Query('search') search?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.findProfiles(tenantId, { departmentId, search });
  }

  @Post('profiles')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create new faculty profile' })
  async createProfile(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.createProfile(tenantId, dto);
  }

  @Put('profiles/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update faculty profile' })
  async updateProfile(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.updateProfile(tenantId, id, dto);
  }

  @Get('feedback-summary')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Aggregated anonymous student feedback summary for the logged-in faculty' })
  async getFeedbackSummary(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.getFeedbackSummary(tenantId, user);
  }

  @Delete('profiles/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete faculty profile' })
  async deleteProfile(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.facultyService.deleteProfile(tenantId, id);
  }
}
