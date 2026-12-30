import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const conflicts: string[] = [];
  let inserted = 0;

  // 1. Allocations with isClassTeacher = true
  const ctAllocations = await prisma.facultySubjectAllocation.findMany({
    where: { isClassTeacher: true, sectionId: { not: null } },
    orderBy: { createdAt: 'desc' },
    include: {
      staff: { select: { id: true, firstName: true, lastName: true } },
      section: { include: { cohort: { select: { name: true } } } },
    },
  });

  for (const a of ctAllocations) {
    if (!a.sectionId) continue;
    const open = await prisma.sectionClassTeacher.findFirst({
      where: { sectionId: a.sectionId, toDate: null },
      include: { staff: { select: { firstName: true, lastName: true } } },
    });
    if (open) {
      if (open.staffId !== a.staffId) {
        conflicts.push(
          `Section ${a.section?.cohort?.name || ''} ${a.section?.name || a.sectionId}: kept ${open.staff.firstName} ${open.staff.lastName || ''}, skipped ${a.staff.firstName} ${a.staff.lastName || ''}`,
        );
      }
      continue;
    }
    await prisma.sectionClassTeacher.create({
      data: {
        tenantId: a.tenantId,
        sectionId: a.sectionId,
        staffId: a.staffId,
        assignedBy: 'migrate-class-teachers',
      },
    });
    inserted++;
  }

  // 2. PlatformSetting user_class_teacher:<userId> (strict full "Batch • Section" match only)
  const settings = await prisma.platformSetting.findMany({
    where: { key: { contains: 'user_class_teacher:' } },
  });

  for (const s of settings) {
    const parts = s.key.split('user_class_teacher:');
    const userId = parts[1];
    if (!userId) continue;
    const staff = await prisma.staffProfile.findFirst({
      where: { userId },
      select: { id: true, tenantId: true, firstName: true, lastName: true },
    });
    if (!staff) continue;

    let labels: string[] = [];
    try {
      const parsed = typeof s.value === 'string' ? JSON.parse(s.value) : s.value;
      if (Array.isArray(parsed)) labels = parsed.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
    } catch {
      labels = [];
    }
    if (labels.length === 0) continue;

    const sections = await prisma.section.findMany({
      where: { tenantId: staff.tenantId },
      include: { cohort: { select: { name: true } } },
    });
    for (const sec of sections) {
      const fullLabel = `${String(sec.cohort?.name || '').trim().toLowerCase()} • ${String(sec.name || '').trim().toLowerCase()}`;
      if (!labels.includes(fullLabel)) continue;

      const open = await prisma.sectionClassTeacher.findFirst({
        where: { sectionId: sec.id, toDate: null },
        include: { staff: { select: { firstName: true, lastName: true } } },
      });
      if (open) {
        if (open.staffId !== staff.id) {
          conflicts.push(
            `Section ${fullLabel}: kept ${open.staff.firstName} ${open.staff.lastName || ''}, skipped ${staff.firstName} ${staff.lastName || ''}`,
          );
        }
        continue;
      }
      await prisma.sectionClassTeacher.create({
        data: {
          tenantId: staff.tenantId,
          sectionId: sec.id,
          staffId: staff.id,
          assignedBy: 'migrate-class-teachers',
        },
      });
      inserted++;
    }
  }

  console.log(`Inserted ${inserted} open section_class_teachers row(s).`);
  if (conflicts.length > 0) {
    console.log('Conflicts (kept latest, admin should review):');
    conflicts.forEach((c) => console.log(' -', c));
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
