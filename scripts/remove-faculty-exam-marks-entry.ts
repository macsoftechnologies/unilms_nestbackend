import { PrismaClient } from '@prisma/client';
import { FACULTY_GROUP_NAME, HOD_GROUP_NAME } from '../src/common/constants/standard-access-groups';

async function main() {
  const prisma = new PrismaClient();
  try {
    const groups = await prisma.accessGroup.findMany({
      where: {
        name: { in: [FACULTY_GROUP_NAME, HOD_GROUP_NAME, 'Examinations Assistant'], mode: 'insensitive' },
      },
      select: { id: true, name: true, permissions: true },
    });

    let updatedCount = 0;
    for (const g of groups) {
      const lowerName = g.name.toLowerCase();
      const removeSet =
        lowerName === 'examinations assistant'
          ? new Set(['exam_ratify'])
          : new Set(['exam_marks_entry']);

      const current = Array.isArray(g.permissions) ? g.permissions : [];
      const filtered = current.filter((p) => !removeSet.has(p));
      if (filtered.length === current.length) continue;

      await prisma.accessGroup.update({
        where: { id: g.id },
        data: {
          permissions: filtered,
          permissionsCount: filtered.length,
        },
      });
      updatedCount += 1;
    }

    console.log(`Updated ${updatedCount} existing access group(s) (removed exam_marks_entry from Faculty/HOD and exam_ratify from Examinations Assistant).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
