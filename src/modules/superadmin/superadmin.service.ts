import { Injectable, ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Role, TenantStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { seedStandardAccessGroups } from '../../common/constants/standard-access-groups';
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

    return {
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

    const durationMonths = plan.durationMonths || 1;
    const subscriptionEndDate = new Date();
    subscriptionEndDate.setMonth(subscriptionEndDate.getMonth() + durationMonths);

    const tenant = await this.prisma.tenant.create({
      data: {
        name: dto.name,
        code,
        domain,
        planId,
        cmsEnabled: dto.cmsEnabled ?? dto.cms_enabled ?? true,
        lmsEnabled: dto.lmsEnabled ?? dto.lms_enabled ?? true,
        obeEnabled: dto.obeEnabled ?? dto.obe_enabled ?? false,
        adminEmail: dto.adminEmail,
        primaryColor: dto.primaryColor || '#7C3AED',
        logoUrl: dto.logoUrl || null,
        status: TenantStatus.ACTIVE,
        subscriptionEndDate,
      },
      include: { plan: true },
    });

    // Auto-seed standard institutional access groups (Non-teaching & operational roles)
    await seedStandardAccessGroups(this.prisma, tenant.id);

    // Create Tenant Admin User if admin email & password provided
    if (dto.adminEmail && dto.adminPassword) {
      const passwordHash = await bcrypt.hash(dto.adminPassword, 10);
      await this.prisma.user.create({
        data: {
          tenantId: tenant.id,
          name: `${dto.name} Registrar`,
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

    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.domain !== undefined) data.domain = dto.domain;
    if (dto.adminEmail !== undefined) data.adminEmail = dto.adminEmail;
    if (dto.primaryColor !== undefined) data.primaryColor = dto.primaryColor;
    if (dto.logoUrl !== undefined) data.logoUrl = dto.logoUrl;
    if (dto.planId !== undefined) data.planId = Number(dto.planId);
    if (dto.cmsEnabled !== undefined) data.cmsEnabled = Boolean(dto.cmsEnabled);
    if (dto.lmsEnabled !== undefined) data.lmsEnabled = Boolean(dto.lmsEnabled);
    if (dto.obeEnabled !== undefined) data.obeEnabled = Boolean(dto.obeEnabled);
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
        details: `Tenant "${tenant.name}" (${tenant.code}) renewed under ${plan.name} plan until ${baseDate.toLocaleDateString()}. Payment receipt: ${invoiceId}.`,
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
        details: `New plan "${plan.name}" (₹${plan.price}) created.`,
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

  async updateAdmin(id: string, dto: any) {
    const admin = await this.prisma.superAdmin.findUnique({ where: { id } });
    if (!admin) {
      throw new NotFoundException(`Admin ${id} not found.`);
    }

    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.email !== undefined) data.email = dto.email.toLowerCase().trim();
    if (dto.password && dto.password.trim()) {
      data.passwordHash = await bcrypt.hash(dto.password.trim(), 10);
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
        action: 'Platform Admin Updated',
        details: `Administrator "${updated.email}" credentials updated.`,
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
}
