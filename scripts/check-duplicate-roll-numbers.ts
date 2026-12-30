import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const rows: { tenantId: string; norm: string; cnt: bigint; names: string }[] = await prisma.$queryRaw`
    SELECT "tenantId",
           UPPER(TRIM("rollNumber")) AS norm,
           COUNT(*) AS cnt,
           STRING_AGG("firstName" || ' ' || COALESCE("lastName", '') || ' (' || "rollNumber" || ')', ', ') AS names
    FROM "student_profiles"
    WHERE "rollNumber" IS NOT NULL
    GROUP BY "tenantId", UPPER(TRIM("rollNumber"))
    HAVING COUNT(*) > 1
  `;

  if (rows.length === 0) {
    console.log('No duplicate (tenantId, UPPER(TRIM(rollNumber))) rows found.');
    return;
  }

  console.log(`Found ${rows.length} duplicate roll number group(s):`);
  for (const r of rows) {
    console.log(` - Tenant ${r.tenantId} | Roll "${r.norm}" (${r.cnt}x): ${r.names}`);
  }
  process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
