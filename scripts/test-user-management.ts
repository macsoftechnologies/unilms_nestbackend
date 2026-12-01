/**
 * Rules for managing user accounts, with fake database and access service.
 * Run: npx ts-node --transpile-only scripts/test-user-management.ts
 */
import { AuthService, assertPasswordStrength } from '../src/modules/auth/auth.service';

const groups = [
  { id: 'g-admin', name: 'Admin / College Administrator', isAdminGroup: true, permissions: [] },
  { id: 'g-it', name: 'IT Systems & User Security Desk', isAdminGroup: false, permissions: ['sys_users', 'sys_audit_logs'] },
  { id: 'g-lib', name: 'Librarian / Library Assistant', isAdminGroup: false, permissions: ['lib_view'] },
  { id: 'g-sec', name: 'Security Leads', isAdminGroup: false, permissions: ['sys_access_groups'] },
];
const contexts: Record<string, any> = {
  itUser: { isOrgAdmin: false, permissions: new Set(['sys_users']) },
  libUser: { isOrgAdmin: false, permissions: new Set(['lib_view']) },
  adminUser: { isOrgAdmin: true, permissions: new Set() },
  target: { isOrgAdmin: false, permissions: new Set() },
};
const access: any = {
  hasAnyPermission: async (_t: string, uid: string, perms: string[]) =>
    Boolean(contexts[uid]?.isOrgAdmin || perms.some((p) => contexts[uid]?.permissions.has(p))),
  resolveGroups: async (_t: string, refs: any[]) => {
    const found = refs.map((r) => groups.find((g) => g.id === r || g.name === r)).filter(Boolean);
    return { groups: found, unknown: refs.filter((r) => !groups.some((g) => g.id === r || g.name === r)) };
  },
  getContext: async (_t: string, uid: string) => contexts[uid] || null,
};
const prisma: any = {
  tenant: { findUnique: async () => ({ adminEmail: 'admin@ait.edu' }) },
  user: { findFirst: async () => null },
};
const svc = new AuthService(prisma, {} as any, {} as any, access);

let failed = 0;
async function check(label: string, fn: () => Promise<any> | any, wantError: string | null) {
  try {
    await fn();
    const ok = wantError === null;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : '  (expected refusal)'}`);
  } catch (e: any) {
    const msg = e?.response?.message || e?.message || String(e);
    const ok = wantError !== null && msg.toLowerCase().includes(wantError.toLowerCase());
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  -> ${msg}`);
  }
}

(async () => {
  const it = { role: 'CAMPUS_ADMIN', userId: 'itUser', isOrgAdmin: false };
  const lib = { role: 'STAFF', userId: 'libUser', isOrgAdmin: false };
  const admin = { role: 'CAMPUS_ADMIN', userId: 'adminUser', isOrgAdmin: true };

  await check('IT desk may create a librarian', () => svc.assertCanManageUsers('t', it, { newGroups: ['g-lib'], newRole: 'staff' }), null);
  await check('IT desk may not create an administrator', () => svc.assertCanManageUsers('t', it, { newRole: 'admin' }), 'administrator');
  await check('IT desk may not grant the admin group', () => svc.assertCanManageUsers('t', it, { newGroups: ['g-admin'] }), 'administrator access');
  await check('IT desk may not grant user-management rights', () => svc.assertCanManageUsers('t', it, { newGroups: ['g-it'] }), 'user-management');
  await check('IT desk may not grant access-group rights', () => svc.assertCanManageUsers('t', it, { newGroups: ['Security Leads'] }), 'access-group');
  await check('IT desk may not change own groups', () => svc.assertCanManageUsers('t', it, { targetUserId: 'itUser', newGroups: ['g-lib'] }), 'your own');
  await check('IT desk may not edit an administrator', () => svc.assertCanManageUsers('t', it, { targetUserId: 'adminUser' }), 'administrator account');
  await check('IT desk may not take the admin email', () => svc.assertCanManageUsers('t', it, { newEmail: 'ADMIN@ait.edu' }), 'reserved');
  await check('librarian may not manage users', () => svc.assertCanManageUsers('t', lib, {}), 'manage user accounts');
  await check('admin may grant the admin group', () => svc.assertCanManageUsers('t', admin, { newGroups: ['g-admin'], newRole: 'admin' }), null);

  await check('weak password refused', () => assertPasswordStrength('password'), 'at least 8');
  await check('short password refused', () => assertPasswordStrength('ab1'), 'at least 8');
  await check('good password accepted', () => assertPasswordStrength('Library2026'), null);

  await check('Users screen cannot create students', () => svc.createUser('t', { role: 'student', full_name: 'X', password: 'Abcdefg1' }), 'Students module');
  await check('Users screen cannot create parents', () => svc.createUser('t', { role: 'parent', full_name: 'X', password: 'Abcdefg1' }), 'Students module');
  await check('new account needs email or employee code', () => svc.createUser('t', { role: 'staff', full_name: 'X', password: 'Abcdefg1' }), 'email or an employee code');
  await check('new account needs a strong password', () => svc.createUser('t', { role: 'staff', full_name: 'X', email: 'x@a.edu', password: 'x' }), 'at least 8');

  console.log(failed ? `${failed} FAILED` : 'User-management checks passed.');
  process.exit(failed ? 1 : 0);
})();
