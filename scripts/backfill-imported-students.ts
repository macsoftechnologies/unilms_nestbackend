import { PrismaClient } from '@prisma/client';

async function main() {
  const prisma = new PrismaClient();
  try {
    const statusRes = await prisma.studentProfile.updateMany({
      where: { status: 'active' },
      data: { status: 'Active' },
    });

    const studentsMissingUserRoll = await prisma.studentProfile.findMany({
      where: {
        userId: { not: null },
        user: { rollNumber: null },
      },
      select: { userId: true, rollNumber: true },
    });

    let userUpdated = 0;
    for (const s of studentsMissingUserRoll) {
      if (!s.userId || !s.rollNumber) continue;
      await prisma.user.update({
        where: { id: s.userId },
        data: { rollNumber: s.rollNumber },
      });
      userUpdated += 1;
    }

    console.log(
      `Backfill complete: normalized ${statusRes.count} student status(es) to 'Active', updated ${userUpdated} user rollNumber(s).`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
