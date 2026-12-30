/**
 * One-off: move programs from the old seeded outcomes to the current templates.
 *
 *  1. Engineering programs that still have the pre-2025 NBA set (PO1–PO12) get the NBA SAR 2025
 *     set (PO1–PO11). Skipped, with a message, if any of the old POs has CO–PO mappings
 *     (those must be re-mapped by hand so no attainment data is lost).
 *  2. PSOs that the old templates seeded automatically (e.g. "Applied Innovation & Cloud Systems")
 *     are removed when they have no CO–PO mappings. PSOs the department wrote are never touched.
 *
 * Dry run by default (prints what it would do). To change data:
 *   npx ts-node scripts/update-outcomes-nba-2025.ts --apply
 */
import { PrismaClient } from '@prisma/client';
import {
  LEGACY_SEEDED_PSO_TITLES,
  resolveOutcomeTemplate,
} from '../src/modules/obe/obe.service';

const APPLY = process.argv.includes('--apply');

async function main() {
  const prisma = new PrismaClient();
  const report: any[] = [];
  try {
    const programs = await prisma.program.findMany({
      include: {
        department: true,
        programOutcomes: { include: { _count: { select: { mappings: true } } } },
      },
    });

    for (const prog of programs) {
      const label = `${prog.code} (tenant ${prog.tenantId})`;
      const isPso = (code: string) => code.toUpperCase().startsWith('PSO');
      const pos = prog.programOutcomes.filter((o) => !isPso(o.code));
      const psos = prog.programOutcomes.filter((o) => isPso(o.code));

      // 1. Old 12-PO engineering set -> NBA 2025 (11 POs)
      const resolved = await resolveOutcomeTemplate(prisma as any, prog as any);
      const isEngineering = resolved.type === 'ENGINEERING';
      const ENGINEERING_2025 = resolved.outcomes; // Super Admin's saved wording if any, else built-in
      const hasOldSet = pos.some((o) => o.code.toUpperCase() === 'PO12');
      if (isEngineering && hasOldSet) {
        const mapped = pos.filter((o) => o._count.mappings > 0);
        if (mapped.length > 0) {
          report.push({ program: label, action: 'SKIPPED_PO_UPDATE', reason: `CO–PO mappings on ${mapped.map((o) => o.code).join(', ')} — re-map by hand` });
        } else {
          report.push({ program: label, action: APPLY ? 'POS_REPLACED' : 'WOULD_REPLACE_POS', from: pos.length, to: ENGINEERING_2025.length });
          if (APPLY) {
            await prisma.$transaction([
              prisma.programOutcome.deleteMany({ where: { id: { in: pos.map((o) => o.id) } } }),
              prisma.programOutcome.createMany({
                data: ENGINEERING_2025.map((po) => ({
                  tenantId: prog.tenantId,
                  programId: prog.id,
                  code: po.code,
                  title: po.title,
                  description: po.description,
                })),
                skipDuplicates: true,
              }),
            ]);
          }
        }
      }

      // 2. Auto-seeded PSOs (unchanged title, no mappings) -> removed
      const seeded = psos.filter((o) => LEGACY_SEEDED_PSO_TITLES.includes(o.title));
      for (const pso of seeded) {
        if (pso._count.mappings > 0) {
          report.push({ program: label, action: 'KEPT_PSO', pso: pso.code, reason: 'has CO–PO mappings — review its wording by hand' });
          continue;
        }
        report.push({ program: label, action: APPLY ? 'PSO_REMOVED' : 'WOULD_REMOVE_PSO', pso: `${pso.code} ${pso.title}` });
        if (APPLY) await prisma.programOutcome.delete({ where: { id: pso.id } });
      }
    }

    console.log(JSON.stringify({ apply: APPLY, changes: report }, null, 2));
    if (!APPLY) console.log('Dry run only. Re-run with --apply to make these changes.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
