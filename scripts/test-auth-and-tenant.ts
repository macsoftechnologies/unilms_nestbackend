/**
 * Automated Auth, Subscription Lifecycle & Tenant-Isolation test suite.
 * Uses Node's built-in assert/strict (no extra devDependencies needed).
 *
 * Run:
 *   npm test
 *   npx ts-node --transpile-only scripts/test-auth-and-tenant.ts
 */
import 'reflect-metadata';
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TenantBindingGuard } from '../src/common/guards/tenant-binding.guard';
import { assertSameTenant } from '../src/common/tenant-scope';
import { IS_PUBLIC_KEY } from '../src/common/decorators/public.decorator';
import { invalidateGraceDaysCache } from '../src/common/subscription/subscription.policy';

type TestCase = { name: string; fn: () => Promise<void> | void };
const tests: TestCase[] = [];
function test(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

function makeCtx(req: any, isPublic = false) {
  const reflector = new Reflector();
  reflector.getAllAndOverride = ((key: string) => (key === IS_PUBLIC_KEY ? isPublic : undefined)) as any;
  const ctx: any = {
    getHandler: () => () => undefined,
    getClass: () => class Dummy {},
    switchToHttp: () => ({ getRequest: () => req }),
  };
  return { reflector, ctx };
}

function makePrisma(overrides: { tenant?: any | null; graceDays?: number; counts?: Record<string, number> } = {}) {
  const defaultTenant = {
    id: 't-1',
    code: 'ORGA',
    name: 'Org A',
    status: 'ACTIVE',
    deletedAt: null,
    subscriptionEndDate: new Date(Date.now() + 30 * 86400000),
    graceDays: null,
  };
  const tenant = overrides.tenant === undefined ? defaultTenant : overrides.tenant;
  return {
    tenant: {
      findUnique: async ({ where }: any) => (tenant && tenant.id === where.id ? tenant : null),
      findFirst: async ({ where }: any) => (tenant && tenant.id === where.id ? tenant : null),
      count: async ({ where }: any) => overrides.counts?.[`tenant:${where.id}:${where.tenantId}`] ?? 0,
    },
    platformSetting: {
      findUnique: async () =>
        overrides.graceDays !== undefined
          ? { value: { subscription_grace_days: overrides.graceDays } }
          : null,
    },
    program: {
      count: async ({ where }: any) => overrides.counts?.[`program:${where.id}:${where.tenantId}`] ?? 0,
    },
    regulation: {
      count: async ({ where }: any) => overrides.counts?.[`regulation:${where.id}:${where.tenantId}`] ?? 0,
    },
    subject: {
      count: async ({ where }: any) => overrides.counts?.[`subject:${where.id}:${where.tenantId}`] ?? 0,
    },
  } as any;
}

// =====================================================================
// 1. TenantBindingGuard — Auth, Role, Cross-Tenant & Lifecycle Rules
// =====================================================================

test('TenantBindingGuard: public route skips auth and tenant checks', async () => {
  const { reflector, ctx } = makeCtx({ headers: {} }, true);
  const guard = new TenantBindingGuard(reflector, makePrisma({ tenant: null }));
  assert.equal(await guard.canActivate(ctx), true);
});

test('TenantBindingGuard: unauthenticated request is denied', async () => {
  const { reflector, ctx } = makeCtx({ headers: {}, user: undefined });
  const guard = new TenantBindingGuard(reflector, makePrisma());
  assert.equal(await guard.canActivate(ctx), false);
});

test('TenantBindingGuard: SUPER_ADMIN bypasses tenant binding', async () => {
  const { reflector, ctx } = makeCtx({ headers: {}, user: { id: 'sa1', role: 'SUPER_ADMIN' } });
  const guard = new TenantBindingGuard(reflector, makePrisma({ tenant: null }));
  assert.equal(await guard.canActivate(ctx), true);
});

test('TenantBindingGuard: platform CREATOR without tenantId is allowed', async () => {
  const { reflector, ctx } = makeCtx({ headers: {}, user: { id: 'cr1', role: 'CREATOR' } });
  const guard = new TenantBindingGuard(reflector, makePrisma({ tenant: null }));
  assert.equal(await guard.canActivate(ctx), true);
});

test('TenantBindingGuard: institutional user missing tenantId is rejected (403)', async () => {
  const { reflector, ctx } = makeCtx({ headers: {}, user: { id: 'u1', role: 'STUDENT' } });
  const guard = new TenantBindingGuard(reflector, makePrisma());
  await assert.rejects(() => guard.canActivate(ctx), ForbiddenException);
});

test('TenantBindingGuard: matching tenant binds req.tenantId and req.tenantCode', async () => {
  const req: any = {
    headers: { 'x-tenant-code': 'ORGA' },
    user: { id: 'u1', role: 'CAMPUS_ADMIN', tenantId: 't-1', tenantCode: 'ORGA' },
  };
  const { reflector, ctx } = makeCtx(req);
  const guard = new TenantBindingGuard(reflector, makePrisma());
  assert.equal(await guard.canActivate(ctx), true);
  assert.equal(req.tenantId, 't-1');
  assert.equal(req.tenantCode, 'ORGA');
});

test('TenantBindingGuard: mismatched req.tenant.id is blocked (cross-tenant violation)', async () => {
  const req: any = {
    headers: {},
    tenant: { id: 't-2', code: 'ORGB' },
    user: { id: 'u1', role: 'CAMPUS_ADMIN', tenantId: 't-1', tenantCode: 'ORGA' },
  };
  const { reflector, ctx } = makeCtx(req);
  const guard = new TenantBindingGuard(reflector, makePrisma());
  await assert.rejects(() => guard.canActivate(ctx), /Cross-tenant token violation/);
});

test('TenantBindingGuard: spoofed X-Tenant-Code header is blocked', async () => {
  const req: any = {
    headers: { 'x-tenant-code': 'ORGB' },
    user: { id: 'u1', role: 'FACULTY', tenantId: 't-1', tenantCode: 'ORGA' },
  };
  const { reflector, ctx } = makeCtx(req);
  const guard = new TenantBindingGuard(reflector, makePrisma());
  await assert.rejects(() => guard.canActivate(ctx), /Cross-tenant token violation/);
});

test('TenantBindingGuard: deleted tenant returns 403 TENANT_DELETED', async () => {
  const req: any = {
    headers: {},
    user: { id: 'u1', role: 'STUDENT', tenantId: 't-deleted', tenantCode: 'ORGDEL' },
  };
  const { reflector, ctx } = makeCtx(req);
  const guard = new TenantBindingGuard(reflector, makePrisma({ tenant: null }));
  await assert.rejects(
    () => guard.canActivate(ctx),
    (err: any) => err instanceof ForbiddenException && (err.getResponse() as any)?.error === 'TENANT_DELETED',
  );
});

test('TenantBindingGuard: suspended tenant is blocked (403)', async () => {
  const req: any = {
    headers: {},
    user: { id: 'u1', role: 'CAMPUS_ADMIN', tenantId: 't-suspended', tenantCode: 'ORGSUS' },
  };
  const suspended = {
    id: 't-suspended',
    code: 'ORGSUS',
    name: 'Org Suspended',
    status: 'SUSPENDED',
    deletedAt: null,
    subscriptionEndDate: new Date(Date.now() + 30 * 86400000),
  };
  const { reflector, ctx } = makeCtx(req);
  const guard = new TenantBindingGuard(reflector, makePrisma({ tenant: suspended }));
  await assert.rejects(() => guard.canActivate(ctx), ForbiddenException);
});

test('TenantBindingGuard: soft-deleted tenant is blocked (403)', async () => {
  const req: any = {
    headers: {},
    user: { id: 'u1', role: 'CAMPUS_ADMIN', tenantId: 't-softdel', tenantCode: 'ORGSD' },
  };
  const softDeleted = {
    id: 't-softdel',
    code: 'ORGSD',
    name: 'Org Soft Deleted',
    status: 'ACTIVE',
    deletedAt: new Date(),
    subscriptionEndDate: new Date(Date.now() + 30 * 86400000),
  };
  const { reflector, ctx } = makeCtx(req);
  const guard = new TenantBindingGuard(reflector, makePrisma({ tenant: softDeleted }));
  await assert.rejects(() => guard.canActivate(ctx), ForbiddenException);
});

test('TenantBindingGuard: expired tenant beyond grace period is blocked (403)', async () => {
  invalidateGraceDaysCache();
  const req: any = {
    headers: {},
    user: { id: 'u1', role: 'STUDENT', tenantId: 't-expired', tenantCode: 'ORGEXP' },
  };
  const expired = {
    id: 't-expired',
    code: 'ORGEXP',
    name: 'Org Expired',
    status: 'ACTIVE',
    deletedAt: null,
    subscriptionEndDate: new Date(Date.now() - 45 * 86400000),
  };
  const { reflector, ctx } = makeCtx(req);
  const guard = new TenantBindingGuard(reflector, makePrisma({ tenant: expired, graceDays: 7 }));
  await assert.rejects(() => guard.canActivate(ctx), ForbiddenException);
});

// =====================================================================
// 2. assertSameTenant — Foreign-Key Cross-Tenant Protection
// =====================================================================

test('assertSameTenant: allows references belonging to same tenant', async () => {
  const prisma = makePrisma({
    counts: {
      'program:p-1:t-1': 1,
      'regulation:r-1:t-1': 1,
    },
  });
  await assertSameTenant(prisma, 't-1', [
    ['program', 'p-1', 'Program'],
    ['regulation', 'r-1', 'Regulation'],
  ]);
});

test('assertSameTenant: blocks cross-tenant or non-existent reference (400)', async () => {
  const prisma = makePrisma({ counts: { 'program:p-other:t-2': 1 } });
  await assert.rejects(
    () => assertSameTenant(prisma, 't-1', [['program', 'p-other', 'Program']]),
    (err: any) => err instanceof BadRequestException && /Program not found in your institution/.test(err.message),
  );
});

test('assertSameTenant: skips null, undefined, and empty optional IDs', async () => {
  const prisma = makePrisma();
  await assertSameTenant(prisma, 't-1', [
    ['program', null, 'Program'],
    ['regulation', undefined, 'Regulation'],
    ['subject', '', 'Subject'],
  ]);
});

test('assertSameTenant: throws explicitly on unknown Prisma model name', async () => {
  const prisma = makePrisma();
  await assert.rejects(
    () => assertSameTenant(prisma, 't-1', [['doesNotExist', 'x1', 'Bad']]),
    /unknown model "doesNotExist"/,
  );
});

// =====================================================================
// 3. Static Regression Guards on Critical Services
// =====================================================================

test('ExaminationsService enforces assertSameTenant on programId and regulationId', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'modules', 'examinations', 'examinations.service.ts'),
    'utf8',
  );
  const matches = src.match(/assertSameTenant\(/g) || [];
  assert.ok(matches.length >= 2, `Expected >=2 assertSameTenant calls in examinations.service.ts, found ${matches.length}`);
  assert.match(src, /\['program',\s*dto\.programId/);
  assert.match(src, /\['regulation',\s*dto\.regulationId/);
});

test('AcademicsService enforces regulation requirement on subject creation', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'modules', 'academics', 'academics.service.ts'),
    'utf8',
  );
  assert.match(src, /Academic regulation is required when creating a subject/);
});

// =====================================================================
// Runner
// =====================================================================

(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS  ${t.name}`);
    } catch (err: any) {
      failed++;
      console.error(`FAIL  ${t.name}\n      ${err?.message || err}`);
    }
  }
  console.log(`\nAuth & Tenant-Isolation Suite: ${tests.length - failed} passed, ${failed} failed (${tests.length} total).`);
  if (failed > 0) process.exit(1);
})();
