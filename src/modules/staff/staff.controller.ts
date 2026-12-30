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
} from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { maskPii } from '../dpdp/dpdp.service';
import { StaffService } from './staff.service';
import { AccessService } from '../../common/access/access.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Operations & HR: Staff Directory')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('staff')
export class StaffController {
  constructor(
    private readonly staffService: StaffService,
    private readonly accessService: AccessService,
  ) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for staff operations.');
    return id;
  }

  private async canSeeSalary(tenantId: string, user: any): Promise<boolean> {
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    if (role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || user?.isOrgAdmin) {
      return true;
    }
    const userId = user?.id || user?.userId || user?.sub;
    if (!userId) return false;
    return this.accessService.hasAnyPermission(tenantId, userId, ['hr_employees', 'hr_payroll', 'staff_manage']);
  }

  private hasPiiView(user: any): boolean {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    return role === 'SUPER_ADMIN' || (Array.isArray(user?.permissions) && user.permissions.includes('pii_view'));
  }

  private maskStaffPii(row: any) {
    if (!row || typeof row !== 'object') return row;
    return {
      ...row,
      ...(row.panNumber ? { panNumber: maskPii(row.panNumber) } : {}),
      ...(row.bankAccount ? { bankAccount: maskPii(row.bankAccount) } : {}),
    };
  }

  private stripSensitiveStaff(row: any) {
    if (!row || typeof row !== 'object') return row;
    const { panNumber, bankAccount, bankIfsc, basicSalary, payslips, ...rest } = row;
    return rest;
  }

  // ==========================================
  // STAFF DIRECTORY
  // ==========================================
  @Get()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'List staff members with search, department & status filters' })
  async getStaff(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    const result: any = await this.staffService.findAll(tenantId, query);
    if (await this.canSeeSalary(tenantId, user)) {
      if (this.hasPiiView(user)) return result;
      if (Array.isArray(result)) return result.map((r) => this.maskStaffPii(r));
      if (result && Array.isArray(result.items)) {
        return { ...result, items: result.items.map((r: any) => this.maskStaffPii(r)) };
      }
      return result;
    }
    // Non-HR/non-admin users see the directory, not salary, PAN or bank details.
    if (Array.isArray(result)) return result.map((r) => this.stripSensitiveStaff(r));
    if (result && Array.isArray(result.items)) {
      return { ...result, items: result.items.map((r: any) => this.stripSensitiveStaff(r)) };
    }
    if (result && Array.isArray(result.data)) {
      return { ...result, data: result.data.map((r: any) => this.stripSensitiveStaff(r)) };
    }
    return result;
  }

  @Get('export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'Export staff directory as Excel/CSV' })
  async exportStaff(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const stripSensitive = !(await this.canSeeSalary(tenantId, user));
    return this.staffService.exportStaff(tenantId, query, res, stripSensitive);
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create new staff employee profile' })
  async createStaff(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.create(tenantId, dto, user);
  }

  @Post('bulk-import')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Bulk import staff employee profiles from Excel / CSV' })
  async bulkImport(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() body: any) {
    const tenantId = this.getTenantId(tenant, user);
    const items = Array.isArray(body) ? body : (body.items || body.employees || []);
    return this.staffService.bulkImport(tenantId, items);
  }

  // ==========================================
  // STAFF DUTIES & WORKLOAD ALLOCATIONS
  // ==========================================
  @Get('duties')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'List faculty & staff duties' })
  async getDuties(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.findAllDuties(tenantId, query);
  }

  @Post('duties')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Assign new faculty duty' })
  async createDuty(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.createDuty(tenantId, dto);
  }

  @Put('duties/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update duty assignment' })
  async updateDuty(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.updateDuty(tenantId, id, dto);
  }

  @Delete('duties/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete duty assignment' })
  async deleteDuty(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.deleteDuty(tenantId, id);
  }

  // ==========================================
  // STAFF CERTIFICATES & ATTESTATIONS
  // ==========================================
  @Get('certificates')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'List generated staff certificates' })
  async getCertificates(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.findAllCertificates(tenantId, query);
  }

  @Post('certificates')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Issue new service / experience certificate' })
  async createCertificate(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.createCertificate(tenantId, dto);
  }

  @Delete('certificates/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete certificate record' })
  async deleteCertificate(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.deleteCertificate(tenantId, id);
  }

  // ==========================================
  // STAFF ONBOARDING CHECKLISTS
  // ==========================================
  @Get('checklists')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List staff onboarding and exit checklists' })
  async getChecklists(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.findAllChecklists(tenantId, query);
  }

  @Post('checklists')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Add checklist item' })
  async createChecklist(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.createChecklist(tenantId, dto);
  }

  @Put('checklists/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update checklist item' })
  async updateChecklist(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.updateChecklist(tenantId, id, dto);
  }

  @Delete('checklists/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete checklist item' })
  async deleteChecklist(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.deleteChecklist(tenantId, id);
  }

  // ==========================================
  // STAFF APPRAISALS
  // ==========================================
  @Get('appraisals')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'List staff performance appraisals' })
  async getAppraisals(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.getAppraisals(tenantId, query);
  }

  @Post('appraisals')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Create staff performance appraisal' })
  async createAppraisal(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.createAppraisal(tenantId, dto, user);
  }

  @Patch('appraisals/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Update staff performance appraisal (forward-only status; closed is read-only)' })
  async updateAppraisal(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.updateAppraisal(tenantId, id, dto, user);
  }

  // ==========================================
  // STAFF 360 PROFILE
  // ==========================================
  @Get(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'Get staff 360 profile with leave and payroll summary' })
  async getStaffById(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    const staff = await this.staffService.findById(tenantId, id);
    if (await this.canSeeSalary(tenantId, user)) {
      return this.hasPiiView(user) ? staff : this.maskStaffPii(staff);
    }
    return this.stripSensitiveStaff(staff);
  }

  @Put(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update staff member profile' })
  async updateStaff(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.update(tenantId, id, dto);
  }

  @Post(':id/reset-password')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Issue a one-time login password for a staff member' })
  async resetStaffPassword(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.resetStaffPassword(tenantId, id, user);
  }

  @Delete(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete staff member profile' })
  async deleteStaff(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const tenantId = this.getTenantId(tenant, user);
    return this.staffService.delete(tenantId, id);
  }
}
