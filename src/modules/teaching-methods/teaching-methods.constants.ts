/**
 * Teaching methods every college starts with (spec: Student-centric teaching methods, Phase 1).
 * Codes are stored on classes and lesson plans, so a method stays readable after it is renamed or hidden.
 */
export const TEACHING_METHOD_CATEGORIES = ['LECTURE', 'PARTICIPATIVE', 'EXPERIENTIAL', 'PROBLEM_SOLVING'] as const;

export interface DefaultTeachingMethod {
  code: string;
  name: string;
  category: (typeof TEACHING_METHOD_CATEGORIES)[number];
  isStudentCentric: boolean;
}

export const DEFAULT_TEACHING_METHODS: DefaultTeachingMethod[] = [
  { code: 'LECTURE', name: 'Lecture', category: 'LECTURE', isStudentCentric: false },
  { code: 'ICT', name: 'ICT-enabled lecture', category: 'LECTURE', isStudentCentric: false },
  { code: 'GROUP', name: 'Group learning / discussion', category: 'PARTICIPATIVE', isStudentCentric: true },
  { code: 'PEER', name: 'Peer teaching', category: 'PARTICIPATIVE', isStudentCentric: true },
  { code: 'SELF', name: 'Self study (flipped class)', category: 'PARTICIPATIVE', isStudentCentric: true },
  { code: 'PBL', name: 'Problem-based learning', category: 'PROBLEM_SOLVING', isStudentCentric: true },
  { code: 'PROJECT', name: 'Project-based learning', category: 'EXPERIENTIAL', isStudentCentric: true },
  { code: 'CASE', name: 'Case study', category: 'PROBLEM_SOLVING', isStudentCentric: true },
  { code: 'SEMINAR', name: 'Seminar / presentation', category: 'PARTICIPATIVE', isStudentCentric: true },
  { code: 'ROLEPLAY', name: 'Role play', category: 'EXPERIENTIAL', isStudentCentric: true },
  { code: 'FIELD', name: 'Field visit / experiential', category: 'EXPERIENTIAL', isStudentCentric: true },
  { code: 'QUIZ', name: 'Quiz / game-based', category: 'PARTICIPATIVE', isStudentCentric: true },
];

/** The method used when a teacher does not pick one (pre-selected on the attendance form). */
export const DEFAULT_METHOD_CODE = 'LECTURE';
export const PEER_METHOD_CODE = 'PEER';

/** A teacher may change the method on their own class for this many days. HOD and admin: any time. */
export const TEACHING_EDIT_WINDOW_DAYS = 7;
export const MAX_EVIDENCE_FILES = 3;
export const MAX_ACTIVITY_NOTE = 1000;

/** Permissions (see permission-catalog.ts). */
export const PERM_TEACHING_METHODS = 'acad_teaching_methods';
export const PERM_TEACHING_REPORT = 'acad_teaching_report';
export const REPORT_PERMISSIONS = [PERM_TEACHING_REPORT, 'mis_compliance_naac', 'iqac_manage'];

/** Seeds the default list for one college once. Safe to call again: skips colleges that already have methods. */
export async function seedTeachingMethodsForTenant(prisma: any, tenantId: string): Promise<number> {
  if (!tenantId) return 0;
  const markerKey = `${tenantId}:teaching_methods_seeded`;
  const marker = await prisma.platformSetting.findUnique({ where: { key: markerKey } }).catch(() => null);
  if (marker) return 0;
  const existing = await prisma.teachingMethod.count({ where: { tenantId } });
  let created = 0;
  if (existing === 0) {
    const res = await prisma.teachingMethod.createMany({
      data: DEFAULT_TEACHING_METHODS.map((m, i) => ({ tenantId, ...m, sortOrder: i + 1, isActive: true })),
      skipDuplicates: true,
    });
    created = res?.count ?? 0;
  }
  await prisma.platformSetting
    .upsert({
      where: { key: markerKey },
      update: { value: { seededAt: new Date().toISOString() } },
      create: { key: markerKey, value: { seededAt: new Date().toISOString() } },
    })
    .catch(() => null);
  return created;
}
