import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { AuditService } from '../../common/audit/audit.service';

@Injectable()
export class TenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  async resolveByDomain(domain: string) {
    if (!domain) {
      throw new NotFoundException('Domain parameter is required');
    }

    const cacheKey = `tenant:domain:${domain.toLowerCase()}`;
    const cached = await this.redis.get<any>(cacheKey);
    if (cached) {
      return cached;
    }

    // Direct match
    let tenant = await this.prisma.tenant.findFirst({
      where: { domain: domain.toLowerCase(), deletedAt: null },
      include: { plan: true },
    });

    // Subdomain extraction fallback (e.g. ait.unilms.in -> code AIT)
    if (!tenant && domain.includes('.')) {
      const sub = domain.split('.')[0].toUpperCase();
      tenant = await this.prisma.tenant.findFirst({
        where: { code: sub, deletedAt: null },
        include: { plan: true },
      });
    }

    if (!tenant) {
      throw new NotFoundException(`No tenant found matching domain "${domain}"`);
    }

    await this.redis.set(cacheKey, tenant, 1800); // 30 min cache
    return tenant;
  }

  async searchTenants(query?: string) {
    // Public endpoint: never list every college. A search needs at least 2 characters.
    const q = String(query || '').trim();
    if (q.length < 2) return [];

    return this.prisma.tenant.findMany({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { code: { contains: q, mode: 'insensitive' } },
          { domain: { contains: q, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        code: true,
        name: true,
        domain: true,
        primaryColor: true,
        logoUrl: true,
        lmsEnabled: true,
        cmsEnabled: true,
        obeEnabled: true,
      },
      take: 20,
    });
  }

  async getBranding(tenantCodeOrId: string) {
    const cacheKey = `tenant:branding:${tenantCodeOrId.toLowerCase()}`;
    const cached = await this.redis.get<any>(cacheKey);
    if (cached) {
      return cached;
    }

    const tenant = await this.prisma.tenant.findFirst({
      where: {
        deletedAt: null,
        // Explicit conditions only (no `undefined` inside OR, which could match any tenant)
        OR: /^[0-9a-f-]{36}$/i.test(tenantCodeOrId)
          ? [{ code: tenantCodeOrId.toUpperCase() }, { id: tenantCodeOrId }]
          : [{ code: tenantCodeOrId.toUpperCase() }],
      },
      select: {
        id: true,
        code: true,
        name: true,
        domain: true,
        primaryColor: true,
        primaryHover: true,
        primaryLight: true,
        accentColor: true,
        logoUrl: true,
        faviconUrl: true,
        cmsEnabled: true,
        lmsEnabled: true,
        obeEnabled: true,
        adminEmail: true,
      },
    });

    if (!tenant) {
      throw new NotFoundException(`Branding not found for tenant "${tenantCodeOrId}"`);
    }

    const collegeDetails: any = await this.getTenantSetting(tenant.id, 'org_college_details');

    const result = {
      ...tenant,
      affiliation: collegeDetails?.affiliation || '',
      naacGrade: collegeDetails?.naac_grade || collegeDetails?.naacGrade || '',
      contactEmail: collegeDetails?.contact_email || tenant.adminEmail || '',
      contactPhone: collegeDetails?.contact_phone || '',
      address: collegeDetails?.address || '',
      logoUrl: tenant.logoUrl || collegeDetails?.logo_url || null,
    };

    await this.redis.set(cacheKey, result, 1800); // 30 min cache
    return result;
  }

  async invalidateTenantCache(tenantCodeOrId: string, domain?: string) {
    await this.redis.del(`tenant:branding:${tenantCodeOrId.toLowerCase()}`);
    if (domain) {
      await this.redis.del(`tenant:domain:${domain.toLowerCase()}`);
    }
  }

  async updateTenant(tenantId: string, dto: any) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException(`Tenant "${tenantId}" not found.`);

    const updateData: any = {};
    if (dto.name) updateData.name = dto.name;
    // Institution code and domain identify the tenant for logins and routing; only the
    // platform Super Admin may change them (Super Admin → Organizations → Edit).
    if (dto.logo_url || dto.logoUrl) updateData.logoUrl = dto.logo_url || dto.logoUrl;
    if (dto.contact_email || dto.contactEmail || dto.adminEmail) {
      updateData.adminEmail = dto.contact_email || dto.contactEmail || dto.adminEmail;
    }

    const updated = Object.keys(updateData).length > 0
      ? await this.prisma.tenant.update({
          where: { id: tenant.id },
          data: updateData,
        })
      : tenant;

    const collegeDetails = {
      name: dto.name || tenant.name,
      affiliation: dto.affiliation || '',
      naac_grade: dto.naac_grade || dto.naacGrade || '',
      contact_email: dto.contact_email || dto.contactEmail || dto.adminEmail || tenant.adminEmail || '',
      contact_phone: dto.contact_phone || dto.contactPhone || '',
      address: dto.address || '',
      logo_url: dto.logo_url || dto.logoUrl || tenant.logoUrl || '',
    };

    await this.saveTenantSetting(tenant.id, 'org_college_details', collegeDetails);
    // The Systems > Contact screen reads admin_email / org_phone / org_address, so keep those in step.
    await this.saveTenantSetting(tenant.id, 'org_contact_details', {
      ...collegeDetails,
      admin_email: collegeDetails.contact_email,
      org_phone: collegeDetails.contact_phone,
      org_address: collegeDetails.address,
    });

    await this.invalidateTenantCache(updated.code, updated.domain || undefined);
    await this.auditService?.log({
      tenantId: tenant.id,
      module: 'Administration & Settings',
      subModule: 'College Profile',
      action: 'UPDATE',
      recordId: tenant.id,
      recordLabel: `Organization Profile updated: ${updated.name}`,
    });
    return {
      ...updated,
      ...collegeDetails,
    };
  }

  /** Subscription summary for the logged-in institution (used for renewal banners). */
  async getSubscriptionSummary(tenantId: string, access: any) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        name: true,
        code: true,
        status: true,
        subscriptionEndDate: true,
        lmsEnabled: true,
        cmsEnabled: true,
        obeEnabled: true,
        plan: { select: { name: true, maxStudents: true, durationMonths: true } },
        _count: { select: { studentProfiles: true } },
      },
    });
    if (!tenant) throw new NotFoundException('Institution not found.');
    return {
      name: tenant.name,
      code: tenant.code,
      status: tenant.status,
      planName: tenant.plan?.name || null,
      maxStudents: tenant.plan?.maxStudents ?? null,
      studentCount: tenant._count?.studentProfiles ?? 0,
      subscriptionEndDate: tenant.subscriptionEndDate,
      daysRemaining: access?.daysRemaining ?? null,
      inGracePeriod: Boolean(access?.inGracePeriod),
      graceEndsAt: access?.graceEndsAt ?? null,
      modules: { lms: tenant.lmsEnabled, cms: tenant.cmsEnabled, obe: tenant.obeEnabled },
    };
  }

  /** Platform-wide master data (Super Admin → Settings → Master Data). Read-only for institutions. */
  async getPlatformMasterData(key: string) {
    const allowed = ['degree_streams'];
    if (!allowed.includes(key)) {
      throw new NotFoundException(`Master data "${key}" is not available.`);
    }
    const record = await this.prisma.platformSetting.findUnique({ where: { key } });
    return record?.value ?? [];
  }

  async getTenantSetting(tenantId: string, key: string) {
    const tenantKey = `${tenantId}:${key}`;
    const record = await this.prisma.platformSetting.findUnique({ where: { key: tenantKey } });
    return record?.value ?? null;
  }

  async saveTenantSetting(tenantId: string, key: string, value: any) {
    const tenantKey = `${tenantId}:${key}`;
    const upserted = await this.prisma.platformSetting.upsert({
      where: { key: tenantKey },
      create: { key: tenantKey, value },
      update: { value },
    });
    if (!key.startsWith('user_access_group:')) {
      await this.auditService?.log({
        tenantId,
        module: 'Administration & Settings',
        subModule: key,
        action: 'UPDATE',
        recordId: key,
        recordLabel: `Institution setting updated: ${key}`,
      });
    }
    return upserted.value;
  }
}

