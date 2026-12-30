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
  Res,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { PayrollService } from './payroll.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Operations & HR: Payroll & Payslips')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('payroll')
export class PayrollController {
  constructor(private readonly payrollService: PayrollService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) {
      throw new UnauthorizedException('Tenant context required for payroll operations.');
    }
    return id;
  }

  // ==========================================
  // PAYROLL RUNS & DISBURSEMENT
  // ==========================================
  @Get('runs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List payroll batch runs' })
  async getPayrollRuns(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.findAllRuns(tenantId);
  }

  @Post('runs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Generate automated payroll run and generate payslips' })
  async generatePayrollRun(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.generatePayrollRun(tenantId, dto);
  }

  @Post('runs/:id/disburse')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Disburse payroll and mark all payslips paid' })
  async disbursePayroll(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.disbursePayroll(tenantId, id);
  }

  // ==========================================
  // PAYSLIPS
  // ==========================================
  @Get('payslips')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'List generated payslips with filters' })
  async getPayslips(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase();
    if (role === 'FACULTY' || role === 'STAFF') {
      if (!user.staffId) {
        throw new ForbiddenException('Staff identity not associated with user token.');
      }
      query = { ...(query || {}), staffId: user.staffId };
    }
    return this.payrollService.findAllPayslips(tenantId, query);
  }

  @Get('payslips/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'Export payslips as Excel/CSV' })
  async exportPayslips(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const role = (user?.role || '').toUpperCase();
    if (role === 'FACULTY' || role === 'STAFF') {
      if (!user.staffId) {
        throw new ForbiddenException('Staff identity not associated with user token.');
      }
      query = { ...(query || {}), staffId: user.staffId };
    }
    return this.payrollService.exportPayslips(tenantId, query, res);
  }

  // ==========================================
  // PAYROLL COMPONENTS
  // ==========================================
  @Get('components')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List salary components' })
  async getComponents(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.findAllComponents(tenantId);
  }

  @Post('components')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create salary component' })
  async createComponent(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.createComponent(tenantId, dto);
  }

  @Put('components/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update salary component' })
  async updateComponent(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.updateComponent(tenantId, id, dto);
  }

  @Delete('components/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete salary component' })
  async deleteComponent(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.deleteComponent(tenantId, id);
  }

  // ==========================================
  // SALARY STRUCTURES
  // ==========================================
  @Get('structures')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List salary structures' })
  async getStructures(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.findAllStructures(tenantId);
  }

  @Post('structures')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create salary structure' })
  async createStructure(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.createStructure(tenantId, dto);
  }

  @Put('structures/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update salary structure' })
  async updateStructure(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.updateStructure(tenantId, id, dto);
  }

  @Delete('structures/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete salary structure' })
  async deleteStructure(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.deleteStructure(tenantId, id);
  }

  // ==========================================
  // F5: STATUTORY SETTINGS, DECLARATIONS, APPROVAL & REPORTS
  // ==========================================
  @Get('statutory-settings')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  getStatutorySettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query('fy') fy?: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.getOrInitStatutorySettings(tenantId, fy);
  }

  @Put('statutory-settings')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  upsertStatutorySettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.upsertStatutorySettings(tenantId, dto);
  }

  @Get('tax-declarations')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'SUPER_ADMIN')
  getTaxDeclarations(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('fy') fy?: string,
    @Query('staffId') staffId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const isAdmin = role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN' || Boolean(user?.isOrgAdmin) || Boolean(user?.actingAsAdmin);
    const targetStaffId = isAdmin ? staffId : user?.staffId;
    if (!isAdmin && !targetStaffId) throw new ForbiddenException('Staff identity not found.');
    return this.payrollService.getTaxDeclarations(tenantId, fy, targetStaffId);
  }

  @Put('tax-declarations')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'SUPER_ADMIN')
  upsertTaxDeclaration(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const isAdmin = role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN' || Boolean(user?.isOrgAdmin) || Boolean(user?.actingAsAdmin);
    const targetStaffId = isAdmin && dto?.staffId ? String(dto.staffId) : user?.staffId;
    if (!targetStaffId) throw new ForbiddenException('Staff identity not found.');
    return this.payrollService.upsertTaxDeclaration(tenantId, targetStaffId, dto);
  }

  @Patch('staff/:staffId/statutory')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  updateStaffStatutory(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('staffId') staffId: string,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.updateStaffStatutory(tenantId, staffId, dto);
  }

  @Post('runs/:id/approve')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  approveRun(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.approveRun(tenantId, id, user);
  }

  @Get('runs/:id/register')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportSalaryRegister(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.exportSalaryRegister(tenantId, id, res);
  }

  @Get('runs/:id/bank-transfer')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportBankTransfer(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.exportBankTransferCsv(tenantId, id, res);
  }

  @Get('runs/:id/pf-ecr')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportPfEcr(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.exportPfEcr(tenantId, id, res);
  }

  @Get('runs/:id/esi-summary')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportEsiSummary(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.exportEsiSummary(tenantId, id, res);
  }

  @Get('runs/:id/pt-summary')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportPtSummary(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.exportPtSummary(tenantId, id, res);
  }

  @Get('runs/:id/tds-summary')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportTdsSummary(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.payrollService.exportTdsSummary(tenantId, id, res);
  }

  @Get('form16')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'SUPER_ADMIN')
  getForm16(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('fy') fy: string,
    @Query('staffId') staffId?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const isAdmin = role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN' || Boolean(user?.isOrgAdmin) || Boolean(user?.actingAsAdmin);
    const targetStaffId = isAdmin ? staffId : user?.staffId;
    if (!isAdmin && !targetStaffId) throw new ForbiddenException('Staff identity not found.');
    return this.payrollService.getForm16Summary(tenantId, fy, targetStaffId);
  }
}

@ApiTags('Operations & HR: Designations')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('hr')
export class HrDesignationsController {
  constructor(private readonly payrollService: PayrollService) {}

  @Get('designations')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List standard and college-specific HR designations' })
  async getDesignations(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = tenant?.id || user?.tenantId;
    if (!tenantId) {
      throw new UnauthorizedException('Tenant context required.');
    }
    return this.payrollService.getDesignations(tenantId);
  }

  @Get('policies')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Employment types and leave policies from HR Settings' })
  async getHrPolicies(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = tenant?.id || user?.tenantId;
    if (!tenantId) throw new UnauthorizedException('Tenant context required.');
    return this.payrollService.getHrPolicies(tenantId);
  }

  @Get('leave-balance')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Leave types and balance of one staff member for the year' })
  async getLeaveBalance(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('staffId') staffId: string,
    @Query('year') year?: string,
  ) {
    const tenantId = tenant?.id || user?.tenantId;
    if (!tenantId) throw new UnauthorizedException('Tenant context required.');
    return this.payrollService.getLeaveBalance(tenantId, staffId, year ? parseInt(year, 10) : undefined);
  }
}
