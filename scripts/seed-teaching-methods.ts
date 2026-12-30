import { PrismaClient } from '@prisma/client';
import { seedTeachingMethodsForTenant } from '../src/modules/teaching-methods/teaching-methods.constants';

/**
 * One-time: gives every existing college the default teaching methods.
 * Skips colleges that already have methods (or were seeded before). Safe to run twice.
 * Colleges are also seeded automatically the first time anyone opens the methods list.
 */
async function main() {
  const prisma = new PrismaClient();
  try {
    const tenants = await prisma.tenant.findMany({ select: { id: true, code: true } });
    let seeded = 0;
    for (const t of tenants) {
      const n = await seedTeachingMethodsForTenant(prisma, t.id);
      if (n > 0) {
        seeded += 1;
        console.log(`  ${t.code}: ${n} default teaching methods added`);
      }
    }
    console.log(`Teaching methods: seeded ${seeded} of ${tenants.length} college(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
