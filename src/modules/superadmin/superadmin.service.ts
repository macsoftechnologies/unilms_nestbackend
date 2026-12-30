import { seedTeachingMethodsForTenant } from '../teaching-methods/teaching-methods.constants';
import { Injectable, ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Role, TenantStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { assertPasswordStrength } from '../auth/auth.service';
import {
  ACCREDITATION_TYPES,
  BUILT_IN_OUTCOME_TEMPLATES,
  OUTCOME_TEMPLATES_SETTING_KEY,
  getSavedOutcomeTemplates,
  normaliseAccreditationType,
  guessAccreditationType,
} from '../obe/obe.service';
import { DEFAULT_DEGREE_CATALOG, DEGREE_CATALOG_SETTING_KEY, getDegreeCatalog, validateDegreeCatalog, getTenantDegreeOffer, normaliseDegreeOffer, offeredDegreesKey } from '../../common/constants/degree-catalog';
import { seedStandardAccessGroups } from '../../common/constants/standard-access-groups';
import { LMS_FEATURES, cleanLmsFeatures } from '../../common/constants/lms-features';
import {
  DAY_MS,
  evaluateTenantAccess,
  getGraceDays,
  invalidateGraceDaysCache,
  invalidateTenantAccessCache,
} from '../../common/subscription/subscription.policy';

@Injectable()
export class SuperAdminService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // DASHBOARD TELEMETRY & STATS
  // ==========================================
  async getDashboardStats() {
    const notDeleted = { deletedAt: null };
    const now = new Date();
    const in30Days = new Date(now.getTime() + 30 * DAY_MS);
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfYear = new Date(now.getFullYear(), 0, 1);

    const totalTenants = await this.prisma.tenant.count({ where: notDeleted });
    const activeTenants = await this.prisma.tenant.count({
      where: { ...notDeleted, status: TenantStatus.ACTIVE },
    });
    const suspendedTenants = await this.prisma.tenant.count({
      where: { ...notDeleted, status: TenantStatus.SUSPENDED },
    });
    const expiredTenants = await this.prisma.tenant.count({
      where: { ...notDeleted, status: TenantStatus.EXPIRED },
    });
    const expiringSoon = await this.prisma.tenant.count({
      where: { ...notDeleted, status: TenantStatus.ACTIVE, subscriptionEndDate: { gte: now, lte: in30Days } },
    });
    const inGracePeriod = await this.prisma.tenant.count({
      where: { ...notDeleted, status: TenantStatus.ACTIVE, subscriptionEndDate: { lt: now } },
    });
    const deletedTenants = await this.prisma.tenant.count({ where: { deletedAt: { not: null } } });
    const totalUsers = await this.prisma.user.count({ where: { tenant: notDeleted } });

    const [revenueThisMonth, revenueThisYear] = await Promise.all([
      this.prisma.payment.aggregate({
        _sum: { amount: true },
        where: { status: 'completed', createdAt: { gte: startOfMonth } },
      }),
      this.prisma.payment.aggregate({
        _sum: { amount: true },
        where: { status: 'completed', createdAt: { gte: startOfYear } },
      }),
    ]);

    const paymentsAggregate = await this.prisma.payment.aggregate({
      _sum: { amount: true },
      where: { status: 'completed' },
    });
    const totalRevenue = paymentsAggregate._sum.amount
      ? Number(paymentsAggregate._sum.amount)
      : 0;

    const recentTenants = await this.prisma.tenant.findMany({
      where: notDeleted,
      take: 5,
      orderBy: { createdAt: 'desc' },
      include: {
        plan: true,
        _count: { select: { users: true } },
      },
    });

    // F01-01: plan and payment counts for the dashboard cards.
    const [totalPlans, totalPayments, paymentsThisMonth] = await Promise.all([
      this.prisma.subscriptionPlan.count(),
      this.prisma.payment.count({ where: { status: 'completed' } }),
      this.prisma.payment.count({ where: { status: 'completed', createdAt: { gte: startOfMonth } } }),
    ]);

    return {
      totalPlans,
      totalPayments,
      paymentsThisMonth,
      totalTenants,
      activeTenants,
      suspendedTenants,
      expiredTenants,
      expiringSoon,
      inGracePeriod,
      deletedTenants,
      totalUsers,
      totalRevenue,
      revenueThisMonth: Number(revenueThisMonth._sum.amount || 0),
      revenueThisYear: Number(revenueThisYear._sum.amount || 0),
      recentTenants,
    };
  }

  // ==========================================
  // TENANTS MANAGEMENT (CRUD & STATUS & RENEW)
  // ==========================================
  async getTenants(opts: { deleted?: boolean } = {}) {
    const tenants = await this.prisma.tenant.findMany({
      where: opts.deleted ? { deletedAt: { not: null } } : { deletedAt: null },
      include: {
        plan: true,
        _count: {
          select: { users: true, studentProfiles: true },
        },
      },
      orderBy: opts.deleted ? { deletedAt: 'desc' } : { createdAt: 'desc' },
    });

    // Attach computed lifecycle info (grace period / days remaining) for the UI
    const graceDays = await getGraceDays(this.prisma);
    return tenants.map((t) => {
      const access = evaluateTenantAccess(t, graceDays);
      return {
        ...t,
        lifecycle: {
          allowed: access.allowed,
          code: access.code || null,
          inGracePeriod: access.inGracePeriod,
          daysRemaining: access.daysRemaining,
          graceEndsAt: access.graceEndsAt,
          graceDays,
        },
      };
    });
  }

  async getTenantById(id: string) {
    const tenant = await this.prisma.tenant.findFirst({
      where: {
        OR: [{ id }, { code: id.toUpperCase() }],
      },
      include: {
        plan: true,
        users: {
          take: 20,
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'desc' },
        },
        _count: {
          select: {
            users: true,
            departments: true,
            programs: true,
            studentProfiles: true,
            staffProfiles: true,
          },
        },
      },
    });

    if (!tenant) {
      throw new NotFoundException(`Tenant "${id}" not found.`);
    }

    return tenant;
  }

  async provisionTenant(dto: any) {
    const code = (dto.code || `ORG${Date.now()}`).toUpperCase().trim();
    if (dto.adminPassword) assertPasswordStrength(String(dto.adminPassword).trim());

    // Check code collision
    const existing = await this.prisma.tenant.findUnique({
      where: { code },
    });

    if (existing) {
      throw new ConflictException(
        existing.deletedAt
          ? `Code "${code}" belongs to a deleted institution in Trash. Restore it, or permanently delete it first.`
          : `Tenant with code "${code}" already exists.`,
      );
    }

    const domain = dto.domain || `${code.toLowerCase()}.unilms.in`;
    const planId = Number(dto.planId) || 2;

    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id: planId },
    });

    if (!plan) {
      throw new NotFoundException(`Subscription plan ${planId} not found.`);
    }

    // F01-07 / F01-10: the Super Admin may set the start and end dates; otherwise start today
    // and end after the plan's duration.
    const durationMonths = plan.durationMonths || 1;
    const parseDay = (v: any) => {
      if (!v) return null;
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const subscriptionStartDate = parseDay(dto.subscriptionStartDate) || new Date();
    let subscriptionEndDate = parseDay(dto.subscriptionEndDate);
    if (!subscriptionEndDate) {
      subscriptionEndDate = new Date(subscriptionStartDate);
      subscriptionEndDate.setMonth(subscriptionEndDate.getMonth() + durationMonths);
    }
    if (subscriptionEndDate <= subscriptionStartDate) {
      throw new BadRequestException('Subscription end date must be after the start date.');
    }

    const tenant = await this.prisma.tenant.create({
      data: {
        name: dto.name,
        code,
        domain,
        planId,
        cmsEnabled: dto.cmsEnabled ?? dto.cms_enabled ?? true,
        lmsEnabled: dto.lmsEnabled ?? dto.lms_enabled ?? true,
        obeEnabled: dto.obeEnabled ?? dto.obe_enabled ?? false,
        lmsFeatures: cleanLmsFeatures(dto.lmsFeatures ?? dto.lms_features),
        adminEmail: dto.adminEmail,
        adminName: dto.adminName ? String(dto.adminName).trim().slice(0, 255) : null,
        address: dto.address ? String(dto.address).trim() : null,
        subscriptionStartDate,
        primaryColor: dto.primaryColor || '#7C3AED',
        logoUrl: dto.logoUrl || null,
        status: TenantStatus.ACTIVE,
        subscriptionEndDate,
      },
      include: { plan: true },
    });

    // Auto-seed standard institutional access groups (Non-teaching & operational roles)
    await seedStandardAccessGroups(this.prisma, tenant.id);
    // Default teaching methods (Lecture, Group learning, Peer teaching ...) for the new college.
    await seedTeachingMethodsForTenant(this.prisma, tenant.id).catch(() => null);

    // Create Tenant Admin User if admin email & password provided
    if (dto.adminEmail && dto.adminPassword) {
      const passwordHash = await bcrypt.hash(String(dto.adminPassword).trim(), 10);
      await this.prisma.user.create({
        data: {
          tenantId: tenant.id,
          name: dto.adminName ? String(dto.adminName).trim() : `${dto.name} Registrar`,
          email: dto.adminEmail.toLowerCase().trim(),
          employeeCode: `ADM-${code}`,
          passwordHash,
          role: Role.CAMPUS_ADMIN,
          mustChangePassword: true,
        },
      });
    }

    // Record Payment if confirmPayment is true
    if (dto.confirmPayment) {
      await this.prisma.payment.create({
        data: {
          tenantId: tenant.id,
          invoiceId: `INV-${Date.now().toString().slice(-6)}-${code}`,
          amount: plan.price,
          paymentMethod: dto.paymentMethod || 'Manual / Offline',
          status: 'completed',
        },
      });
    }

    // Log Global Activity
    await this.prisma.activityLog.create({
      data: {
        tenantId: tenant.id,
        user: 'Super Admin',
        action: 'Tenant Provisioned',
        details: `College "${tenant.name}" (${tenant.code}) was created under ${tenant.plan.name} plan.`,
        type: 'success',
      },
    });

    return tenant;
  }

  async updateTenant(id: string, dto: any) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${id} not found.`);
    }

    // Optional: reset the college admin's password from Edit Organization.
    if (dto.adminPassword && String(dto.adminPassword).trim()) {
      const nextPwd = String(dto.adminPassword).trim();
      assertPasswordStrength(nextPwd);
      const adminUser = await this.prisma.user.findFirst({
        where: {
          tenantId: id,
          role: Role.CAMPUS_ADMIN,
          OR: [
            ...(tenant.adminEmail ? [{ email: tenant.adminEmail.toLowerCase().trim() }] : []),
            { employeeCode: `ADM-${tenant.code}` },
          ],
        },
        orderBy: { createdAt: 'asc' },
      });
      if (!adminUser) throw new BadRequestException('The college admin login was not found, so the password was not changed.');
      await this.prisma.user.update({
        where: { id: adminUser.id },
        data: { passwordHash: await bcrypt.hash(nextPwd, 10), mustChangePassword: true },
      });
    }

    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.domain !== undefined) data.domain = dto.domain;
    if (dto.adminEmail !== undefined) data.adminEmail = dto.adminEmail;
    if (dto.primaryColor !== undefined) data.primaryColor = dto.primaryColor;
    if (dto.logoUrl !== undefined) data.logoUrl = dto.logoUrl;
    if (dto.planId !== undefined) data.planId = Number(dto.planId);
    // The edit form sends snake_case; accept both so module switches are saved.
    const cms = dto.cmsEnabled ?? dto.cms_enabled;
    const lms = dto.lmsEnabled ?? dto.lms_enabled;
    const obe = dto.obeEnabled ?? dto.obe_enabled;
    if (cms !== undefined) data.cmsEnabled = Boolean(cms);
    if (lms !== undefined) data.lmsEnabled = Boolean(lms);
    if (obe !== undefined) data.obeEnabled = Boolean(obe);
    if (dto.address !== undefined) data.address = dto.address ? String(dto.address).trim() : null;
    if (dto.adminName !== undefined) data.adminName = dto.adminName ? String(dto.adminName).trim().slice(0, 255) : null;
    const toDay = (v: any) => {
      if (v === null || v === '') return null;
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) throw new BadRequestException('Enter a valid subscription date.');
      return d;
    };
    if (dto.subscriptionStartDate !== undefined) data.subscriptionStartDate = toDay(dto.subscriptionStartDate);
    if (dto.subscriptionEndDate !== undefined && dto.subscriptionEndDate) data.subscriptionEndDate = toDay(dto.subscriptionEndDate);
    const nextStart = data.subscriptionStartDate !== undefined ? data.subscriptionStartDate : (tenant as any).subscriptionStartDate;
    const nextEnd = data.subscriptionEndDate !== undefined ? data.subscriptionEndDate : tenant.subscriptionEndDate;
    if (nextStart && nextEnd && nextEnd <= nextStart) {
      throw new BadRequestException('Subscription end date must be after the start date.');
    }
    const rawFeatures = dto.lmsFeatures ?? dto.lms_features;
    if (rawFeatures !== undefined) data.lmsFeatures = cleanLmsFeatures(rawFeatures);
    if (dto.status !== undefined) {
      data.status =
        String(dto.status).toUpperCase() === 'ACTIVE'
          ? TenantStatus.ACTIVE
          : TenantStatus.SUSPENDED;
    }

    const updated = await this.prisma.tenant.update({
      where: { id },
      data,
      include: { plan: true },
    });
    invalidateTenantAccessCache(id);

    if (rawFeatures !== undefined) {
      const cleaned = (updated as any).lmsFeatures || {};
      const summary = LMS_FEATURES.map((f) => `${f.label} ${cleaned[f.key] === false ? 'off' : 'on'}`).join(', ');
      await this.prisma.activityLog.create({
        data: {
          tenantId: updated.id,
          user: 'Super Admin',
          action: 'LMS Features Updated',
          details: `LMS features updated for ${updated.name}: ${summary}`,
          type: 'info',
        },
      });
    }

    await this.prisma.activityLog.create({
      data: {
        tenantId: updated.id,
        user: 'Super Admin',
        action: 'Tenant Updated',
        details: `Tenant "${updated.name}" (${updated.code}) profile was updated.`,
        type: 'info',
      },
    });

    return updated;
  }

  /**
   * Soft delete: moves the institution to Trash. Users are blocked immediately,
   * but ALL data is kept and the institution can be restored.
   * Requires the Super Admin to type the institution code to confirm.
   */
  async deleteTenant(id: string, confirmCode?: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id },
      include: { _count: { select: { users: true, studentProfiles: true } } },
    });

    if (!tenant) {
      throw new NotFoundException(`Tenant ${id} not found.`);
    }
    if (tenant.deletedAt) {
      throw new ConflictException(`"${tenant.name}" is already in Trash.`);
    }
    if (!confirmCode || confirmCode.trim().toUpperCase() !== tenant.code.toUpperCase()) {
      throw new BadRequestException(`To confirm, type the institution code "${tenant.code}" exactly.`);
    }

    await this.prisma.tenant.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    invalidateTenantAccessCache(id);

    await this.prisma.activityLog.create({
      data: {
        tenantId: tenant.id,
        user: 'Super Admin',
        action: 'Tenant Moved to Trash',
        details: `Tenant "${tenant.name}" (${tenant.code}) was moved to Trash (${tenant._count.users} users, ${tenant._count.studentProfiles} students). Access blocked; data retained and restorable.`,
        type: 'warning',
      },
    });

    return {
      success: true,
      message: `"${tenant.name}" moved to Trash. Access is blocked; all data is kept and can be restored.`,
    };
  }

  /** Restores an institution from Trash (previous status and subscription are kept). */
  async restoreTenant(id: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException(`Tenant ${id} not found.`);
    if (!tenant.deletedAt) throw new ConflictException(`"${tenant.name}" is not in Trash.`);

    const restored = await this.prisma.tenant.update({
      where: { id },
      data: { deletedAt: null },
      include: { plan: true },
    });
    invalidateTenantAccessCache(id);

    await this.prisma.activityLog.create({
      data: {
        tenantId: tenant.id,
        user: 'Super Admin',
        action: 'Tenant Restored',
        details: `Tenant "${tenant.name}" (${tenant.code}) was restored from Trash.`,
        type: 'success',
      },
    });
    return restored;
  }

  /**
   * PERMANENT delete. Only allowed for institutions already in Trash, and only
   * with the typed institution code. Removes the institution and all its data.
   */
  async purgeTenant(id: string, confirmCode?: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException(`Tenant ${id} not found.`);
    if (!tenant.deletedAt) {
      throw new ConflictException('Move the institution to Trash first. Permanent deletion is only allowed from Trash.');
    }
    if (!confirmCode || confirmCode.trim().toUpperCase() !== tenant.code.toUpperCase()) {
      throw new BadRequestException(`To permanently delete, type the institution code "${tenant.code}" exactly.`);
    }

    await this.prisma.tenant.delete({ where: { id } });
    invalidateTenantAccessCache(id);

    await this.prisma.activityLog.create({
      data: {
        user: 'Super Admin',
        action: 'Tenant Permanently Deleted',
        details: `Tenant "${tenant.name}" (${tenant.code}) and all of its data were permanently deleted from Trash.`,
        type: 'danger',
      },
    });

    return { success: true, message: `"${tenant.name}" and all its data were permanently deleted.` };
  }

  async toggleTenantStatus(id: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      throw new NotFoundException(`Tenant ${id} not found.`);
    }
    if (tenant.deletedAt) {
      throw new ConflictException(`"${tenant.name}" is in Trash. Restore it first.`);
    }
    if (tenant.status === TenantStatus.EXPIRED) {
      throw new ConflictException(`"${tenant.name}" subscription has expired. Use Renew to re-activate it.`);
    }
    if (tenant.status === TenantStatus.SUSPENDED) {
      const access = evaluateTenantAccess({ ...tenant, status: 'ACTIVE' }, await getGraceDays(this.prisma));
      if (!access.allowed && access.code === 'SUBSCRIPTION_EXPIRED') {
        throw new ConflictException(`"${tenant.name}" subscription has expired. Use Renew instead of Activate.`);
      }
    }

    const newStatus =
      tenant.status === TenantStatus.ACTIVE
        ? TenantStatus.SUSPENDED
        : TenantStatus.ACTIVE;

    const updated = await this.prisma.tenant.update({
      where: { id },
      data: { status: newStatus },
      include: { plan: true },
    });
    invalidateTenantAccessCache(id);

    await this.prisma.activityLog.create({
      data: {
        tenantId: tenant.id,
        user: 'Super Admin',
        action: 'Tenant Status Toggled',
        details: `Tenant "${tenant.code}" status changed to ${newStatus}.`,
        type: newStatus === TenantStatus.ACTIVE ? 'info' : 'warning',
      },
    });

    return updated;
  }

  async renewTenant(id: string, dto: any) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id },
      include: { plan: true },
    });

    if (!tenant) {
      throw new NotFoundException(`Tenant ${id} not found.`);
    }
    if (tenant.deletedAt) {
      throw new ConflictException(`"${tenant.name}" is in Trash. Restore it before renewing.`);
    }

    const planId = dto.planId ? Number(dto.planId) : tenant.planId;
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id: planId },
    });

    if (!plan) {
      throw new NotFoundException(`Plan ${planId} not found.`);
    }

    const durationMonths = plan.durationMonths || 1;
    const baseDate =
      tenant.subscriptionEndDate && tenant.subscriptionEndDate > new Date()
        ? new Date(tenant.subscriptionEndDate)
        : new Date();

    baseDate.setMonth(baseDate.getMonth() + durationMonths);

    const updatedTenant = await this.prisma.tenant.update({
      where: { id },
      data: {
        planId,
        subscriptionEndDate: baseDate,
        status: TenantStatus.ACTIVE,
      },
      include: { plan: true },
    });
    invalidateTenantAccessCache(id);

    const paymentAmount = dto.amount ? Number(dto.amount) : Number(plan.price);
    const invoiceId = `INV-${Date.now().toString().slice(-6)}-${tenant.code}`;

    await this.prisma.payment.create({
      data: {
        tenantId: tenant.id,
        invoiceId,
        amount: paymentAmount,
        paymentMethod: dto.paymentMethod || 'Renewal / Offline',
        status: 'completed',
      },
    });

    await this.prisma.activityLog.create({
      data: {
        tenantId: tenant.id,
        user: 'Super Admin',
        action: 'Tenant Subscription Renewed',
        details: `Tenant "${tenant.name}" (${tenant.code}) renewed under ${plan.name} plan until ${new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).format(baseDate)}. Payment receipt: ${invoiceId}.`,
        type: 'success',
      },
    });

    return updatedTenant;
  }

  // ==========================================
  // SUBSCRIPTION PLANS (CRUD)
  // ==========================================
  async getPlans() {
    return this.prisma.subscriptionPlan.findMany({
      include: {
        _count: {
          select: { tenants: true },
        },
      },
      orderBy: { price: 'asc' },
    });
  }

  async createPlan(dto: any) {
    if (!dto.name || !dto.name.trim()) {
      throw new BadRequestException('Plan name is required.');
    }

    const name = dto.name.trim();
    const existing = await this.prisma.subscriptionPlan.findUnique({
      where: { name },
    });

    if (existing) {
      throw new ConflictException(`Plan "${name}" already exists.`);
    }

    const plan = await this.prisma.subscriptionPlan.create({
      data: {
        name,
        price: Number(dto.price) || 0,
        durationMonths: Number(dto.durationMonths || dto.duration_months) || 1,
        maxStudents: Number(dto.maxStudents) || 1000,
        features: dto.features || 'Standard Module Package',
        cmsEnabled: dto.cmsEnabled ?? true,
        lmsEnabled: dto.lmsEnabled ?? true,
        obeEnabled: dto.obeEnabled ?? false,
      },
    });

    await this.prisma.activityLog.create({
      data: {
        user: 'Super Admin',
        action: 'Subscription Plan Created',
        details: `New plan "${plan.name}" (₹${Number(plan.price || 0).toLocaleString('en-IN')}) created.`,
        type: 'success',
      },
    });

    return plan;
  }

  async updatePlan(id: number, dto: any) {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
    });

    if (!plan) {
      throw new NotFoundException(`Plan ${id} not found.`);
    }

    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.price !== undefined) data.price = Number(dto.price);
    if (dto.durationMonths !== undefined || dto.duration_months !== undefined) {
      data.durationMonths = Number(dto.durationMonths || dto.duration_months);
    }
    if (dto.maxStudents !== undefined) data.maxStudents = Number(dto.maxStudents);
    if (dto.features !== undefined) data.features = dto.features.trim();
    if (dto.cmsEnabled !== undefined) data.cmsEnabled = Boolean(dto.cmsEnabled);
    if (dto.lmsEnabled !== undefined) data.lmsEnabled = Boolean(dto.lmsEnabled);
    if (dto.obeEnabled !== undefined) data.obeEnabled = Boolean(dto.obeEnabled);

    const updated = await this.prisma.subscriptionPlan.update({
      where: { id },
      data,
    });

    await this.prisma.activityLog.create({
      data: {
        user: 'Super Admin',
        action: 'Subscription Plan Updated',
        details: `Plan "${updated.name}" details updated.`,
        type: 'info',
      },
    });

    return updated;
  }

  async deletePlan(id: number) {
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
      include: { _count: { select: { tenants: true } } },
    });

    if (!plan) {
      throw new NotFoundException(`Plan ${id} not found.`);
    }

    if (plan._count.tenants > 0) {
      throw new ConflictException(
        `Cannot delete plan "${plan.name}": ${plan._count.tenants} institutions are currently enrolled under this plan.`,
      );
    }

    await this.prisma.subscriptionPlan.delete({
      where: { id },
    });

    await this.prisma.activityLog.create({
      data: {
        user: 'Super Admin',
        action: 'Subscription Plan Deleted',
        details: `Plan "${plan.name}" was removed.`,
        type: 'warning',
      },
    });

    return { success: true, message: `Plan "${plan.name}" deleted successfully.` };
  }

  // ==========================================
  // PLATFORM ADMINISTRATORS (CRUD)
  // ==========================================
  async getAdmins() {
    return this.prisma.superAdmin.findMany({
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async createAdmin(dto: any) {
    if (!dto.email || !dto.password) {
      throw new BadRequestException('Email and password are required.');
    }

    const email = dto.email.toLowerCase().trim();
    const existing = await this.prisma.superAdmin.findUnique({
      where: { email },
    });

    if (existing) {
      throw new ConflictException(`Super admin with email "${email}" already exists.`);
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const admin = await this.prisma.superAdmin.create({
      data: {
        email,
        passwordHash,
        name: dto.name || 'Platform Admin',
        role: Role.SUPER_ADMIN,
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
      },
    });

    await this.prisma.activityLog.create({
      data: {
        user: 'Super Admin',
        action: 'Platform Admin Created',
        details: `New administrator "${admin.email}" added to Executive Suite.`,
        type: 'success',
      },
    });

    return admin;
  }

  async updateAdmin(id: string, dto: any, actorId?: string) {
    const admin = await this.prisma.superAdmin.findUnique({ where: { id } });
    if (!admin) {
      throw new NotFoundException(`Admin ${id} not found.`);
    }

    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.email !== undefined) data.email = dto.email.toLowerCase().trim();
    const isSelf = Boolean(actorId && actorId === id);
    const passwordChanged = Boolean(dto.password && String(dto.password).trim());
    // F01-11: changing your own password or sign-in email needs your current password.
    const emailChanged = data.email !== undefined && data.email !== String(admin.email || '').toLowerCase().trim();
    if (isSelf && (passwordChanged || emailChanged)) {
      if (!dto.currentPassword) {
        throw new BadRequestException('Enter your current password to change your email or password.');
      }
      const ok = await bcrypt.compare(String(dto.currentPassword), admin.passwordHash);
      if (!ok) {
        throw new BadRequestException('Current password is incorrect.');
      }
    }
    if (passwordChanged) {
      const nextPwd = String(dto.password).trim();
      assertPasswordStrength(nextPwd);
      data.passwordHash = await bcrypt.hash(nextPwd, 10);
    }

    const updated = await this.prisma.superAdmin.update({
      where: { id },
      data,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    await this.prisma.activityLog.create({
      data: {
        user: 'Super Admin',
        action: passwordChanged && !isSelf ? 'Platform Admin Password Reset' : 'Platform Admin Updated',
        details: passwordChanged && !isSelf
          ? `Administrator "${updated.email}" password changed by another Super Admin (${actorId || 'unknown'}).`
          : `Administrator "${updated.email}" credentials updated.`,
        type: 'info',
      },
    });

    return updated;
  }

  async deleteAdmin(id: string, currentUserId?: string) {
    const count = await this.prisma.superAdmin.count();
    if (count <= 1) {
      throw new ConflictException('Cannot delete the last remaining platform administrator.');
    }

    if (currentUserId && id === currentUserId) {
      throw new ConflictException('You cannot delete your own active administrator account.');
    }

    const admin = await this.prisma.superAdmin.findUnique({ where: { id } });
    if (!admin) {
      throw new NotFoundException(`Admin ${id} not found.`);
    }

    await this.prisma.superAdmin.delete({ where: { id } });

    await this.prisma.activityLog.create({
      data: {
        user: 'Super Admin',
        action: 'Platform Admin Removed',
        details: `Administrator "${admin.email}" was removed.`,
        type: 'warning',
      },
    });

    return { success: true, message: `Administrator "${admin.email}" deleted successfully.` };
  }

  // ==========================================
  // CONTENT CREATORS (COURSE AUTHORS) (CRUD)
  // ==========================================
  // Creators are platform accounts (content_creators). "Global" = no college; a college can be
  // assigned when a creator writes only for that college.
  private shapeCreator(c: any) {
    return {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      bio: c.bio,
      status: c.status,
      tenantId: c.tenantId,
      tenant: c.tenant || null,
      orgName: c.tenant ? c.tenant.name : 'Global',
      courseCount: c._count?.courses ?? 0,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  private async resolveCreatorTenant(dto: any): Promise<string | null | undefined> {
    if (dto.orgName === 'Global' || dto.tenantId === null || dto.tenantId === '') return null;
    if (dto.tenantId === undefined) return undefined;
    const t = await this.prisma.tenant.findFirst({ where: { id: dto.tenantId, deletedAt: null }, select: { id: true } });
    if (!t) throw new BadRequestException('Selected institution not found.');
    return t.id;
  }

  async getCreators() {
    const rows = await this.prisma.contentCreator.findMany({
      include: {
        tenant: { select: { id: true, name: true, code: true } },
        _count: { select: { courses: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((c) => this.shapeCreator(c));
  }

  async createCreator(dto: any) {
    const name = String(dto.name || '').trim();
    const email = String(dto.email || '').toLowerCase().trim();
    const password = String(dto.password || '');
    if (!name || !email || !password) {
      throw new BadRequestException('Name, email, and password are required.');
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');
    if (password.length < 8) throw new BadRequestException('Password must be at least 8 characters.');

    const existing = await this.prisma.contentCreator.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException(`A creator with email "${email}" already exists.`);
    }
    const tenantId = (await this.resolveCreatorTenant(dto)) ?? null;

    const creator = await this.prisma.contentCreator.create({
      data: {
        name,
        email,
        passwordHash: await bcrypt.hash(password, 10),
        phone: dto.phone ? String(dto.phone).trim() : null,
        bio: dto.bio ? String(dto.bio).trim() : null,
        status: dto.status === 'inactive' ? 'inactive' : 'active',
        tenantId,
      },
      include: { tenant: { select: { id: true, name: true, code: true } }, _count: { select: { courses: true } } },
    });

    await this.prisma.activityLog.create({
      data: {
        tenantId,
        user: 'Super Admin',
        action: 'Content Creator Onboarded',
        details: `Course Author "${creator.name}" (${creator.email}) provisioned.`,
        type: 'success',
      },
    });

    return this.shapeCreator(creator);
  }

  async updateCreator(id: string, dto: any) {
    const creator = await this.prisma.contentCreator.findUnique({ where: { id } });
    if (!creator) {
      throw new NotFoundException(`Creator ${id} not found.`);
    }

    const data: any = {};
    if (dto.name !== undefined) data.name = String(dto.name).trim();
    if (dto.email !== undefined) {
      const email = String(dto.email).toLowerCase().trim();
      if (email !== creator.email) {
        const clash = await this.prisma.contentCreator.findUnique({ where: { email } });
        if (clash) throw new ConflictException(`A creator with email "${email}" already exists.`);
      }
      data.email = email;
    }
    if (dto.status !== undefined) data.status = dto.status === 'inactive' ? 'inactive' : 'active';
    if (dto.phone !== undefined) data.phone = dto.phone ? String(dto.phone).trim() : null;
    if (dto.bio !== undefined) data.bio = dto.bio ? String(dto.bio).trim() : null;
    const tenantId = await this.resolveCreatorTenant(dto);
    if (tenantId !== undefined) data.tenantId = tenantId;
    if (dto.password && String(dto.password).trim()) {
      if (String(dto.password).trim().length < 8) throw new BadRequestException('Password must be at least 8 characters.');
      data.passwordHash = await bcrypt.hash(String(dto.password).trim(), 10);
    }

    const updated = await this.prisma.contentCreator.update({
      where: { id },
      data,
      include: { tenant: { select: { id: true, name: true, code: true } }, _count: { select: { courses: true } } },
    });

    await this.prisma.activityLog.create({
      data: {
        tenantId: updated.tenantId,
        user: 'Super Admin',
        action: 'Content Creator Updated',
        details: `Creator profile for "${updated.name}" was modified.`,
        type: 'info',
      },
    });

    return this.shapeCreator(updated);
  }

  async deleteCreator(id: string) {
    const creator = await this.prisma.contentCreator.findUnique({
      where: { id },
      include: { _count: { select: { courses: true } } },
    });
    if (!creator) {
      throw new NotFoundException(`Creator ${id} not found.`);
    }
    if (creator._count.courses > 0) {
      throw new BadRequestException(
        `"${creator.name}" has ${creator._count.courses} course(s). Set the account to inactive instead of deleting it.`,
      );
    }

    await this.prisma.contentCreator.delete({ where: { id } });

    await this.prisma.activityLog.create({
      data: {
        tenantId: creator.tenantId,
        user: 'Super Admin',
        action: 'Content Creator Removed',
        details: `Creator "${creator.name}" was removed.`,
        type: 'warning',
      },
    });

    return { success: true, message: `Creator "${creator.name}" removed successfully.` };
  }

  // ==========================================
  // PAYMENTS & RECEIPTS
  // ==========================================
  async getPayments() {
    return this.prisma.payment.findMany({
      include: { tenant: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ==========================================
  // ACTIVITY & AUDIT LOGS
  // ==========================================
  async getActivityLogs() {
    const logs = await this.prisma.activityLog.findMany({
      include: { tenant: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return logs.map((log) => ({
      ...log,
      id: log.id.toString(),
    }));
  }

  // ==========================================
  // PLATFORM SETTINGS (PAYMENT GATEWAYS, SMTP, SMS)
  // ==========================================
  async getSettings(key?: string) {
    if (key) {
      const setting = await this.prisma.platformSetting.findUnique({
        where: { key },
      });
      return setting ? setting.value : null;
    }
    const all = await this.prisma.platformSetting.findMany();
    const map: Record<string, any> = {};
    for (const s of all) {
      map[s.key] = s.value;
    }
    return map;
  }

  async updateSettings(key: string, value: any) {
    const upserted = await this.prisma.platformSetting.upsert({
      where: { key },
      create: { key, value },
      update: { value },
    });
    if (key === 'general') invalidateGraceDaysCache();
    return upserted.value;
  }

  // ==========================================
  // OUTCOME TEMPLATES (official PO wording per program type)
  // ==========================================
  async getOutcomeTemplates() {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: OUTCOME_TEMPLATES_SETTING_KEY } });
    return {
      types: ACCREDITATION_TYPES,
      builtIn: BUILT_IN_OUTCOME_TEMPLATES,
      saved: row?.value && typeof row.value === 'object' ? row.value : {},
    };
  }

  async saveOutcomeTemplates(body: any) {
    const input = body && typeof body === 'object' ? body : {};
    const clean: Record<string, any[]> = {};
    for (const t of ACCREDITATION_TYPES) {
      const rows = Array.isArray(input[t]) ? input[t] : [];
      const seen = new Set<string>();
      const list: any[] = [];
      rows.forEach((r: any, i: number) => {
        const code = String(r?.code || '').trim().toUpperCase();
        const title = String(r?.title || '').trim();
        const description = String(r?.description || '').trim();
        if (!code && !title && !description) return;
        if (!/^PO\d{1,2}$/.test(code)) throw new BadRequestException(`${t}: row ${i + 1} code must be like PO1 (PSOs are added by each department).`);
        if (!title) throw new BadRequestException(`${t}: ${code} needs a title.`);
        if (!description) throw new BadRequestException(`${t}: ${code} needs the official description.`);
        if (seen.has(code)) throw new BadRequestException(`${t}: ${code} is listed twice.`);
        seen.add(code);
        list.push({ code, title, description });
      });
      if (list.length) clean[t] = list;
    }
    await this.prisma.platformSetting.upsert({
      where: { key: OUTCOME_TEMPLATES_SETTING_KEY },
      create: { key: OUTCOME_TEMPLATES_SETTING_KEY, value: clean },
      update: { value: clean },
    });
    return { saved: clean };
  }

  /**
   * Push the saved official wording to programs that already exist. A PO is updated only when the
   * college never edited it (its title and description still equal a built-in default), so text a
   * college typed itself is never overwritten. Missing PO codes are added; extra old codes (e.g. PO12)
   * are removed only when they have no CO–PO mappings.
   */
  async applyOutcomeTemplates(dryRun = false) {
    const saved = await getSavedOutcomeTemplates(this.prisma);
    const builtInTexts = new Set<string>();
    for (const t of ACCREDITATION_TYPES) {
      for (const r of BUILT_IN_OUTCOME_TEMPLATES[t]) builtInTexts.add(`${r.title}||${r.description}`);
    }
    const LEGACY_12 = 'PO12';
    const programs = await this.prisma.program.findMany({
      include: { department: true, programOutcomes: { include: { _count: { select: { mappings: true } } } } },
    });
    const report: any[] = [];
    for (const prog of programs) {
      const type = normaliseAccreditationType((prog as any).accreditationType) || guessAccreditationType(prog as any);
      const template = saved[type];
      if (!template?.length) continue;
      const pos = prog.programOutcomes.filter((o) => !o.code.toUpperCase().startsWith('PSO'));
      // Old 12-PO engineering set: the numbering moved (old PO7 Environment → new PO7 Ethics, …), so
      // renaming would silently change what existing CO–PO mappings mean. Leave such programs alone.
      if (type === 'ENGINEERING' && pos.some((o) => o.code.toUpperCase() === LEGACY_12) && pos.some((o) => o._count.mappings > 0)) {
        report.push({
          tenantId: prog.tenantId, program: prog.code, type, updated: 0, added: 0, removed: 0,
          keptBecauseEditedByCollege: [], keptBecauseMapped: pos.filter((o) => o._count.mappings > 0).map((o) => o.code),
          note: 'Old PO1–PO12 set with CO–PO mappings: re-map to the 2025 POs by hand.',
        });
        continue;
      }
      const byCode = new Map(pos.map((o) => [o.code.toUpperCase(), o]));
      let updated = 0, added = 0, removed = 0;
      const keptEdited: string[] = [], keptMapped: string[] = [];
      for (const row of template) {
        const cur = byCode.get(row.code);
        if (!cur) {
          added += 1;
          if (!dryRun) await this.prisma.programOutcome.create({ data: { tenantId: prog.tenantId, programId: prog.id, ...row } });
          continue;
        }
        if (cur.title === row.title && cur.description === row.description) continue;
        const untouched = builtInTexts.has(`${cur.title}||${cur.description}`)
          || (type === 'ENGINEERING' && pos.some((o) => o.code.toUpperCase() === LEGACY_12)); // still the old seeded set
        if (!untouched) { keptEdited.push(row.code); continue; }
        updated += 1;
        if (!dryRun) await this.prisma.programOutcome.update({ where: { id: cur.id }, data: { title: row.title, description: row.description } });
      }
      const templateCodes = new Set(template.map((r) => r.code));
      for (const o of pos) {
        if (templateCodes.has(o.code.toUpperCase())) continue;
        if (!builtInTexts.has(`${o.title}||${o.description}`) && o.code.toUpperCase() !== LEGACY_12) continue; // college's own extra PO
        if (o._count.mappings > 0) { keptMapped.push(o.code); continue; }
        removed += 1;
        if (!dryRun) await this.prisma.programOutcome.delete({ where: { id: o.id } });
      }
      if (updated || added || removed || keptEdited.length || keptMapped.length) {
        report.push({
          tenantId: prog.tenantId, program: prog.code, type, updated, added, removed,
          keptBecauseEditedByCollege: keptEdited, keptBecauseMapped: keptMapped,
        });
      }
    }
    return { dryRun, programs: report };
  }

  // ==========================================
  // DEGREE CATALOGUE (programs are created from it)
  // ==========================================
  /** Degrees one college may offer, with the programs that already use each degree. */
  async getOfferedDegrees(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
    if (!tenant) throw new NotFoundException('Organization not found.');
    const [offer, catalog, programs] = await Promise.all([
      getTenantDegreeOffer(this.prisma, tenantId),
      getDegreeCatalog(this.prisma),
      this.prisma.program.findMany({ where: { tenantId, degreeCode: { not: null } }, select: { degreeCode: true } }),
    ]);
    const used: Record<string, number> = {};
    for (const p of programs) if (p.degreeCode) used[p.degreeCode] = (used[p.degreeCode] || 0) + 1;
    return { ...offer, catalog, usedByPrograms: used };
  }

  async saveOfferedDegrees(tenantId: string, body: any) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true, name: true } });
    if (!tenant) throw new NotFoundException('Organization not found.');
    const offer = normaliseDegreeOffer(body);
    const catalog = await getDegreeCatalog(this.prisma);
    const known = new Set(catalog.map((d) => d.code));
    const unknown = offer.codes.filter((c) => !known.has(c));
    if (unknown.length) throw new BadRequestException(`Not in the degree catalogue: ${unknown.join(', ')}.`);
    if (offer.mode === 'SELECTED') {
      if (offer.codes.length === 0 && !offer.allowOther) {
        throw new BadRequestException('Choose at least one degree (or allow programs outside the list).');
      }
      // A degree that this college's programs already use cannot be taken away.
      const programs = await this.prisma.program.findMany({ where: { tenantId, degreeCode: { not: null } }, select: { code: true, degreeCode: true } });
      const blocked = programs.filter((p) => p.degreeCode && !offer.codes.includes(p.degreeCode));
      if (blocked.length) {
        throw new BadRequestException(
          `These degrees are used by the college's programs and must stay enabled: ${Array.from(new Set(blocked.map((p) => p.degreeCode))).join(', ')} (programs ${blocked.map((p) => p.code).join(', ')}).`,
        );
      }
    }
    const value = { mode: offer.mode, codes: offer.mode === 'SELECTED' ? offer.codes : [], allowOther: offer.allowOther };
    await this.prisma.platformSetting.upsert({
      where: { key: offeredDegreesKey(tenantId) },
      update: { value: value as any },
      create: { key: offeredDegreesKey(tenantId), value: value as any },
    });
    return value;
  }

  async getDegreeCatalogAdmin() {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: DEGREE_CATALOG_SETTING_KEY } });
    const catalog = await getDegreeCatalog(this.prisma);
    const usage = await this.prisma.program.groupBy({
      by: ['degreeCode'],
      where: { degreeCode: { not: null } },
      _count: { _all: true },
    });
    return {
      catalog,
      usingDefaults: !row,
      defaults: DEFAULT_DEGREE_CATALOG,
      usage: Object.fromEntries(usage.map((u) => [u.degreeCode, u._count._all])),
    };
  }

  async saveDegreeCatalog(body: any) {
    let clean;
    try {
      clean = validateDegreeCatalog(Array.isArray(body) ? body : body?.catalog, true);
    } catch (e: any) {
      throw new BadRequestException(e?.message || 'Invalid degree catalogue.');
    }
    if (clean.length === 0) throw new BadRequestException('The catalogue needs at least one degree.');
    const before = await getDegreeCatalog(this.prisma);
    const removed = before.map((d) => d.code).filter((c) => !clean.some((d) => d.code === c));
    if (removed.length) {
      const inUse = await this.prisma.program.findMany({
        where: { degreeCode: { in: removed } },
        select: { degreeCode: true },
        distinct: ['degreeCode'],
      });
      if (inUse.length) {
        throw new BadRequestException(
          `These degrees are used by programs and cannot be removed (mark them inactive instead): ${inUse.map((p) => p.degreeCode).join(', ')}.`,
        );
      }
    }
    await this.prisma.platformSetting.upsert({
      where: { key: DEGREE_CATALOG_SETTING_KEY },
      create: { key: DEGREE_CATALOG_SETTING_KEY, value: clean as any },
      update: { value: clean as any },
    });
    return { catalog: clean };
  }
}
