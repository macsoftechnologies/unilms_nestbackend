/**
 * One-off repair (G1): before 15/12/2026, saving College Details copied the college contact
 * email over tenant.adminEmail (the main administrator's login email). That made the real
 * administrator lose the "primary admin" status.
 *
 * For each institution whose adminEmail no longer matches an active CAMPUS_ADMIN account,
 * set it back to the email of the oldest active CAMPUS_ADMIN account.
 *
 * Dry run by default. To change data:  npx ts-node scripts/repair-admin-email.ts --apply
 */
import { PrismaClient } from '@prisma/client';

const APPLY = process.argv.includes('--apply');

async function main() {
  const prisma = new PrismaClient();
  const changes: any[] = [];
  try {
    const tenants = await prisma.tenant.findMany({ select: { id: true, code: true, adminEmail: true } });
    for (const t of tenants) {
      const current = String(t.adminEmail || '').trim().toLowerCase();
      const admins = await prisma.user.findMany({
        where: { tenantId: t.id, role: 'CAMPUS_ADMIN' as any, status: 'active' },
        orderBy: { createdAt: 'asc' },
        select: { email: true },
      });
      if (admins.length === 0) {
        changes.push({ tenant: t.code, action: 'NO_ACTIVE_ADMIN', adminEmail: t.adminEmail });
        continue;
      }
      if (admins.some((a) => String(a.email || '').trim().toLowerCase() === current)) continue;
      const restore = String(admins[0].email || '').trim().toLowerCase();
      changes.push({ tenant: t.code, action: APPLY ? 'RESTORED' : 'WOULD_RESTORE', from: t.adminEmail, to: restore });
      if (APPLY) await prisma.tenant.update({ where: { id: t.id }, data: { adminEmail: restore } });
    }
    console.log(JSON.stringify({ apply: APPLY, changes }, null, 2));
    if (!APPLY) console.log('Dry run only. Re-run with --apply to make these changes.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
