import { PrismaClient } from '@prisma/client';
import { STANDARD_ACCESS_GROUPS } from '../src/common/constants/standard-access-groups';

/**
 * Permissions taken away from a standard group by a later decision. The sync removes them from
 * existing groups of that name (30/12/2026: the Principal became view-only for teaching methods and projects).
 */
const WITHDRAWN: Record<string, string[]> = {
  principal: ['acad_teaching_methods', 'acad_projects'],
};

async function main() {
  const prisma = new PrismaClient();
  try {
    const groupsByName = new Map(
      STANDARD_ACCESS_GROUPS.map((g) => [g.name.toLowerCase(), g]),
    );
    const existingGroups = await prisma.accessGroup.findMany({
      select: { id: true, tenantId: true, name: true, permissions: true, isAdminGroup: true },
    });

    let updatedCount = 0;
    for (const existing of existingGroups) {
      const def = groupsByName.get(existing.name.toLowerCase());
      if (!def || def.isAdminGroup) continue;
      const withdrawn = new Set(WITHDRAWN[existing.name.trim().toLowerCase()] || []);
      const all = Array.isArray(existing.permissions) ? existing.permissions : [];
      const current = all.filter((p) => !withdrawn.has(p));
      const currentSet = new Set(current);
      const missing = def.permissions.filter((p) => !currentSet.has(p));
      if (missing.length === 0 && current.length === all.length) continue;

      const merged = [...current, ...missing];
      await prisma.accessGroup.update({
        where: { id: existing.id },
        data: {
          permissions: merged,
          permissionsCount: merged.length,
        },
      });
      updatedCount += 1;
    }

    console.log(`Synced standard access groups: updated ${updatedCount} existing group(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
