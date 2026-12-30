import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UnauthorizedException,
  UseGuards,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { AuthService } from './auth.service';
import { LoginDto, SuperAdminLoginDto, RefreshTokenDto } from './dto/login.dto';
import { Public } from '../../common/decorators/public.decorator';
import { RateLimit, RateLimitGuard } from '../../common/security/rate-limit.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Tenant } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';

function requestedGroups(body: any): any[] | null {
  if (Array.isArray(body?.access_group_ids)) return body.access_group_ids;
  if (Array.isArray(body?.access_groups)) return body.access_groups;
  return null;
}

@ApiTags('Authentication & User Management')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required.');
    return id;
  }

  @Public()
  @Post('login')
  @UseGuards(RateLimitGuard)
  // M1: a campus behind one internet connection can exceed 100 logins in 15 minutes; the
  // 10-per-account limit already stops password guessing.
  @RateLimit({ name: 'login', windowSeconds: 900, perIdentifier: 10, perAddress: 1000 })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Multi-Tenant Campus Login (Student, Faculty, Staff, Parent)' })
  @ApiResponse({ status: 200, description: 'User authenticated successfully' })
  async login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Public()
  @Post('superadmin/login')
  @UseGuards(RateLimitGuard)
  @RateLimit({ name: 'sa-login', windowSeconds: 900, perIdentifier: 5, perAddress: 30 })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Global Super Admin Login' })
  @ApiResponse({ status: 200, description: 'Super Admin authenticated successfully' })
  async superAdminLogin(@Body() dto: SuperAdminLoginDto) {
    return this.authService.superAdminLogin(dto);
  }

  @Public()
  @Post('creator/login')
  @UseGuards(RateLimitGuard)
  @RateLimit({ name: 'creator-login', windowSeconds: 900, perIdentifier: 10, perAddress: 60 })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Content creator login (platform account, no institution)' })
  async creatorLogin(@Body() dto: SuperAdminLoginDto) {
    return this.authService.creatorLogin(dto);
  }

  @Public()
  @Post('refresh')
  @UseGuards(RateLimitGuard)
  @RateLimit({ name: 'refresh', windowSeconds: 300, perIdentifier: 60, perAddress: 600 })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh Access Token using long-lived Refresh Token' })
  async refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto);
  }

  @Get('users')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'List all institutional users for tenant' })
  async getUsers(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.getTenantId(tenant, user);
    await this.authService.assertCanManageUsers(tenantId, user);
    return this.authService.getUsers(tenantId, query);
  }

  @Get('users/export')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Export institutional users as XLSX or CSV' })
  async exportUsers(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any, @Res() res: Response) {
    const tenantId = this.getTenantId(tenant, user);
    await this.authService.assertCanManageUsers(tenantId, user);
    const rows = await this.authService.exportUsers(tenantId, query);
    return sendTabularExport(res, {
      filename: 'users_export',
      sheetName: 'Users',
      format: query?.format,
      rows,
      columns: [
        { header: 'Code / Roll No', value: (u) => u.employee_code || '' },
        { header: 'Full Name', value: (u) => u.full_name },
        { header: 'Email', value: (u) => u.email || '' },
        { header: 'Phone', value: (u) => u.phone || '' },
        { header: 'Role', value: (u) => u.role },
        { header: 'Department', value: (u) => u.department || '' },
        { header: 'Designation', value: (u) => u.designation || '' },
        { header: 'Status', value: (u) => u.status },
        { header: 'Created', value: (u) => u.created_at },
      ],
    });
  }

  @Post('users')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Create user credential' })
  async createUser(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() body: any) {
    const tenantId = this.getTenantId(tenant, user);
    await this.authService.assertCanManageUsers(tenantId, user, {
      newGroups: requestedGroups(body),
      newRole: body?.role || null,
      newEmail: body?.email || null,
    });
    return this.authService.createUser(tenantId, body);
  }

  @Put('users/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Update user credential' })
  async updateUser(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    await this.authService.assertCanManageUsers(tenantId, user, {
      targetUserId: id,
      newGroups: requestedGroups(body),
      newRole: body?.role || null,
      newEmail: body?.email || null,
    });
    return this.authService.updateUser(tenantId, id, body);
  }

  @Delete('users/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Delete user credential' })
  async deleteUser(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    await this.authService.assertCanManageUsers(tenantId, user, { targetUserId: id });
    return this.authService.deleteUser(tenantId, id, user);
  }

  @Get('access-groups')
  @ApiOperation({ summary: 'List the institution\'s access groups with their permissions' })
  async getAccessGroups(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.authService.getAccessGroups(tenantId);
  }

  @Get('me/access')
  @ApiOperation({ summary: 'What the signed-in user may do now: role, permissions, access groups' })
  async getMyAccess(@CurrentUser() user: any) {
    return this.authService.getMyAccess(user);
  }

  @Get('permission-catalog')
  @ApiOperation({ summary: 'Every permission an access group can grant, by module' })
  getPermissionCatalog() {
    return this.authService.getPermissionCatalog();
  }

  @Post('change-password')
  @UseGuards(RateLimitGuard)
  @RateLimit({ name: 'change-password', windowSeconds: 900, perIdentifier: 10, perAddress: 500 })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Change your own password' })
  async changePassword(@CurrentUser() user: any, @Body() body: any) {
    return this.authService.changePassword(user, body?.currentPassword, body?.newPassword);
  }

  @Get('audit-logs/summary')
  @ApiOperation({ summary: 'Module-wise audit log summary for Organization Admin or sys_audit_logs role' })
  async getAuditLogSummary(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    await this.auditService.assertCanViewAuditLogs(tenantId, user);
    return this.auditService.getModuleSummary(tenantId, query);
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'Paginated security audit trail logs' })
  async getAuditLogs(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    await this.auditService.assertCanViewAuditLogs(tenantId, user);
    return this.auditService.queryLogs(tenantId, query);
  }

  @Get('audit-logs/export')
  @ApiOperation({ summary: 'Export security audit trail logs as Excel/CSV' })
  async exportAuditLogs(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    await this.auditService.assertCanViewAuditLogs(tenantId, user);
    return this.auditService.exportLogs(tenantId, query, res);
  }
}
