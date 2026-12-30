import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { ObeService } from './obe.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';
import { RequiresModule } from '../../common/decorators/requires-module.decorator';

@ApiTags('Outcome-Based Education (OBE)')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@RequiresModule('obe')
@Controller('obe')
export class ObeController {
  constructor(private readonly obeService: ObeService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for OBE operations.');
    return id;
  }

  @Get('cos')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List Course Outcomes (COs)' })
  async findCos(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query('subjectId') subjectId?: string) {
    return this.obeService.findCos(this.getTenantId(tenant, user), subjectId, user);
  }

  @Post('cos')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Define new Course Outcome' })
  async createCo(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.obeService.createCo(this.getTenantId(tenant, user), dto, user);
  }

  @Put('cos/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Update Course Outcome' })
  async updateCo(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.obeService.updateCo(this.getTenantId(tenant, user), id, dto, user);
  }

  @Delete('cos/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Delete Course Outcome' })
  async deleteCo(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    return this.obeService.deleteCo(this.getTenantId(tenant, user), id, user);
  }

  @Get('pos')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'List Program Outcomes (POs/PSOs)' })
  async findPos(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query('programId') programId?: string) {
    return this.obeService.findPos(this.getTenantId(tenant, user), programId, user);
  }

  @Post('pos')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Define new Program Outcome' })
  async createPo(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.obeService.createPo(this.getTenantId(tenant, user), dto, user);
  }

  @Put('pos/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Update Program Outcome' })
  async updatePo(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.obeService.updatePo(this.getTenantId(tenant, user), id, dto, user);
  }

  @Delete('pos/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Delete Program Outcome' })
  async deletePo(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    return this.obeService.deletePo(this.getTenantId(tenant, user), id, user);
  }

  @Post('pos/seed/:programId')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Auto-seed standard NBA/NAAC Program Outcomes into database' })
  async seedPos(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('programId') programId: string,
    @Query('force') force?: string,
  ) {
    return this.obeService.seedStandardPosForProgram(
      this.getTenantId(tenant, user),
      programId,
      force === 'true' || force === '1',
      user,
    );
  }

  @Get('matrix/:subjectId')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STUDENT')
  @ApiOperation({ summary: 'Get CO-PO Articulation Matrix for a course' })
  async findMatrix(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('subjectId') subjectId: string) {
    return this.obeService.findCoPoMatrix(this.getTenantId(tenant, user), subjectId, user);
  }

  @Post('matrix/mapping')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Save CO-PO Correlation Mapping (1=Low, 2=Med, 3=High)' })
  async saveMapping(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.obeService.saveCoPoMapping(this.getTenantId(tenant, user), dto, user);
  }

  @Get('attainment-report')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Compute NBA CO-PO Attainment Analysis Report' })
  async getAttainmentReport(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('subjectId') subjectId: string,
    @Query('academicYear') academicYear?: string,
  ) {
    return this.obeService.calculateAttainmentReport(
      this.getTenantId(tenant, user),
      subjectId,
      academicYear,
      user,
    );
  }

  @Get('po-attainment')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Compute Program-level PO Attainment aggregated across subjects' })
  async getPoAttainment(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('programId') programId?: string,
    @Query('academicYear') academicYear?: string,
  ) {
    return this.obeService.calculatePoAttainment(
      this.getTenantId(tenant, user),
      programId,
      academicYear,
      user,
    );
  }

  @Post('exit-survey')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Create (or return) the course exit survey of a subject for an academic year' })
  async createExitSurvey(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.obeService.createExitSurvey(this.getTenantId(tenant, user), String(dto?.subjectId || ''), dto?.academicYear, user);
  }

  @Post('attainment/freeze')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Save the CO attainment of a subject for an academic year (admin or HOD)' })
  async freezeAttainment(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.obeService.freezeSubjectAttainment(this.getTenantId(tenant, user), String(dto?.subjectId || ''), dto?.academicYear, user);
  }

  @Post('po-attainment/freeze')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Save the PO attainment of a program for an academic year (admin or HOD)' })
  async freezePoAttainment(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.obeService.freezeProgramAttainment(this.getTenantId(tenant, user), String(dto?.programId || ''), dto?.academicYear, user);
  }

  @Post('import/cos')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Bulk upload course outcomes (preview first; preview=false applies)' })
  async importCos(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.obeService.importCourseOutcomes(this.getTenantId(tenant, user), dto, user);
  }

  @Post('import/mappings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Bulk upload CO–PO mapping (preview first; preview=false applies)' })
  async importMappings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.obeService.importCoPoMappings(this.getTenantId(tenant, user), dto, user);
  }
}
