import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Query, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ElectivesService } from './electives.service';

@ApiTags('Electives & Specialization Tracks')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('academics/electives')
export class ElectivesController {
  constructor(private readonly electivesService: ElectivesService) {}

  private ensureTenant(tenant: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context missing.');
    return id;
  }

  // --- TRACKS ---
  @Get('tracks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'List specialization tracks' })
  async getTracks(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.electivesService.getTracks(this.ensureTenant(tenant, user), query);
  }

  @Post('tracks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create or update specialization track' })
  async upsertTrack(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.electivesService.upsertTrack(this.ensureTenant(tenant, user), dto);
  }

  @Delete('tracks/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteTrack(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    return this.electivesService.deleteTrack(this.ensureTenant(tenant, user), id);
  }

  @Get('student-tracks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  async getStudentTracks(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
      return this.electivesService.getStudentTracks(tenantId, { ...query, studentId: user.studentId });
    }
    return this.electivesService.getStudentTracks(tenantId, query);
  }

  @Post('student-tracks')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'STUDENT')
  async chooseTrack(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT' && !user?.studentId) throw new ForbiddenException('Student profile not linked.');
    const studentId = role === 'STUDENT' ? user.studentId : dto.studentId;
    return this.electivesService.chooseTrack(tenantId, studentId, dto.trackId, user);
  }

  @Patch('student-tracks/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async decideStudentTrack(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string; reason?: string },
  ) {
    return this.electivesService.decideStudentTrack(this.ensureTenant(tenant, user), id, dto?.decision, dto?.reason, user);
  }

  // --- ELECTIVE GROUPS ---
  @Get('groups')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  async getGroups(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.electivesService.getGroups(this.ensureTenant(tenant, user), query);
  }

  @Post('groups')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async upsertGroup(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.electivesService.upsertGroup(this.ensureTenant(tenant, user), dto);
  }

  @Delete('groups/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async deleteGroup(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    return this.electivesService.deleteGroup(this.ensureTenant(tenant, user), id);
  }

  @Post('groups/:id/subjects')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async assignSubjectsToGroup(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { items: Array<{ subjectId: string; maxSeats?: number | null; offeredToProgramIds?: string[] | null }> },
  ) {
    return this.electivesService.assignSubjectsToGroup(this.ensureTenant(tenant, user), id, dto?.items || []);
  }

  // --- REGISTRATION WINDOWS ---
  @Get('windows')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  async getWindows(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.electivesService.getWindows(this.ensureTenant(tenant, user), query);
  }

  @Post('windows')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async upsertWindow(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.electivesService.upsertWindow(this.ensureTenant(tenant, user), dto);
  }

  @Patch('windows/:id/status')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async updateWindowStatus(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { status: string },
  ) {
    return this.electivesService.updateWindowStatus(this.ensureTenant(tenant, user), id, dto?.status, user);
  }

  // --- STUDENT PORTAL & REGISTRATIONS ---
  @Get('portal-options')
  @Roles('STUDENT', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async getPortalOptions(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('studentId') queryStudentId?: string,
  ) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT' && !user?.studentId) throw new ForbiddenException('Student profile not linked.');
    const studentId = role === 'STUDENT' ? user.studentId : queryStudentId;
    return this.electivesService.getStudentPortalOptions(tenantId, studentId || '');
  }

  @Get('registrations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async listRegistrations(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.electivesService.listRegistrations(this.ensureTenant(tenant, user), query, user);
  }

  @Post('registrations')
  @Roles('STUDENT', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async registerSubject(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT' && !user?.studentId) throw new ForbiddenException('Student profile not linked.');
    const studentId = role === 'STUDENT' ? user.studentId : dto.studentId;
    return this.electivesService.registerSubject(tenantId, studentId, dto, user);
  }

  @Post('registrations/:id/withdraw')
  @Roles('STUDENT', 'CAMPUS_ADMIN', 'SUPER_ADMIN')
  async withdrawRegistration(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { reason?: string },
  ) {
    return this.electivesService.withdrawRegistration(this.ensureTenant(tenant, user), id, dto?.reason || '', user);
  }

  @Patch('registrations/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async decideRegistration(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string; reason?: string },
  ) {
    return this.electivesService.decideRegistration(this.ensureTenant(tenant, user), id, dto?.decision, dto?.reason, user);
  }

  @Post('registrations/bulk')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async bulkAssign(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.electivesService.bulkAssign(this.ensureTenant(tenant, user), dto, user);
  }

  // --- ELECTIVE CLASSES ---
  @Get('classes')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async getClasses(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.electivesService.getClasses(this.ensureTenant(tenant, user), query);
  }

  @Post('classes/form')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async formClasses(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.electivesService.formClasses(this.ensureTenant(tenant, user), dto, user);
  }

  @Post('classes/:id/assign')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async assignClassTeachingAndSlot(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.electivesService.assignClassTeachingAndSlot(this.ensureTenant(tenant, user), id, dto);
  }
}
