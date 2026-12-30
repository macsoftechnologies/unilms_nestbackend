import { PrismaService } from '../../prisma/prisma.service';

/**
 * Degree catalogue (Super Admin → Settings → Master Data → Degree Catalogue).
 * A college creating a program picks Department → Degree → Branch; level, duration, term type,
 * accreditation type (and so the standard POs) come from the chosen degree.
 * Saved in the platform setting `degree_catalog`; until the Super Admin saves one, these defaults apply.
 * Editing an entry affects only programs created afterwards (each program keeps its own copied values).
 */
export type TermType = 'SEMESTER' | 'ANNUAL';

export interface DegreeEntry {
  code: string; // BTECH
  name: string; // B.Tech
  fullName: string; // Bachelor of Technology
  level: string; // one of the degree_streams codes: UG | Degree | PG | PharmD | Diploma
  durationYears: number;
  termType: TermType;
  accreditationType: string; // ENGINEERING | MANAGEMENT | PHARMACY | COMPUTER_APPLICATIONS | ARCHITECTURE | GENERAL
  hasBranches: boolean; // B.Tech has branches (CSE, ECE…); MBA / Pharm.D usually not
  active: boolean;
}

export const DEFAULT_DEGREE_CATALOG: DegreeEntry[] = [
  { code: 'BTECH', name: 'B.Tech', fullName: 'Bachelor of Technology', level: 'UG', durationYears: 4, termType: 'SEMESTER', accreditationType: 'ENGINEERING', hasBranches: true, active: true },
  { code: 'BE', name: 'B.E.', fullName: 'Bachelor of Engineering', level: 'UG', durationYears: 4, termType: 'SEMESTER', accreditationType: 'ENGINEERING', hasBranches: true, active: true },
  { code: 'MTECH', name: 'M.Tech', fullName: 'Master of Technology', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'ENGINEERING', hasBranches: true, active: true },
  { code: 'ME', name: 'M.E.', fullName: 'Master of Engineering', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'ENGINEERING', hasBranches: true, active: true },
  { code: 'DIPENG', name: 'Diploma (Engg.)', fullName: 'Diploma in Engineering', level: 'Diploma', durationYears: 3, termType: 'SEMESTER', accreditationType: 'ENGINEERING', hasBranches: true, active: true },
  { code: 'MBA', name: 'MBA', fullName: 'Master of Business Administration', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'MANAGEMENT', hasBranches: false, active: true },
  { code: 'PGDM', name: 'PGDM', fullName: 'Post Graduate Diploma in Management', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'MANAGEMENT', hasBranches: false, active: true },
  { code: 'BBA', name: 'BBA', fullName: 'Bachelor of Business Administration', level: 'Degree', durationYears: 3, termType: 'SEMESTER', accreditationType: 'GENERAL', hasBranches: false, active: true },
  { code: 'BPHARM', name: 'B.Pharm', fullName: 'Bachelor of Pharmacy', level: 'UG', durationYears: 4, termType: 'SEMESTER', accreditationType: 'PHARMACY', hasBranches: false, active: true },
  { code: 'MPHARM', name: 'M.Pharm', fullName: 'Master of Pharmacy', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'PHARMACY', hasBranches: true, active: true },
  { code: 'PHARMD', name: 'Pharm.D', fullName: 'Doctor of Pharmacy', level: 'PharmD', durationYears: 6, termType: 'ANNUAL', accreditationType: 'PHARMACY', hasBranches: false, active: true },
  { code: 'DPHARM', name: 'D.Pharm', fullName: 'Diploma in Pharmacy', level: 'Diploma', durationYears: 2, termType: 'ANNUAL', accreditationType: 'PHARMACY', hasBranches: false, active: true },
  { code: 'MCA', name: 'MCA', fullName: 'Master of Computer Applications', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'COMPUTER_APPLICATIONS', hasBranches: false, active: true },
  { code: 'BCA', name: 'BCA', fullName: 'Bachelor of Computer Applications', level: 'Degree', durationYears: 3, termType: 'SEMESTER', accreditationType: 'GENERAL', hasBranches: false, active: true },
  { code: 'BARCH', name: 'B.Arch', fullName: 'Bachelor of Architecture', level: 'UG', durationYears: 5, termType: 'SEMESTER', accreditationType: 'ARCHITECTURE', hasBranches: false, active: true },
  { code: 'BSC', name: 'B.Sc', fullName: 'Bachelor of Science', level: 'Degree', durationYears: 3, termType: 'SEMESTER', accreditationType: 'GENERAL', hasBranches: true, active: true },
  { code: 'MSC', name: 'M.Sc', fullName: 'Master of Science', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'GENERAL', hasBranches: true, active: true },
  { code: 'BCOM', name: 'B.Com', fullName: 'Bachelor of Commerce', level: 'Degree', durationYears: 3, termType: 'SEMESTER', accreditationType: 'GENERAL', hasBranches: false, active: true },
  { code: 'MCOM', name: 'M.Com', fullName: 'Master of Commerce', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'GENERAL', hasBranches: false, active: true },
  { code: 'BA', name: 'B.A.', fullName: 'Bachelor of Arts', level: 'Degree', durationYears: 3, termType: 'SEMESTER', accreditationType: 'GENERAL', hasBranches: true, active: true },
  { code: 'MA', name: 'M.A.', fullName: 'Master of Arts', level: 'PG', durationYears: 2, termType: 'SEMESTER', accreditationType: 'GENERAL', hasBranches: true, active: true },
];

