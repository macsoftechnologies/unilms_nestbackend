/**
 * Subject result calculation per regulation (internal + external), used by results,
 * grade cards, SGPA / CGPA, backlogs and the NAD export.
 *
 * Industry defaults (AICTE / UGC autonomous colleges), each changeable per regulation:
 *  - Internal (CIE) 40 + External (SEE) 60 of 100
 *  - Internal = average of the internal tests (or best N, or weightage-based), scaled to the internal share
 *  - Pass = at least 35% in the external exam AND at least 40% overall (and the internal minimum, default 0)
 *  - Only REGULAR (end-semester) and SUPPLEMENTARY exams count towards results; mid-terms never do
 *  - Revaluation keeps the higher of the old and new marks
 */

export type InternalMethod = 'AVERAGE' | 'BEST_OF' | 'WEIGHTED';

export interface ResultRules {
  internalWeightPct: number; // 0..100; 0 = external only
  internalMethod: InternalMethod;
  internalBestOf: number;
  minExternalPct: number;
  minInternalPct: number;
  passPct: number; // overall
  revaluationRule: 'HIGHER' | 'REPLACE';
  revaluationWindowDays: number;
}

export const DEFAULT_RESULT_RULES: ResultRules = {
  internalWeightPct: 40,
  internalMethod: 'AVERAGE',
  internalBestOf: 2,
  minExternalPct: 35,
  minInternalPct: 0,
  passPct: 40,
  revaluationRule: 'HIGHER',
  revaluationWindowDays: 15,
};

const num = (v: any, d: number) => {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? d : n;
};

export function rulesFromRegulation(reg: any | null | undefined): ResultRules {
  if (!reg) return { ...DEFAULT_RESULT_RULES };
  const method = String(reg.internalMethod || DEFAULT_RESULT_RULES.internalMethod).toUpperCase();
  return {
    internalWeightPct: Math.min(100, Math.max(0, num(reg.internalWeightPct, DEFAULT_RESULT_RULES.internalWeightPct))),
    internalMethod: (['AVERAGE', 'BEST_OF', 'WEIGHTED'].includes(method) ? method : 'AVERAGE') as InternalMethod,
    internalBestOf: Math.max(1, num(reg.internalBestOf, DEFAULT_RESULT_RULES.internalBestOf)),
    minExternalPct: num(reg.minExternalPct, DEFAULT_RESULT_RULES.minExternalPct),
    minInternalPct: num(reg.minInternalPct, DEFAULT_RESULT_RULES.minInternalPct),
    passPct: num(reg.passPercentage, DEFAULT_RESULT_RULES.passPct),
    revaluationRule: String(reg.revaluationRule || 'HIGHER').toUpperCase() === 'REPLACE' ? 'REPLACE' : 'HIGHER',
    revaluationWindowDays: Math.max(0, num(reg.revaluationWindowDays, DEFAULT_RESULT_RULES.revaluationWindowDays)),
  };
}

/** End-semester (regular) and supplementary exams decide results; mid-terms and unit tests never do. */
export function isResultExam(examType: any): boolean {
  const t = String(examType || 'REGULAR').toUpperCase().replace(/[\s_-]+/g, '');
  if (/MID|INTERNAL|UNIT|CLASSTEST|PRE(FINAL|BOARD)?|MODEL|SESSIONAL/.test(t)) return false;
  return /REGULAR|SUPPLEMENT|ENDSEM|SEMESTER|FINAL|ANNUAL|TERMINAL|MAIN/.test(t);
}

export const isSupplementaryExam = (examType: any) => /SUPPLEMENT/i.test(String(examType || ''));

/** Internal percentage (0..100) from a student's internal assessments of one subject, or null when none. */
export function internalPctFrom(
  items: Array<{ score: number; maxMarks: number; weightage: number; kind: string }>,
  rules: ResultRules,
): number | null {
  const valid = items.filter((i) => Number(i.maxMarks) > 0);
  if (valid.length === 0) return null;
  const pct = (i: { score: number; maxMarks: number }) => Math.min(100, Math.max(0, (Number(i.score) / Number(i.maxMarks)) * 100));
  if (rules.internalMethod === 'WEIGHTED') {
    const totalW = valid.reduce((s, i) => s + (Number(i.weightage) > 0 ? Number(i.weightage) : 0), 0);
    if (totalW <= 0) return valid.reduce((s, i) => s + pct(i), 0) / valid.length;
    return valid.reduce((s, i) => s + pct(i) * (Number(i.weightage) > 0 ? Number(i.weightage) : 0), 0) / totalW;
  }
  // AVERAGE / BEST_OF use the internal tests; assignments are used only when there are no tests.
  const tests = valid.filter((i) => String(i.kind || 'INTERNAL').toUpperCase() !== 'ASSIGNMENT');
  const pool = (tests.length ? tests : valid).map(pct).sort((a, b) => b - a);
  const used = rules.internalMethod === 'BEST_OF' ? pool.slice(0, Math.min(rules.internalBestOf, pool.length)) : pool;
  return used.reduce((s, v) => s + v, 0) / used.length;
}

