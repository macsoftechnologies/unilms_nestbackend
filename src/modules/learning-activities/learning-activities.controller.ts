import { Body, Controller, Delete, Get, Param, Post, Put, Query, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { LearningActivitiesService } from './learning-activities.service';

const tenantIdOf = (tenant?: Tenant, user?: any) => {
  const id = tenant?.id || user?.tenantId;
  if (!id) throw new UnauthorizedException('Tenant context required.');
  return id;
};
const studentIdOf = (user: any) => {
  if (!user?.studentId) throw new UnauthorizedException('Student profile required.');
  return user.studentId as string;
};

@ApiTags('Faculty: Student Groups')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('faculty')
export class FacultyGroupsController {
  constructor(private readonly service: LearningActivitiesService) {}

  @Get('group-sets')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Group sets the teacher can manage (filter by subjectId, sectionId)' })
  list(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query('subjectId') subjectId?: string, @Query('sectionId') sectionId?: string) {
    return this.service.listGroupSets(tenantIdOf(t, u), u, { subjectId, sectionId });
  }

  @Post('group-sets')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Create a group set (subjectId, sectionId, name)' })
  create(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.createGroupSet(tenantIdOf(t, u), dto, u);
  }

  @Get('group-sets/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  get(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.getGroupSet(tenantIdOf(t, u), id, u);
  }

  @Put('group-sets/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Rename a group set' })
  rename(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.renameGroupSet(tenantIdOf(t, u), id, dto, u);
  }

  @Delete('group-sets/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Delete a group set no assignment uses' })
  remove(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.deleteGroupSet(tenantIdOf(t, u), id, u);
  }

  @Post('group-sets/:id/auto')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Make groups at random or by roll number (mode, groupSize)' })
  auto(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.autoGroups(tenantIdOf(t, u), id, dto, u);
  }

  @Put('group-sets/:id/groups')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Save all groups and members of a set in one call' })
  save(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.saveGroups(tenantIdOf(t, u), id, dto, u);
  }

  @Get('sections/:id/peer-teachers')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Peer teachers of a section (class teacher, HOD, admin)' })
  sectionPeerTeachers(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.sectionPeerTeachers(tenantIdOf(t, u), id, u);
  }
}

@ApiTags('Academics: Group Work')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('academics')
export class AssessmentActivitiesController {
  constructor(private readonly service: LearningActivitiesService) {}

  @Post('assessments/:id/grade-group')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Grade a group once (groupId, score or rubricScores, feedback); copied to every member' })
  gradeGroup(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.gradeGroup(tenantIdOf(t, u), id, dto, u);
  }

  @Get('assessments/:id/peer-ratings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'Teacher: average rating per member. Student: only the ratings they gave.' })
  peerRatings(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    const tenantId = tenantIdOf(t, u);
    if (String(u?.baseRole || u?.role || '').toUpperCase() === 'STUDENT') return this.service.myPeerRatings(tenantId, id, studentIdOf(u));
    return this.service.peerRatingAverages(tenantId, id, u);
  }

  @Post('assessments/:id/peer-ratings')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Student rates the other members of their group (1-5)' })
  ratePeers(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.ratePeers(tenantIdOf(t, u), id, studentIdOf(u), dto);
  }

  @Post('assessments/:id/self-study-done')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Student marks a self-study task done' })
  selfStudyDone(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.selfStudyDone(tenantIdOf(t, u), id, studentIdOf(u));
  }
}

@ApiTags('Students: Groups & Peer Teaching')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('students')
export class StudentActivitiesController {
  constructor(private readonly service: LearningActivitiesService) {}

  @Get('portal/groups')
  @Roles('STUDENT')
  @ApiOperation({ summary: "The student's own groups and members" })
  myGroups(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.studentGroups(tenantIdOf(t, u), studentIdOf(u));
  }

  @Get('portal/peer-teaching')
  @Roles('STUDENT')
  @ApiOperation({ summary: "The student's own peer teaching sessions" })
  myPeerTeaching(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.peerTeaching(tenantIdOf(t, u), studentIdOf(u));
  }

  @Get(':id/peer-teaching')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'Peer teaching sessions of a student (their teachers, class teacher, HOD, admin)' })
  async peerTeaching(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    const tenantId = tenantIdOf(t, u);
    await this.service.assertCanViewStudent(tenantId, u, id);
    return this.service.peerTeaching(tenantId, id);
  }
}
