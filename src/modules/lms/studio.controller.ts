import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { StudioService } from './studio.service';

/**
 * Course Studio API, shared by platform content creators (no college), college authors
 * (faculty / LMS administrators) and the Super Admin (review and licences).
 * Not marked @RequiresModule: creators have no college; the service checks the college's LMS plan.
 */
const AUTHORS = ['CREATOR', 'FACULTY', 'CAMPUS_ADMIN', 'SUPER_ADMIN'];

@ApiTags('Course Studio (creators, college authors, review, licences)')
@Controller('studio')
export class StudioController {
  constructor(private readonly studio: StudioService) {}

  @Get('courses')
  @Roles(...AUTHORS)
  @ApiOperation({ summary: 'My courses (creator: own; college author: own; LMS admin with scope=all: whole college)' })
  async list(@CurrentUser() user: any, @Query('scope') scope?: string) {
    return this.studio.listMyCourses(await this.studio.resolveActor(user), scope);
  }

  @Post('courses')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Create a course draft' })
  async create(@CurrentUser() user: any, @Body() dto: any) {
    return this.studio.createCourse(await this.studio.resolveActor(user), dto);
  }

  @Get('courses/:id')
  @Roles(...AUTHORS)
  @ApiOperation({ summary: 'Course with modules and lessons (author or reviewer)' })
  async get(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.getCourse(await this.studio.resolveActor(user), id);
  }

  @Put('courses/:id')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Edit course details (Draft / Changes requested only)' })
  async update(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.studio.updateCourse(await this.studio.resolveActor(user), id, dto);
  }

  @Delete('courses/:id')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Delete a never-published course' })
  async remove(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.deleteCourse(await this.studio.resolveActor(user), id);
  }

  @Post('courses/:id/modules')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Add a module' })
  async addModule(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.studio.addModule(await this.studio.resolveActor(user), id, dto);
  }

  @Put('modules/:id')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Rename a module' })
  async updateModule(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.studio.updateModule(await this.studio.resolveActor(user), id, dto);
  }

  @Delete('modules/:id')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Delete a module and its lessons' })
  async deleteModule(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.deleteModule(await this.studio.resolveActor(user), id);
  }

  @Post('modules/:id/lessons')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Add a lesson (VIDEO link, ARTICLE text or QUIZ)' })
  async addLesson(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.studio.addLesson(await this.studio.resolveActor(user), id, dto);
  }

  @Put('lessons/:id')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Edit a lesson' })
  async updateLesson(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.studio.updateLesson(await this.studio.resolveActor(user), id, dto);
  }

  @Delete('lessons/:id')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Delete a lesson' })
  async deleteLesson(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.deleteLesson(await this.studio.resolveActor(user), id);
  }

  @Post('courses/:id/reorder')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Reorder modules and lessons' })
  async reorder(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.studio.reorder(await this.studio.resolveActor(user), id, dto);
  }

  @Post('courses/:id/submit')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Submit for review (editing locks)' })
  async submit(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.submitForReview(await this.studio.resolveActor(user), id);
  }

  @Post('courses/:id/withdraw')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Withdraw from review back to Draft' })
  async withdraw(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.withdrawFromReview(await this.studio.resolveActor(user), id);
  }

  @Get('courses/:id/analytics')
  @Roles(...AUTHORS)
  @ApiOperation({ summary: 'Enrolments and completion per college (no student details)' })
  async analytics(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.analytics(await this.studio.resolveActor(user), id);
  }

  // ---- review
  @Get('review-queue')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Courses waiting for review (Super Admin: creator courses; college reviewers: college courses)' })
  async queue(@CurrentUser() user: any) {
    return this.studio.reviewQueue(await this.studio.resolveActor(user));
  }

  @Post('courses/:id/review')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Approve (publish) or send back with a note' })
  async review(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: { decision?: string; note?: string }) {
    return this.studio.review(await this.studio.resolveActor(user), id, dto);
  }

  @Post('courses/:id/archive')
  @Roles(...AUTHORS)
  @ApiOperation({ summary: 'Archive a published course (hidden from students)' })
  async archive(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.archive(await this.studio.resolveActor(user), id);
  }

  @Post('courses/:id/new-version')
  @Roles('CREATOR', 'FACULTY', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Start (or continue) a new version of a published course; the live course stays published' })
  async startNewVersion(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.startNewVersion(await this.studio.resolveActor(user), id);
  }

  @Post('courses/:id/reopen')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Reviewer reopens a published / archived course for changes' })
  async reopen(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: { note?: string }) {
    return this.studio.reopen(await this.studio.resolveActor(user), id, dto);
  }

  // ---- licences (Super Admin)
  @Get('colleges')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Colleges a course can be licensed to' })
  async colleges(@CurrentUser() user: any) {
    return this.studio.collegesForLicensing(await this.studio.resolveActor(user));
  }

  @Get('courses/:id/licences')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Licences of a course' })
  async licences(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.listLicences(await this.studio.resolveActor(user), id);
  }

  @Post('courses/:id/licences')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'License a published course to a college' })
  async grant(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: { tenantId: string }) {
    return this.studio.grantLicence(await this.studio.resolveActor(user), id, dto?.tenantId);
  }

  @Post('licences/:id/revoke')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Revoke a licence' })
  async revoke(@CurrentUser() user: any, @Param('id') id: string) {
    return this.studio.revokeLicence(await this.studio.resolveActor(user), id);
  }
}