export const DEGREE_CATALOG_SETTING_KEY = 'degree_catalog';
const ACCREDITATION = ['ENGINEERING', 'MANAGEMENT', 'PHARMACY', 'COMPUTER_APPLICATIONS', 'ARCHITECTURE', 'GENERAL'];

/** Clean and check one list (used when saving and when reading). Throws a readable message on bad rows. */
export function validateDegreeCatalog(input: any, strict = true): DegreeEntry[] {
  const rows: any[] = Array.isArray(input) ? input : [];
  const seen = new Set<string>();
  const out: DegreeEntry[] = [];
  rows.forEach((r, i) => {
    const code = String(r?.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const name = String(r?.name || '').trim();
    const fail = (msg: string) => {
      if (strict) throw new Error(`Row ${i + 1}${code ? ` (${code})` : ''}: ${msg}`);
    };
    if (!code) return fail('code is required.');
    if (seen.has(code)) return fail('code is listed twice.');
    if (!name) return fail('name is required.');
    const durationYears = Number(r?.durationYears);
    if (!Number.isInteger(durationYears) || durationYears < 1 || durationYears > 7) return fail('duration must be 1 to 7 years.');
    const termType: TermType = String(r?.termType || '').toUpperCase() === 'ANNUAL' ? 'ANNUAL' : 'SEMESTER';
    const accreditationType = String(r?.accreditationType || '').toUpperCase();
    if (!ACCREDITATION.includes(accreditationType)) return fail('accreditation type is not valid.');
    const level = String(r?.level || '').trim();
    if (!level) return fail('level is required.');
    seen.add(code);
    out.push({
      code,
      name,
      fullName: String(r?.fullName || name).trim(),
      level,
      durationYears,
      termType,
      accreditationType,
      hasBranches: Boolean(r?.hasBranches),
      active: r?.active === undefined ? true : Boolean(r.active),
    });
  });
  return out;
}

/** The catalogue in use: the Super Admin's saved list, else the defaults. */
export async function getDegreeCatalog(prisma: PrismaService | any): Promise<DegreeEntry[]> {
  const row = await prisma.platformSetting.findUnique({ where: { key: DEGREE_CATALOG_SETTING_KEY } }).catch(() => null);
  const saved = validateDegreeCatalog(row?.value, false);
  return saved.length ? saved : DEFAULT_DEGREE_CATALOG;
}

export function findDegree(catalog: DegreeEntry[], code?: string | null): DegreeEntry | null {
  const c = String(code || '').trim().toUpperCase();
  return c ? catalog.find((d) => d.code === c) || null : null;
}

/** Suggested program code: BTECH-CSE (branch degrees) or MBA (degrees without branches). */
export function suggestProgramCode(degree: DegreeEntry, departmentCode?: string | null): string {
  const dept = String(departmentCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return degree.hasBranches && dept ? `${degree.code}-${dept}` : degree.code;
}

/** Best catalogue match for an existing program (used by "Link to catalogue" and the link script). */
export function guessDegreeForProgram(
  catalog: DegreeEntry[],
  program: { code?: string | null; name?: string | null; durationYears?: number | null; termType?: string | null },
): DegreeEntry | null {
  const text = ` ${program.code || ''} ${program.name || ''} `.toUpperCase().replace(/[.\s_-]+/g, ' ');
  const compact = text.replace(/\s+/g, '');
  const candidates = catalog.filter((d) => {
    const code = d.code;
    const nameCompact = d.name.toUpperCase().replace(/[^A-Z]/g, '');
    return compact.startsWith(code) || compact.includes(nameCompact) || new RegExp(`\\b${code}\\b`).test(text);
  });
  if (candidates.length === 0) return null;
  // Prefer the longest code (MTECH over ME, MPHARM over ...), then matching duration / term.
  candidates.sort((a, b) => {
    const da = Number(a.durationYears === Number(program.durationYears)) + Number(a.termType === String(program.termType || 'SEMESTER').toUpperCase());
    const db = Number(b.durationYears === Number(program.durationYears)) + Number(b.termType === String(program.termType || 'SEMESTER').toUpperCase());
    return db - da || b.code.length - a.code.length;
  });
  return candidates[0];
}

/**
 * Degrees a college may offer (Super Admin → Organizations → Create / Edit → Offered degrees).
 * Stored per college as `${tenantId}:offered_degrees` = { mode: 'ALL' | 'SELECTED', codes: string[], allowOther: boolean }.
 * No setting (older colleges) = every active catalogue degree, and "Other" allowed.
 */
export interface DegreeOffer { mode: 'ALL' | 'SELECTED'; codes: string[]; allowOther: boolean }
export const offeredDegreesKey = (tenantId: string) => `${tenantId}:offered_degrees`;

export function normaliseDegreeOffer(input: any): DegreeOffer {
  const v = input && typeof input === 'object' && !Array.isArray(input) && input.value && typeof input.value === 'object' ? input.value : input;
  const mode = String(v?.mode || 'ALL').toUpperCase() === 'SELECTED' ? 'SELECTED' : 'ALL';
  const codes = Array.isArray(v?.codes)
    ? Array.from(new Set((v.codes as any[]).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean)))
    : [];
  return { mode, codes, allowOther: v?.allowOther === undefined ? true : Boolean(v.allowOther) };
}

export async function getTenantDegreeOffer(prisma: PrismaService | any, tenantId: string): Promise<DegreeOffer> {
  const row = await prisma.platformSetting.findUnique({ where: { key: offeredDegreesKey(tenantId) } }).catch(() => null);
  return normaliseDegreeOffer(row?.value);
}

/** Active catalogue degrees this college may use. */
export async function getTenantDegreeCatalog(prisma: PrismaService | any, tenantId: string): Promise<DegreeEntry[]> {
  const [catalog, offer] = await Promise.all([getDegreeCatalog(prisma), getTenantDegreeOffer(prisma, tenantId)]);
  const active = catalog.filter((d) => d.active);
  return offer.mode === 'SELECTED' ? active.filter((d) => offer.codes.includes(d.code)) : active;
}
