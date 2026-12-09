/**
 * Exercises RolesGuard against the real controllers' route metadata with made-up accounts.
 * Run: npx ts-node --transpile-only scripts/test-roles-guard.ts
 */
import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../src/common/guards/roles.guard';
import { ALL_PERMISSION_IDS } from '../src/common/access/permission-catalog';
import { collectRoutes } from './check-route-permissions';
import * as fs from 'fs';
import * as path from 'path';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';

type Acct = { role: string; perms?: string[]; isOrgAdmin?: boolean; status?: string; mustChange?: boolean };

const handlers = new Map<string, { cls: any; fn: any }>();
function trim(s: any) {
  const v = Array.isArray(s) ? s[0] : s;
  return String(v ?? '').replace(/^\/+|\/+$/g, '');
}
function load(dir: string) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) load(p);
    else if (e.name.endsWith('.controller.ts')) {
      const mod = require(p);
      for (const cls of Object.values(mod) as any[]) {
        if (typeof cls !== 'function' || Reflect.getMetadata(PATH_METADATA, cls) === undefined) continue;
        for (const name of Object.getOwnPropertyNames(cls.prototype)) {
          const fn = cls.prototype[name];
          const m = typeof fn === 'function' ? Reflect.getMetadata(METHOD_METADATA, fn) : undefined;
          if (m === undefined) continue;
          handlers.set(`${RequestMethod[m]} ${[trim(Reflect.getMetadata(PATH_METADATA, cls)), trim(Reflect.getMetadata(PATH_METADATA, fn))].filter(Boolean).join('/')}`, { cls, fn });
        }
      }
    }
  }
}
load(path.join(__dirname, '..', 'src', 'modules'));
collectRoutes();

function makeGuard(acct: Acct) {
  const access: any = {
    getContext: async () => ({
      userId: 'u1', tenantId: 't1', role: acct.role, status: acct.status || 'active',
      isPrimaryAdmin: false, isOrgAdmin: Boolean(acct.isOrgAdmin),
      permissions: new Set(acct.isOrgAdmin ? ALL_PERMISSION_IDS : acct.perms || []),
      groups: [], mustChangePassword: Boolean(acct.mustChange),
    }),
  };
  return new RolesGuard(new Reflector(), access);
}

