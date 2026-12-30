import { Body, Controller, ForbiddenException, Get, Param, Patch, Post, Query, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ExamsS5Service } from './exams-s5.service';

@ApiTags('Examinations S5 (Transcripts, Grace & Malpractice)')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('examinations')
export class ExamsS5Controller {
  constructor(private readonly examsS5Service: ExamsS5Service) {}

  private ensureTenant(tenant: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context missing.');
    return id;
  }

  // --- TRANSCRIPTS ---
  @Get('transcripts')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  async listTranscripts(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
      return this.examsS5Service.listTranscripts(tenantId, { ...query, studentId: user.studentId });
    }
    return this.examsS5Service.listTranscripts(tenantId, query);
  }

  @Get('transcripts/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  async getTranscript(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.ensureTenant(tenant, user);
    const res = await this.examsS5Service.getTranscriptById(tenantId, id);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      if (!user?.studentId || res.studentId !== user.studentId) {
        throw new ForbiddenException('Students may only view their own transcripts.');
      }
    }
    return res;
  }

  @Post('transcripts')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async issueTranscript(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.examsS5Service.issueTranscript(this.ensureTenant(tenant, user), dto, user);
  }

  @Patch('transcripts/:id/revoke')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async revokeTranscript(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { reason: string },
  ) {
    return this.examsS5Service.revokeTranscript(this.ensureTenant(tenant, user), id, dto?.reason, user);
  }

  // --- GRACE & MODERATION ---
  @Get('adjustments')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async listAdjustments(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.examsS5Service.listMarkAdjustments(this.ensureTenant(tenant, user), query);
  }

  @Post('adjustments/grace')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async applyGrace(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.examsS5Service.applyGraceMarks(this.ensureTenant(tenant, user), dto, user);
  }

  @Post('adjustments/moderation')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async applyModeration(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.examsS5Service.applyModeration(this.ensureTenant(tenant, user), dto, user);
  }

  // --- MALPRACTICE ---
  @Get('malpractice')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY', 'STUDENT')
  async listMalpractice(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
      return this.examsS5Service.listMalpracticeCases(tenantId, { ...query, studentId: user.studentId });
    }
    return this.examsS5Service.listMalpracticeCases(tenantId, query);
  }

  @Post('malpractice')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async reportMalpractice(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.examsS5Service.reportMalpractice(this.ensureTenant(tenant, user), dto, user);
  }

  @Patch('malpractice/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async decideMalpractice(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.examsS5Service.decideMalpractice(this.ensureTenant(tenant, user), id, dto, user);
  }
}
