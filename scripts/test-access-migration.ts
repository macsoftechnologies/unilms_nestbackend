/**
 * Runs AccessService's one-time data migration against an in-memory fake database.
 * Run: npx ts-node --transpile-only scripts/test-access-migration.ts
 */
import { AccessService } from '../src/common/access/access.service';

let idSeq = 0;
const db: any = {
  tenants: [{ id: 't1', adminEmail: 'admin@ait.edu' }],
  users: [
    { id: 'admin', tenantId: 't1', role: 'CAMPUS_ADMIN', email: 'admin@ait.edu', designation: 'Principal' },
    { id: 'lib', tenantId: 't1', role: 'CAMPUS_ADMIN', email: 'lib@ait.edu', designation: 'Librarian' },
    { id: 'it', tenantId: 't1', role: 'CAMPUS_ADMIN', email: 'it@ait.edu', designation: 'Clerk' },
    { id: 'vp', tenantId: 't1', role: 'CAMPUS_ADMIN', email: 'vp@ait.edu', designation: 'Vice Principal' },
    { id: 'fac', tenantId: 't1', role: 'FACULTY', email: 'f@ait.edu', designation: 'Asst Prof' },
    { id: 'stu', tenantId: 't1', role: 'STUDENT', email: 's@ait.edu', designation: null },
  ],
  groups: [
    { id: 'g-it', tenantId: 't1', name: 'IT Systems & User Security Desk', permissions: ['sys_users', 'sys_access_groups'], isSystem: true, isAdminGroup: false },
    { id: 'g-custom', tenantId: 't1', name: 'Exam Cell Lead', permissions: ['exam_schedule', 'bogus'], isSystem: false, isAdminGroup: false },
  ],
  settings: [
    { key: 't1:user_access_group:it', value: ['IT Systems & User Security Desk'] },
    { key: 't1:user_access_group:vp', value: ['College Administrator'] },
    { key: 't1:user_access_group:fac', value: ['Faculty / Teaching Staff', 'Exam Cell Lead'] },
    { key: 't1:user_class_teacher:fac', value: ['CSE-A'] },
  ],
  members: [] as any[],
};

const match = (row: any, where: any): boolean =>
  Object.entries(where || {}).every(([k, v]: [string, any]) => {
    if (v && typeof v === 'object' && 'startsWith' in v) return String(row[k]).startsWith(v.startsWith);
    if (v && typeof v === 'object' && 'in' in v) return v.in.includes(row[k]);
    return row[k] === v;
  });

const prisma: any = {
  platformSetting: {
    findUnique: async ({ where }: any) => db.settings.find((s: any) => s.key === where.key) || null,
    findMany: async ({ where }: any) => db.settings.filter((s: any) => match(s, where)),
    deleteMany: async ({ where }: any) => { db.settings = db.settings.filter((s: any) => !match(s, where)); return {}; },
    create: async ({ data }: any) => { db.settings.push(data); return data; },
  },
  tenant: { findMany: async () => db.tenants },
  accessGroup: {
    findMany: async ({ where }: any = {}) => db.groups.filter((g: any) => match(g, where)),
    findFirst: async ({ where }: any) => db.groups.find((g: any) => match(g, where)) || null,
    create: async ({ data }: any) => { const g = { id: `g${++idSeq}`, ...data }; db.groups.push(g); return g; },
    update: async ({ where, data }: any) => { const g = db.groups.find((x: any) => x.id === where.id); Object.assign(g, data); return g; },
    updateMany: async ({ where, data }: any) => { db.groups.filter((g: any) => match(g, where)).forEach((g: any) => Object.assign(g, data)); return {}; },
  },
  user: {
    findMany: async ({ where }: any) => db.users.filter((u: any) => match(u, where)),
    update: async ({ where, data }: any) => { const u = db.users.find((x: any) => x.id === where.id); Object.assign(u, data); return u; },
  },
  userAccessGroup: {
    createMany: async ({ data }: any) => {
      let count = 0;
      for (const d of data) {
        if (!db.members.some((m: any) => m.userId === d.userId && m.groupId === d.groupId)) { db.members.push(d); count++; }
      }
      return { count };
    },
  },
};

(async () => {
  const svc = new AccessService(prisma);
  await svc.onModuleInit();
  await svc.onModuleInit(); // second start must do nothing

  const nameOf = (id: string) => db.groups.find((g: any) => g.id === id)?.name;
  const groupsOf = (uid: string) => db.members.filter((m: any) => m.userId === uid).map((m: any) => nameOf(m.groupId)).sort();
  const roleOf = (uid: string) => db.users.find((u: any) => u.id === uid).role;
  const g = (name: string) => db.groups.find((x: any) => x.name === name);

  const checks: [string, boolean][] = [
    ['14 standard groups + 1 custom exist', db.groups.length === 15],
    ['primary admin keeps CAMPUS_ADMIN, no guessed group', roleOf('admin') === 'CAMPUS_ADMIN' && groupsOf('admin').length === 0],
    ['librarian (no groups) -> STAFF', roleOf('lib') === 'STAFF'],
    ['librarian gets Librarian group from job title', groupsOf('lib').join() === 'Librarian / Library Assistant'],
    ['IT desk -> STAFF with IT group', roleOf('it') === 'STAFF' && groupsOf('it').join() === 'IT Systems & User Security Desk'],
    ['old "College Administrator" -> admin group, stays CAMPUS_ADMIN', roleOf('vp') === 'CAMPUS_ADMIN' && groupsOf('vp').includes('Admin / College Administrator')],
    ['faculty keeps groups + Class Teacher', groupsOf('fac').join('|') === 'Class Teacher|Exam Cell Lead|Faculty / Teaching Staff'],
    ['students get no groups', groupsOf('stu').length === 0],
    ['IT group keeps old ticks and gains audit logs', ['sys_users', 'sys_access_groups', 'sys_audit_logs'].every((p) => g('IT Systems & User Security Desk').permissions.includes(p))],
    ['Librarian group has library permissions', g('Librarian / Library Assistant').permissions.includes('lib_circulation')],
    ['unknown permission dropped from custom group', g('Exam Cell Lead').permissions.join() === 'exam_schedule'],
    ['admin group flagged', g('Admin / College Administrator').isAdminGroup === true],
    ['old membership settings removed', !db.settings.some((s: any) => s.key.includes(':user_access_group:'))],
    ['class-teacher sections kept', db.settings.some((s: any) => s.key === 't1:user_class_teacher:fac')],
    ['marker written once', db.settings.filter((s: any) => s.key === 'system:rbac_v2_migrated').length === 1],
  ];
  let failed = 0;
  for (const [label, ok] of checks) { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); }
  if (failed) { console.log(JSON.stringify({ users: db.users, members: db.members.map((m: any) => [m.userId, nameOf(m.groupId)]) }, null, 1)); }
  console.log(failed ? `${failed} FAILED` : 'Migration checks passed.');
  process.exit(failed ? 1 : 0);
})();
