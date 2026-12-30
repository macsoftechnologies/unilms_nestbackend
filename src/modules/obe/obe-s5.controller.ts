import { Body, Controller, Get, Param, Patch, Post, Query, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ObeS5Service } from './obe-s5.service';

@ApiTags('OBE S5 (Surveys, Action Plans & Articulation Matrix)')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('obe')
export class ObeS5Controller {
  constructor(private readonly obeS5Service: ObeS5Service) {}

  private ensureTenant(tenant: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context missing.');
    return id;
  }

  @Get('indirect-po-attainment')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async getIndirectPoAttainment(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('programId') programId: string,
    @Query('academicYear') academicYear?: string,
  ) {
    return this.obeS5Service.getIndirectPoAttainment(this.ensureTenant(tenant, user), programId, academicYear);
  }

  @Get('action-plans')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async listActionPlans(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    return this.obeS5Service.listActionPlans(this.ensureTenant(tenant, user), query);
  }

  @Post('action-plans/generate')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async generateActionPlans(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: { programId: string; academicYear: string },
  ) {
    return this.obeS5Service.generateActionPlansFromFrozen(this.ensureTenant(tenant, user), dto?.programId, dto?.academicYear);
  }

  @Patch('action-plans/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async updateActionPlan(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.obeS5Service.updateActionPlan(this.ensureTenant(tenant, user), id, dto, user);
  }

  @Get('articulation-matrix')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  async getArticulationMatrix(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('programId') programId: string,
    @Query('regulationId') regulationId?: string,
  ) {
    return this.obeS5Service.getCourseArticulationMatrix(this.ensureTenant(tenant, user), programId, regulationId);
  }
}
