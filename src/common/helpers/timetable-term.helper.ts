import { PrismaService } from '../../prisma/prisma.service';
import { getActiveAcademicYear } from './attendance-calc.helper';

/**
 * MY1: a timetable belongs to an academic year and a semester. Slots of a batch are kept
 * (archived, archivedAt set) when the batch is promoted, so past timetables can still be viewed.
 * Every read of the live timetable must filter with LIVE_SLOTS.
 */
export const LIVE_SLOTS = { archivedAt: null } as const;

function semesterNumber(name?: string | null): number | null {
  const m = String(name || '').match(/\d+/);
  return m ? Number(m[0]) : null;
}

/** academicYear + semester to stamp on new slots, per section (the batch's current term). */
export async function slotTermFields(
  prisma: PrismaService | any,
  tenantId: string,
  sectionIds: Array<string | null | undefined>,
): Promise<Map<string, { academicYear: string | null; semester: number | null }>> {
  const ids = Array.from(new Set(sectionIds.filter(Boolean) as string[]));
  const active = await getActiveAcademicYear(prisma, tenantId, true);
  const sections = ids.length
    ? await prisma.section.findMany({
        where: { tenantId, id: { in: ids } },
        select: { id: true, cohort: { select: { semesterName: true } } },
      })
    : [];
  const out = new Map<string, { academicYear: string | null; semester: number | null }>();
  for (const s of sections) {
    out.set(s.id, { academicYear: active?.name ?? null, semester: semesterNumber(s.cohort?.semesterName) });
  }
  return out;
}
