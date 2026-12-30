/**
 * One-off, optional: link existing programs (created before the degree catalogue) to their
 * catalogue degree. Only clear matches are linked: the guessed degree must have the same
 * duration, term type and accreditation type as the program. Nothing else is changed —
 * not the code, name, POs, batches or fees.
 *
 * Dry run by default. To change data:  npx ts-node scripts/link-programs-to-catalog.ts --apply
 */
import { PrismaClient } from '@prisma/client';
import { getDegreeCatalog, guessDegreeForProgram } from '../src/common/constants/degree-catalog';

const APPLY = process.argv.includes('--apply');

async function main() {
  const prisma = new PrismaClient();
  const report: any[] = [];
  try {
    const catalog = await getDegreeCatalog(prisma as any);
    const programs = await prisma.program.findMany({ where: { degreeCode: null } });
    for (const p of programs) {
      const degree = guessDegreeForProgram(catalog, p);
      if (!degree) {
        report.push({ tenant: p.tenantId, program: p.code, action: 'NO_MATCH' });
        continue;
      }
      const diffs: string[] = [];
      if (Number(p.durationYears) !== degree.durationYears) diffs.push(`duration ${p.durationYears}≠${degree.durationYears}`);
      if (String(p.termType || 'SEMESTER').toUpperCase() !== degree.termType) diffs.push(`term ${p.termType}≠${degree.termType}`);
      if (String(p.accreditationType || 'ENGINEERING') !== degree.accreditationType) diffs.push(`accreditation ${p.accreditationType}≠${degree.accreditationType}`);
      if (diffs.length) {
        report.push({ tenant: p.tenantId, program: p.code, guess: degree.code, action: 'SKIPPED', reason: diffs.join('; ') });
        continue;
      }
      report.push({ tenant: p.tenantId, program: p.code, degree: degree.code, action: APPLY ? 'LINKED' : 'WOULD_LINK' });
      if (APPLY) await prisma.program.update({ where: { id: p.id }, data: { degreeCode: degree.code } });
    }
    console.log(JSON.stringify({ apply: APPLY, programs: report }, null, 2));
    if (!APPLY) console.log('Dry run only. Re-run with --apply to link the WOULD_LINK programs.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