export interface SubjectResult {
  internalPct: number | null; // internal percentage before scaling
  internalMarks: number; // scaled to internal share
  externalMarks: number; // scaled to external share
  internalMax: number;
  externalMax: number;
  totalMarks: number; // out of 100
  totalPct: number;
  externalPct: number;
  passed: boolean;
  isAbsent: boolean;
  failReason: string | null;
  externalOnly: boolean; // true when no internal marks exist (or the regulation has no internal share)
}

export function computeSubjectResult(params: {
  rules: ResultRules;
  externalObtained: number;
  externalMax: number;
  isAbsent: boolean;
  internalPct: number | null;
}): SubjectResult {
  const { rules } = params;
  const externalPct = params.externalMax > 0 ? Math.min(100, Math.max(0, (Number(params.externalObtained) / params.externalMax) * 100)) : 0;
  const externalOnly = rules.internalWeightPct <= 0 || params.internalPct === null;
  const internalMax = externalOnly ? 0 : rules.internalWeightPct;
  const externalMax = 100 - internalMax;
  const internalMarks = externalOnly ? 0 : round2(((params.internalPct as number) / 100) * internalMax);
  const externalMarks = params.isAbsent ? 0 : round2((externalPct / 100) * externalMax);
  const totalMarks = round2(internalMarks + externalMarks);
  let failReason: string | null = null;
  if (params.isAbsent) failReason = 'Absent in the external exam';
  else if (!externalOnly && externalPct < rules.minExternalPct) failReason = `Below ${rules.minExternalPct}% in the external exam`;
  else if (!externalOnly && (params.internalPct as number) < rules.minInternalPct) failReason = `Below ${rules.minInternalPct}% in internals`;
  else if (totalMarks < rules.passPct) failReason = `Below ${rules.passPct}% overall`;
  return {
    internalPct: params.internalPct === null ? null : round2(params.internalPct),
    internalMarks,
    externalMarks,
    internalMax,
    externalMax,
    totalMarks,
    totalPct: totalMarks,
    externalPct: round2(externalPct),
    passed: failReason === null,
    isAbsent: Boolean(params.isAbsent),
    failReason,
    externalOnly,
  };
}

/** Marks after a revaluation, by the regulation's rule. */
export function revaluedMarks(oldMarks: number, newMarks: number, rule: ResultRules['revaluationRule']): number {
  return rule === 'REPLACE' ? newMarks : Math.max(oldMarks, newMarks);
}

export function round2(n: number) {
  return Math.round(Number(n || 0) * 100) / 100;
}

/**
 * Loads internal percentages for many students and subjects in one go.
 * Key: `${studentId}:${subjectId}`. Only the most recent academic year's internals of a subject are used
 * (a repeating student is judged on the new internals).
 */
export async function loadInternalPctMap(
  prisma: any,
  tenantId: string,
  studentIds: string[],
  subjectIds: string[],
  rulesFor: (studentId: string) => ResultRules,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!studentIds.length || !subjectIds.length) return out;
  const marks = await prisma.continuousAssessmentMark.findMany({
    where: {
      tenantId,
      studentId: { in: studentIds },
      assessment: {
        subjectId: { in: subjectIds },
        status: { notIn: ['DELETED', 'deleted', 'ARCHIVED', 'archived'] },
      },
    },
    select: {
      studentId: true,
      score: true,
      assessment: { select: { subjectId: true, maxMarks: true, weightage: true, kind: true, academicYear: true } },
    },
  });
  const groups = new Map<string, Array<{ score: number; maxMarks: number; weightage: number; kind: string; year: string }>>();
  for (const m of marks) {
    const key = `${m.studentId}:${m.assessment.subjectId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push({
      score: Number(m.score || 0),
      maxMarks: Number(m.assessment.maxMarks || 0),
      weightage: Number(m.assessment.weightage || 0),
      kind: String(m.assessment.kind || 'INTERNAL'),
      year: String(m.assessment.academicYear || ''),
    });
  }
  for (const [key, items] of groups) {
    const latestYear = items.reduce((y, i) => (i.year > y ? i.year : y), '');
    const pct = internalPctFrom(items.filter((i) => i.year === latestYear), rulesFor(key.split(':')[0]));
    if (pct !== null) out.set(key, pct);
  }
  return out;
}
