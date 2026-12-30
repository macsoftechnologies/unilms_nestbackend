import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Res, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { Response } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { ProjectsService } from './projects.service';

const tenantIdOf = (tenant?: Tenant, user?: any) => {
  const id = tenant?.id || user?.tenantId;
  if (!id) throw new UnauthorizedException('Tenant context required.');
  return id;
};
const studentIdOf = (user: any) => {
  if (!user?.studentId) throw new UnauthorizedException('Student profile required.');
  return user.studentId as string;
};

@ApiTags('Academics: Projects')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('academics/projects')
export class ProjectsAdminController {
  constructor(private readonly service: ProjectsService) {}

  @Get('cycles')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Project cycles (HOD: own department)' })
  cycles(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query('status') status?: string, @Query('cohortId') cohortId?: string) {
    return this.service.listCycles(tenantIdOf(t, u), u, { status, cohortId });
  }

  @Post('cycles')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Create a project cycle with review stages' })
  createCycle(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.createCycle(tenantIdOf(t, u), dto, u);
  }

  @Get('cycles/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  getCycle(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.getCycle(tenantIdOf(t, u), id, u);
  }

  @Put('cycles/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Edit a cycle, its review stages, or open / close it' })
  updateCycle(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.updateCycle(tenantIdOf(t, u), id, dto, u);
  }

  @Delete('cycles/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  deleteCycle(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.deleteCycle(tenantIdOf(t, u), id, u);
  }

  @Get('cycles/:id/marks-sheet')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Marks sheet of a cycle (Excel)' })
  async marksSheet(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Query('format') format: string, @Res() res: Response) {
    const { cycle, rows, maxTotal } = await this.service.marksSheet(tenantIdOf(t, u), id, u);
    return sendTabularExport(res, {
      filename: `project_marks_${cycle.name.replace(/[^a-z0-9]+/gi, '_').slice(0, 40)}`,
      sheetName: 'Marks',
      format: format === 'csv' ? 'csv' : 'xlsx',
      rows,
      columns: [
        { header: 'Roll number', value: (r: any) => r.rollNumber },
        { header: 'Student', value: (r: any) => r.name },
        { header: 'Project', value: (r: any) => r.title },
        { header: 'Guide', value: (r: any) => r.guide },
        { header: 'Status', value: (r: any) => r.status },
        ...cycle.stages.map((s, i) => ({ header: `${s.name} (/${Number(s.maxMarks)})`, value: (r: any) => r[`stage${i}`] })),
        { header: `Total (/${maxTotal})`, value: (r: any) => r.total },
      ],
    } as any);
  }

  @Get('naac-export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Students who did project work (NAAC 1.3.2 style list), Excel' })
  async naac(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query() q: any, @Res() res: Response) {
    const rows = await this.service.naacRows(tenantIdOf(t, u), u, { academicYear: q.academicYear, cycleId: q.cycleId });
    return sendTabularExport(res, {
      filename: 'naac_student_projects',
      sheetName: 'Student projects',
      format: q.format === 'csv' ? 'csv' : 'xlsx',
      rows,
      columns: [
        { header: 'Academic year', value: (r: any) => r.academicYear },
        { header: 'Programme', value: (r: any) => r.program },
        { header: 'Batch', value: (r: any) => r.batch },
        { header: 'Project cycle', value: (r: any) => r.cycle },
        { header: 'Type', value: (r: any) => r.type },
        { header: 'Project title', value: (r: any) => r.title },
        { header: 'Roll number', value: (r: any) => r.rollNumber },
        { header: 'Student', value: (r: any) => r.name },
        { header: 'Guide', value: (r: any) => r.guide },
        { header: 'Status', value: (r: any) => r.status },
        { header: 'Project-based learning', value: (r: any) => r.pbl },
      ],
    } as any);
  }

  @Get('access')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Whether the user can edit projects or only view them' })
  access(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.userAccess(tenantIdOf(t, u), u);
  }

  @Get('staff-options')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Teachers who can guide or sit on a review panel' })
  staffOptions(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.staffOptions(tenantIdOf(t, u), u);
  }

  @Get('cycles/:id/students')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: "Students of the cycle's batch and the project each is in" })
  cycleStudents(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.cycleStudents(tenantIdOf(t, u), id, u);
  }

  @Get('summary')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  summary(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query('cycleId') cycleId?: string) {
    return this.service.summary(tenantIdOf(t, u), u, cycleId);
  }

  @Get()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Projects (filters: cycleId, status, search, noGuide=true)' })
  list(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query() q: any) {
    return this.service.listProjects(tenantIdOf(t, u), u, q);
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'HOD forms a team (cycleId, title, studentIds, leaderStudentId, guideStaffId)' })
  create(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.adminCreateProject(tenantIdOf(t, u), dto, u);
  }

  @Get(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  get(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.staffGetProject(tenantIdOf(t, u), id, u);
  }

  @Put(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Set guide, panel, members, title, status or the PBL tag' })
  update(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.adminUpdateProject(tenantIdOf(t, u), id, dto, u);
  }

  @Delete(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  remove(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.adminDeleteProject(tenantIdOf(t, u), id, u);
  }
}

@ApiTags('Faculty: Projects I guide')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('faculty/projects')
export class FacultyProjectsController {
  constructor(private readonly service: ProjectsService) {}

  @Get()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Projects I guide, review on a panel, or was asked to guide' })
  mine(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.myGuideProjects(tenantIdOf(t, u), u);
  }

  @Post(':id/decision')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Guide: APPROVE, CHANGES (with comment) or COMPLETE' })
  decide(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.guideDecision(tenantIdOf(t, u), id, dto, u);
  }

  @Post(':id/guide-request')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Accept or decline a request to guide (accept: true/false, comment)' })
  respond(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.respondGuideRequest(tenantIdOf(t, u), id, dto, u);
  }

  @Post(':id/reviews')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Enter review marks (stageId, marks: [{studentId, marks, remarks}])' })
  reviews(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.enterReviews(tenantIdOf(t, u), id, dto, u);
  }
}

@ApiTags('Students: My Project')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('students/portal/projects')
export class StudentProjectsController {
  constructor(private readonly service: ProjectsService) {}

  @Get()
  @Roles('STUDENT')
  @ApiOperation({ summary: "Project cycles of my batch and my project in each (my own marks only)" })
  overview(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.studentOverview(tenantIdOf(t, u), studentIdOf(u));
  }

  @Get('cycles/:cycleId/classmates')
  @Roles('STUDENT')
  classmates(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('cycleId') cycleId: string) {
    return this.service.classmates(tenantIdOf(t, u), studentIdOf(u), cycleId);
  }

  @Get('cycles/:cycleId/guides')
  @Roles('STUDENT')
  guides(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('cycleId') cycleId: string) {
    return this.service.guideOptions(tenantIdOf(t, u), studentIdOf(u), cycleId);
  }

  @Post()
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Form a team and propose a project (cycleId, title, abstract, memberIds, guideRequestStaffId)' })
  create(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.studentCreate(tenantIdOf(t, u), studentIdOf(u), dto);
  }

  @Patch(':id')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Edit title / abstract / guide request before approval' })
  update(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.studentUpdate(tenantIdOf(t, u), studentIdOf(u), id, dto);
  }

  @Post(':id/documents')
  @Roles('STUDENT')
  @ApiOperation({ summary: "Add a document (kind, title, fileId with purpose 'project' or url, stageId)" })
  addDoc(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.addDocument(tenantIdOf(t, u), studentIdOf(u), id, dto, u);
  }

  @Delete(':id/documents/:docId')
  @Roles('STUDENT')
  removeDoc(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Param('docId') docId: string) {
    return this.service.deleteDocument(tenantIdOf(t, u), studentIdOf(u), id, docId);
  }
}
