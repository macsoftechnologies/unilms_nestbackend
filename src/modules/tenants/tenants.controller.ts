import { Controller, Get, Post, Patch, Body, Query, Headers, Param, Req, UnauthorizedException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { TenantsService } from './tenants.service';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Tenant } from '@prisma/client';

/**
 * Institution key/value settings are shared by many screens, so access is limited by role:
 *  - "user_access_group:*" keys (who is an admin) can NEVER be read or written here;
 *    they are managed only through /auth/users with its own permission checks.
 *  - Students & parents may read only a few public institution keys.
 *  - Content creators may read/write only their course catalogue.
 *  - Faculty may not change institution-wide administrative settings.
 */
const PROTECTED_KEY_PREFIXES = ['user_access_group:', 'user_class_teacher:'];
const STUDENT_PARENT_READABLE_KEYS = ['org_holidays', 'org_college_details', 'org_contact_details'];
const CREATOR_KEYS = ['creator_courses', 'org_holidays'];
const FACULTY_BLOCKED_WRITE_KEYS = [
  'org_contact_details',
  'org_college_details',
  'org_holidays',
  'org_hr_settings',
  'org_hr_appraisals',
  'exam_finance',
  'org_lms_courses',
];

function normRole(user: any): string {
  return String(user?.role || '').toUpperCase().replace(/-/g, '_');
}

function assertSettingAccess(user: any, key: string, mode: 'read' | 'write') {
  const k = String(key || '').trim();
  if (!k || k.length > 120) {
    throw new BadRequestException('Invalid setting key.');
  }
  const role = normRole(user);
  if (role === 'SUPER_ADMIN') return;
  if (PROTECTED_KEY_PREFIXES.some((p) => k.startsWith(p))) {
    throw new ForbiddenException('Access groups are managed from Users & Access only.');
  }
  if (role === 'STUDENT' || role === 'PARENT') {
    if (mode === 'read' && STUDENT_PARENT_READABLE_KEYS.includes(k)) return;
    throw new ForbiddenException('You do not have access to this institution setting.');
  }
  if (role === 'CREATOR') {
    if (CREATOR_KEYS.includes(k) && (mode === 'read' || k === 'creator_courses')) return;
    throw new ForbiddenException('You do not have access to this institution setting.');
  }
  if (role === 'FACULTY' && mode === 'write' && FACULTY_BLOCKED_WRITE_KEYS.includes(k) && !user?.isOrgAdmin) {
    throw new ForbiddenException('Only institution administrators can change this setting.');
  }
}

@ApiTags('Tenants')
@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenantsService: TenantsService) {}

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
    if (normRole(user) !== 'SUPER_ADMIN' && !user?.isOrgAdmin) {
      throw new ForbiddenException('Only institution administrators can update the college profile.');
    }
    return this.tenantsService.updateTenant(target, dto);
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
  async getMasterData(@Param('key') key: string) {
    return this.tenantsService.getPlatformMasterData(key);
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
    assertSettingAccess(user, key, 'read');
    return this.tenantsService.getTenantSetting(tenantId, key);
  }

  @Post('settings/:key')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'FACULTY', 'CREATOR')
  @ApiOperation({ summary: 'Save or update institutional configuration by key' })
  async saveSetting(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('key') key: string,
    @Body() body: any,
  ) {
    const tenantId = tenant?.id || user?.tenantId;
    if (!tenantId) throw new UnauthorizedException('Tenant binding required');
    assertSettingAccess(user, key, 'write');
    return this.tenantsService.saveTenantSetting(tenantId, key, body);
  }
}
