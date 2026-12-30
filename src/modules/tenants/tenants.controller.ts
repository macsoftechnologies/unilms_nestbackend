import { Controller, Get, Post, Patch, Body, Query, Headers, Param, Req, UnauthorizedException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { TenantsService } from './tenants.service';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Tenant } from '@prisma/client';
import { AccessService } from '../../common/access/access.service';
import { settingKeyPermissions } from '../../common/access/route-permissions';

/**
 * Institution key/value settings are shared by many screens, so access is checked per key:
 *  - "user_access_group:*" and "user_class_teacher:*" keys can never be read or written here.
 *  - Students & parents may read only a few public institution keys.
 *  - Content creators have no college and no institution settings (they use the course studio).
 *  - Staff and faculty may save a key only with the permission that key needs
 *    (SETTING_KEY_PERMISSIONS); unknown keys only by institution administrators.
 */
const PROTECTED_KEY_PREFIXES = ['user_access_group:', 'user_class_teacher:', 'system:'];
const STUDENT_PARENT_READABLE_KEYS = ['org_holidays', 'org_college_details', 'org_contact_details'];
const CREATOR_KEYS: string[] = [];

function normRole(user: any): string {
  return String(user?.role || '').toUpperCase().replace(/-/g, '_');
}

function baseRole(user: any): string {
  return String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
}

function assertSettingReadable(user: any, key: string) {
  const k = String(key || '').trim();
  if (!k || k.length > 120) throw new BadRequestException('Invalid setting key.');
  const role = baseRole(user);
  if (role === 'SUPER_ADMIN') return;
  if (PROTECTED_KEY_PREFIXES.some((p) => k.startsWith(p))) {
    throw new ForbiddenException('Access groups are managed from Users & Access only.');
  }
  if (role === 'STUDENT' || role === 'PARENT') {
    if (STUDENT_PARENT_READABLE_KEYS.includes(k)) return;
    throw new ForbiddenException('You do not have access to this institution setting.');
  }
  if (role === 'CREATOR') {
    if (CREATOR_KEYS.includes(k)) return;
    throw new ForbiddenException('You do not have access to this institution setting.');
  }
}

@ApiTags('Tenants')
@Controller('tenants')
export class TenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly access: AccessService,
  ) {}

  private async assertSettingWritable(user: any, tenantId: string, key: string) {
    assertSettingReadable(user, key);
    const role = baseRole(user);
    if (role === 'SUPER_ADMIN' || user?.isOrgAdmin) return;
    const k = String(key).trim();
    if (role === 'CREATOR') {
      throw new ForbiddenException('You do not have access to this institution setting.');
    }
    if (role === 'STUDENT' || role === 'PARENT') {
      throw new ForbiddenException('You do not have access to this institution setting.');
    }
    const perms = settingKeyPermissions(k);
    if (perms && (await this.access.hasAnyPermission(tenantId, user?.userId || user?.id, perms))) return;
    throw new ForbiddenException(
      perms
        ? 'You do not have the permission needed to change this setting. Ask your administrator.'
        : 'Only institution administrators can change this setting.',
    );
  }

  @Public()
  @Get('resolve')
  @ApiOperation({ summary: 'Resolve Tenant by Subdomain / Custom Domain' })
  async resolve(@Query('domain') domain: string) {
    return this.tenantsService.resolveByDomain(domain);
  }

  @Public()
  @Get('lookup')
  @ApiOperation({ summary: 'Search institutions by name or code (Mobile onboarding & Web Gateway)' })
  async lookup(@Query('q') query?: string) {
    return this.tenantsService.searchTenants(query);
  }

  @Public()
  @Get('branding')
  @ApiOperation({ summary: 'Get dynamic white-label branding (colors, logo) for active tenant' })
  async branding(
    @Headers('x-tenant-code') headerCode?: string,
    @Headers('x-tenant-id') headerId?: string,
  ) {
    const identifier = headerCode || headerId;
    if (!identifier) {
      throw new BadRequestException('Tenant identifier (X-Tenant-Code or X-Tenant-Id) is required.');
    }
    return this.tenantsService.getBranding(identifier);
  }

  @Patch('settings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  @ApiOperation({ summary: 'Update tenant organization details and settings' })
  async updateSettings(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const target = tenant?.id || user?.tenantId;
    if (!target) throw new UnauthorizedException('Tenant binding required');
    if (
      normRole(user) !== 'SUPER_ADMIN' &&
      !user?.isOrgAdmin &&
      !(await this.access.hasAnyPermission(target, user?.userId || user?.id, ['sys_college_details']))
    ) {
      throw new ForbiddenException('Updating the college profile needs the "Update the college profile" permission.');
    }
    return this.tenantsService.updateTenant(target, dto, { isSuperAdmin: normRole(user) === 'SUPER_ADMIN' });
  }

  @Get('subscription')
  @ApiOperation({ summary: 'Current institution subscription status (plan, end date, grace period) for in-app banners' })
  async getSubscription(@Req() req: any) {
    const access = req.tenantAccess;
    if (!access?.tenant) throw new UnauthorizedException('Tenant binding required');
    return this.tenantsService.getSubscriptionSummary(access.tenant.id, access);
  }

  @Get('master-data/:key')
  @ApiOperation({ summary: 'Read platform-wide master data published by the Super Admin (e.g. degree_streams)' })
  async getMasterData(@Param('key') key: string, @CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = tenant?.id || user?.tenantId;
    return this.tenantsService.getPlatformMasterData(key, tenantId);
  }

  @Get('settings/:key')
  @ApiOperation({ summary: 'Get institutional configuration or settings by key' })
  async getSetting(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('key') key: string,
  ) {
    const tenantId = tenant?.id || user?.tenantId;
    if (!tenantId) throw new UnauthorizedException('Tenant binding required');
    assertSettingReadable(user, key);
    return this.tenantsService.getTenantSetting(tenantId, key);
  }

  @Post('settings/:key')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Save or update institutional configuration by key' })
  async saveSetting(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('key') key: string,
    @Body() body: any,
  ) {
    const tenantId = tenant?.id || user?.tenantId;
    if (!tenantId) throw new UnauthorizedException('Tenant binding required');
    await this.assertSettingWritable(user, tenantId, key);
    return this.tenantsService.saveTenantSetting(tenantId, key, body);
  }
}