let failures = 0;
async function expect(label: string, acct: Acct, key: string, want: 'allow' | 'deny' | 'unauth' | 'pwd', wantRole?: string) {
  const h = handlers.get(key);
  if (!h) { console.log(`?? no such route ${key}`); failures++; return; }
  const user: any = { id: 'u1', userId: 'u1', tenantId: 't1', role: acct.isOrgAdmin ? 'CAMPUS_ADMIN' : acct.role };
  const req: any = { user, method: key.split(' ')[0] };
  const ctx: any = { getHandler: () => h.fn, getClass: () => h.cls, switchToHttp: () => ({ getRequest: () => req }) };
  let got: string;
  try {
    await makeGuard(acct).canActivate(ctx);
    got = 'allow';
  } catch (e: any) {
    const body = e?.getResponse?.();
    got = e?.status === 401 ? 'unauth' : body?.error === 'PASSWORD_CHANGE_REQUIRED' ? 'pwd' : 'deny';
  }
  const roleOk = !wantRole || got !== 'allow' || user.role === wantRole;
  const ok = got === want && roleOk;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(28)} ${key.padEnd(42)} -> ${got}${got === 'allow' ? ` as ${user.role}` : ''}${ok ? '' : `   (wanted ${want}${wantRole ? ' as ' + wantRole : ''})`}`);
}

(async () => {
  const librarian: Acct = { role: 'STAFF', perms: ['lib_view', 'lib_catalog', 'lib_circulation', 'lib_members', 'lib_procurement'] };
  await expect('librarian', librarian, 'GET library/books', 'allow', 'CAMPUS_ADMIN');
  await expect('librarian', librarian, 'POST library/issues', 'allow', 'CAMPUS_ADMIN');
  await expect('librarian', librarian, 'POST finance/payments', 'deny');
  await expect('librarian', librarian, 'GET auth/users', 'deny');
  await expect('librarian', librarian, 'POST academics/access-groups', 'deny');
  await expect('librarian', librarian, 'GET academics/departments', 'allow', 'STAFF');
  await expect('librarian', librarian, 'GET notifications', 'allow', 'STAFF');
  await expect('librarian', librarian, 'PUT hostel/outings/:id/status', 'deny');
  await expect('librarian', librarian, 'GET students', 'allow', 'CAMPUS_ADMIN');
  await expect('librarian', librarian, 'POST students', 'deny');
  await expect('librarian', librarian, 'GET payroll/payslips', 'allow', 'STAFF');
  await expect('librarian', librarian, 'GET payroll/runs', 'deny');
  await expect('librarian', librarian, 'POST tenants/settings/:key', 'allow', 'STAFF');
  await expect('librarian', librarian, 'PATCH tenants/settings', 'deny');

  const it: Acct = { role: 'STAFF', perms: ['sys_users', 'sys_audit_logs'] };
  await expect('IT desk', it, 'GET auth/users', 'allow');
  await expect('IT desk', it, 'PUT auth/users/:id', 'allow');
  await expect('IT desk', it, 'GET auth/audit-logs', 'allow');
  await expect('IT desk', it, 'POST academics/access-groups', 'deny');
  await expect('IT desk', it, 'GET academics/access-groups', 'allow');
  await expect('IT desk', it, 'GET finance/invoices', 'deny');

  const cashier: Acct = { role: 'STAFF', perms: ['fee_collect', 'fee_invoices', 'fee_dues', 'fee_reports', 'acc_view', 'acc_vouchers'] };
  await expect('cashier', cashier, 'POST finance/payments', 'allow', 'CAMPUS_ADMIN');
  await expect('cashier', cashier, 'POST finance/structures', 'deny');
  await expect('cashier', cashier, 'POST accounts/transactions', 'allow');
  await expect('cashier', cashier, 'POST accounts/banks', 'deny');

  const faculty: Acct = { role: 'FACULTY', perms: [] };
  await expect('faculty (no groups)', faculty, 'POST attendance/mark-batch', 'allow', 'FACULTY');
  // Faculty only reach routes tagged @Roles('FACULTY'); admin registers need a permission.
  await expect('faculty (no groups)', faculty, 'GET hostel', 'deny');
  await expect('faculty (no groups)', faculty, 'POST academics/departments', 'deny');
  await expect('faculty (no groups)', faculty, 'POST finance/payments', 'deny');
  await expect('faculty (no groups)', faculty, 'GET auth/users', 'deny');
  const examFaculty: Acct = { role: 'FACULTY', perms: ['exam_schedule'] };
  await expect('faculty + exam cell', examFaculty, 'POST examinations/schedules', 'allow', 'CAMPUS_ADMIN');

  const student: Acct = { role: 'STUDENT' };
  await expect('student', student, 'GET academics/access-groups', 'deny');
  await expect('student', student, 'GET auth/access-groups', 'deny');
  await expect('student', student, 'GET students/portal/complaints', 'allow', 'STUDENT');
  await expect('student', student, 'POST cbt/start', 'allow');
  await expect('student', student, 'POST auth/users', 'deny');
  await expect('student', student, 'POST finance/payments', 'deny');

  const parent: Acct = { role: 'PARENT' };
  await expect('parent', parent, 'GET parent/children', 'allow');
  await expect('parent', parent, 'GET library/members', 'deny');

  const admin: Acct = { role: 'STAFF', isOrgAdmin: true };
  await expect('admin-group member', admin, 'POST accounts/banks', 'allow', 'CAMPUS_ADMIN');
  await expect('admin-group member', admin, 'DELETE academics/access-groups/:id', 'allow', 'CAMPUS_ADMIN');
  await expect('admin-group member', admin, 'GET superadmin/tenants', 'deny');

  const mis: Acct = { role: 'STAFF', perms: ['mis_executive_cockpit'] };
  await expect('MIS read-all', mis, 'GET finance/invoices', 'allow');
  await expect('MIS read-all', mis, 'GET library/books', 'allow');
  await expect('MIS read-all', mis, 'POST finance/payments', 'deny');

  await expect('must change password', { ...librarian, mustChange: true }, 'GET library/books', 'pwd');
  await expect('must change password', { ...librarian, mustChange: true }, 'POST auth/change-password', 'allow');
  await expect('deactivated account', { ...librarian, status: 'inactive' }, 'GET library/books', 'unauth');

  console.log(failures ? `\n${failures} FAILED` : '\nAll guard checks passed.');
  process.exit(failures ? 1 : 0);
})();
