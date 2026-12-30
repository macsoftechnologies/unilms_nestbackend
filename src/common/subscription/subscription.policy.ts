import { ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Central subscription / tenant-access policy.
 *
 * Lifecycle of an institution (tenant):
 *   ACTIVE ──(end date passes)──► GRACE PERIOD (still works, warning shown)
 *          ──(grace days pass)──► EXPIRED (login + API blocked, data kept)
 *   SUSPENDED  : blocked manually by a Super Admin
 *   deletedAt  : soft-deleted (in trash) – blocked, restorable by Super Admin
 *
 * Grace days come from Super Admin → Settings → General ("subscription_grace_days"),
 * falling back to env SUBSCRIPTION_GRACE_DAYS, then 7.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_GRACE_DAYS = 7;

export type TenantAccessCode =
  | 'TENANT_DELETED'
  | 'TENANT_SUSPENDED'
  | 'SUBSCRIPTION_EXPIRED';

export interface TenantAccessFields {
  id: string;
  name?: string | null;
  status?: string | null;
  subscriptionEndDate?: Date | string | null;
  deletedAt?: Date | string | null;
}

export interface TenantAccessResult {
  allowed: boolean;
  code?: TenantAccessCode;
  message?: string;
  inGracePeriod: boolean;
  daysRemaining: number | null; // days until subscription end (negative once past)
  graceEndsAt: Date | null;
}

let graceCache: { value: number; at: number } | null = null;
const GRACE_CACHE_MS = 60 * 1000;

/** Grace period (days) after subscription end during which the institution keeps working. */
export async function getGraceDays(prisma: PrismaService): Promise<number> {
  if (graceCache && Date.now() - graceCache.at < GRACE_CACHE_MS) {
    return graceCache.value;
  }

  let value = Number(process.env.SUBSCRIPTION_GRACE_DAYS);
  if (!Number.isFinite(value)) value = DEFAULT_GRACE_DAYS;

  try {
    const general = await prisma.platformSetting.findUnique({ where: { key: 'general' } });
    const fromSettings = Number((general?.value as any)?.subscription_grace_days);
    if (Number.isFinite(fromSettings) && String((general?.value as any)?.subscription_grace_days ?? '').trim() !== '') {
      value = fromSettings;
    }
  } catch {
    // Settings table unavailable – keep env/default value.
  }

  value = Math.min(90, Math.max(0, Math.floor(value)));
  graceCache = { value, at: Date.now() };
  return value;
}

/** Call after the Super Admin saves general settings so the new grace period applies immediately. */
export function invalidateGraceDaysCache() {
  graceCache = null;
}

/** Pure decision: may users of this tenant use the platform right now? */
export function evaluateTenantAccess(
  tenant: TenantAccessFields,
  graceDays: number,
  now: Date = new Date(),
): TenantAccessResult {
  const name = tenant.name || 'This institution';
  const end = tenant.subscriptionEndDate ? new Date(tenant.subscriptionEndDate) : null;
  const daysRemaining = end ? Math.ceil((end.getTime() - now.getTime()) / DAY_MS) : null;
  const graceEndsAt = end ? new Date(end.getTime() + graceDays * DAY_MS) : null;
  const base = { inGracePeriod: false, daysRemaining, graceEndsAt };

  if (tenant.deletedAt) {
    return {
      ...base,
      allowed: false,
      code: 'TENANT_DELETED',
      message: `${name} account has been closed. Please contact the platform administrator.`,
    };
  }

  const status = String(tenant.status || 'ACTIVE').toUpperCase();
  if (status === 'SUSPENDED') {
    return {
      ...base,
      allowed: false,
      code: 'TENANT_SUSPENDED',
      message: `${name} account is currently suspended. Please contact the platform administrator.`,
    };
  }

  const pastGrace = graceEndsAt ? now.getTime() > graceEndsAt.getTime() : false;
  if (status === 'EXPIRED' || pastGrace) {
    return {
      ...base,
      allowed: false,
      code: 'SUBSCRIPTION_EXPIRED',
      message: `${name} subscription has expired. Please renew the subscription to restore access.`,
    };
  }

  const inGracePeriod = end ? now.getTime() > end.getTime() : false;
  return { ...base, allowed: true, inGracePeriod };
}

/** Throws a 403 with a machine-readable `error` code the frontend can react to. */
export function assertTenantAccess(result: TenantAccessResult) {
  if (!result.allowed) {
    throw new ForbiddenException({ message: result.message, error: result.code });
  }
}

// ---------------------------------------------------------------------------
// Short-lived cache so the per-request guard doesn't hit the DB on every call.
// Super Admin actions (renew / suspend / delete / restore) invalidate it.
// ---------------------------------------------------------------------------
const TENANT_CACHE_MS = 30 * 1000;
const tenantCache = new Map<string, { tenant: any; at: number }>();

export async function loadTenantForAccess(prisma: PrismaService, tenantId: string) {
  const hit = tenantCache.get(tenantId);
  if (hit && Date.now() - hit.at < TENANT_CACHE_MS) {
    return hit.tenant;
  }
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: {
      id: true,
      code: true,
      name: true,
      status: true,
      subscriptionEndDate: true,
      deletedAt: true,
      lmsEnabled: true,
      cmsEnabled: true,
      obeEnabled: true,
      lmsFeatures: true,
      planId: true,
    },
  });
  if (tenant) tenantCache.set(tenantId, { tenant, at: Date.now() });
  return tenant;
}

export function invalidateTenantAccessCache(tenantId?: string) {
  if (tenantId) tenantCache.delete(tenantId);
  else tenantCache.clear();
}

// ---------------------------------------------------------------------------
// Plan limits
// ---------------------------------------------------------------------------
/** Student statuses that no longer occupy a seat in the plan's student limit. */
const NON_COUNTED_STUDENT_STATUSES = [
  'graduated',
  'alumni',
  'passed out',
  'dropped',
  'withdrawn',
  'discontinued',
  'tc issued',
];

/** Active students counted against the plan's maxStudents. */
export async function countActiveStudents(prisma: PrismaService, tenantId: string): Promise<number> {
  return prisma.studentProfile.count({
    where: {
      tenantId,
      NOT: {
        OR: NON_COUNTED_STUDENT_STATUSES.map((s) => ({ status: { equals: s, mode: 'insensitive' as const } })),
      },
    },
  });
}

/**
 * Throws 403 PLAN_STUDENT_LIMIT if adding `adding` students would exceed the
 * institution's plan limit. A limit of 0/null (or the 999999 "unlimited" value) is not enforced.
 */
export async function assertStudentCapacity(prisma: PrismaService, tenantId: string, adding = 1) {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { plan: { select: { name: true, maxStudents: true } } },
  });
  const max = tenant?.plan?.maxStudents ?? 0;
  if (!max || max <= 0 || max >= 999999) return;

  const current = await countActiveStudents(prisma, tenantId);
  if (current + adding > max) {
    throw new ForbiddenException({
      message:
        `Student limit reached: the ${tenant?.plan?.name || 'current'} plan allows ${max} active students ` +
        `(currently ${current}). Please upgrade the subscription plan to add more students.`,
      error: 'PLAN_STUDENT_LIMIT',
    });
  }
}
