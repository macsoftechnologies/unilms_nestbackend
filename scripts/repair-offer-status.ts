import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const stuck = await prisma.application.findMany({
    where: { offerLetterSent: true, status: 'Approved' },
    select: { id: true, applicationNumber: true, fullName: true, tenantId: true },
  });

  if (stuck.length === 0) {
    console.log('No stuck applications found (offerLetterSent = true, status = Approved).');
    return;
  }

  for (const app of stuck) {
    await prisma.application.update({
      where: { id: app.id },
      data: { status: 'Offer Issued' },
    });
    console.log(`Repaired application ${app.id} (${app.applicationNumber} - ${app.fullName}) -> Offer Issued`);
  }

  console.log(`Total repaired: ${stuck.length}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
