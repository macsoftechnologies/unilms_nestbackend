import { PrismaService } from '../../prisma/prisma.service';
import { computeSubjectResult, isResultExam, isSupplementaryExam, loadInternalPctMap, rulesFromRegulation } from './result-calc.helper';

// Standard AICTE/UGC 10-point grading scale
const AICTE_GRADE_POINT_MAP: Record<string, number> = {
  O: 10,
  'A+': 9,
  A: 8,
  'B+': 7,
  B: 6,
  C: 5,
  P: 4,
  D: 4,
  F: 0,
  AB: 0,
  ABSENT: 0,
  FAIL: 0,
};

const PG_4_GRADE_POINT_MAP: Record<string, number> = {
  A: 4.0,
  'B+': 3.5,
  B: 3.0,
  C: 2.0,
  F: 0,
  AB: 0,
};

interface GradingScaleBand {
  grade: string;
  minPct: number;
  gradePoint?: number;
}

interface GradingScaleConfig {
  key?: string;
  bands?: GradingScaleBand[];
}

export function gradePointsForMark(
  mark: {
    grade?: string | null;
    isAbsent?: boolean;
    marksObtained?: any;
    maxMarks?: any;
  },
  scale?: GradingScaleConfig | null,
): { grade: string; gradePoint: number } {
  if (mark.isAbsent) return { grade: 'AB', gradePoint: 0 };

  const max = Number(mark.maxMarks || 100);
  const obt = Number(mark.marksObtained || 0);
  const pct = max > 0 ? (obt / max) * 100 : 0;
  const rawGrade = String(mark.grade || '').trim().toUpperCase();

  if (scale && Array.isArray(scale.bands) && scale.bands.length > 0) {
    const sorted = [...scale.bands].sort((a, b) => Number(b.minPct) - Number(a.minPct));
    const matchedBand =
      (rawGrade ? sorted.find((b) => String(b.grade || '').trim().toUpperCase() === rawGrade) : null) ||
      sorted.find((b) => pct >= Number(b.minPct));

    if (matchedBand) {
      const bandGrade = String(matchedBand.grade || '').trim().toUpperCase();
      if (matchedBand.gradePoint !== undefined && matchedBand.gradePoint !== null) {
        return { grade: bandGrade, gradePoint: Number(matchedBand.gradePoint) };
      }
      if (scale.key === 'POSTGRADUATE_4' && bandGrade in PG_4_GRADE_POINT_MAP) {
        return { grade: bandGrade, gradePoint: PG_4_GRADE_POINT_MAP[bandGrade] };
      }
      if (bandGrade in AICTE_GRADE_POINT_MAP) {
        return { grade: bandGrade, gradePoint: AICTE_GRADE_POINT_MAP[bandGrade] };
      }
    }
  }

  if (rawGrade && rawGrade in AICTE_GRADE_POINT_MAP) {
    return { grade: rawGrade, gradePoint: AICTE_GRADE_POINT_MAP[rawGrade] };
  }

  if (pct >= 90) return { grade: 'O', gradePoint: 10 };
  if (pct >= 80) return { grade: 'A+', gradePoint: 9 };
  if (pct >= 70) return { grade: 'A', gradePoint: 8 };
  if (pct >= 60) return { grade: 'B+', gradePoint: 7 };
  if (pct >= 50) return { grade: 'B', gradePoint: 6 };
  if (pct >= 40) return { grade: 'C', gradePoint: 5 };
  return { grade: 'F', gradePoint: 0 };
}

export interface SubjectResultRow {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  credits: number;
  semester: number;
  grade: string;
  gradePoint: number;
  marksObtained: number; // external marks as entered
  maxMarks: number; // external maximum as entered
  internalMarks: number; // scaled to the internal share
  internalMax: number;
  externalMarks: number; // scaled to the external share
  externalMax: number;
  totalMarks: number; // out of 100
  passed: boolean;
  failReason: string | null;
  isAbsent: boolean;
  externalOnly: boolean; // no internal marks used
  isSupplementary: boolean;
  examId: string;
  examName: string;
}

export interface SemesterSummary {
  semester: number;
  sgpa: number;
  credits: number;
  earnedCredits: number;
  passedAll: boolean;
}

/**
 * Results, SGPA and CGPA of one student from PUBLISHED regular / supplementary exams only
 * (mid-terms never count). Each subject uses its latest attempt (a supplementary pass replaces
 * the failed regular attempt). Final marks = internal + external by the batch's regulation
 * (see result-calc.helper). SGPA = credit-weighted grade points of one semester;
 * CGPA = the same over all semesters; failed subjects count with 0 points.
 */
export async function computeStudentCgpaAndBacklogs(
  prisma: PrismaService,
  tenantId: string,
  studentId: string,
): Promise<{
  cgpa: number;
  sgpa: number;
  sgpaPending: boolean;
  totalCredits: number;
  earnedCredits: number;
  activeBacklogs: number;
  setupIssues: string[];
  semesters: SemesterSummary[];
  latestResults: SubjectResultRow[];
}> {
  const [allMarks, activeBacklogs, studentProfile, openMalpractice] = await Promise.all([
    prisma.examMark.findMany({
      where: {
        tenantId,
        studentId,
        schedule: {
          exam: {
            resultsPublished: true,
          },
        },
      },
      include: {
        schedule: {
          include: {
            exam: { select: { id: true, title: true, semester: true, startDate: true, createdAt: true, examType: true } },
            subject: { select: { id: true, code: true, name: true, credits: true, semester: true } },
          },
        },
      },
    }),
    prisma.examBacklog.count({
      where: {
        tenantId,
        studentId,
        status: { notIn: ['Cleared', 'CLEARED', 'cleared'] },
      },
    }),
    prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: { programId: true, cohort: { select: { regulation: true } } },
    }),
    (prisma as any).malpracticeCase?.findMany
      ? (prisma as any).malpracticeCase.findMany({
          where: { tenantId, studentId, status: { in: ['REPORTED', 'UNDER_REVIEW'] } },
          select: { scheduleId: true },
        })
      : Promise.resolve([]),
  ]);
  const withheldScheduleIds = new Set<string>((openMalpractice || []).map((x: any) => x.scheduleId));

  // Only end-semester (regular) and supplementary exams decide results.
  const marks = allMarks.filter((m) => isResultExam((m.schedule?.exam as any)?.examType));

  // Keep only the latest attempt per subject
  const latestBySubject = new Map<string, (typeof marks)[number]>();
  for (const m of marks) {
    const subId = m.schedule?.subjectId;
    if (!subId) continue;
    const prev = latestBySubject.get(subId);
    const mTime = new Date(
      m.schedule?.exam?.startDate || m.schedule?.exam?.createdAt || m.updatedAt || m.createdAt,
    ).getTime();
    const prevTime = prev
      ? new Date(
          prev.schedule?.exam?.startDate ||
            prev.schedule?.exam?.createdAt ||
            prev.updatedAt ||
            prev.createdAt,
        ).getTime()
      : -1;
    if (!prev || mTime >= prevTime) {
      latestBySubject.set(subId, m);
    }
  }

  const latestMarks = Array.from(latestBySubject.values());
  const scheduleIds = Array.from(new Set(latestMarks.map((m) => m.scheduleId).filter(Boolean)));
  const scaleBySchedule = new Map<string, GradingScaleConfig>();

  if (scheduleIds.length > 0) {
    const dbScales = await prisma.gradingScale.findMany({
      where: { tenantId, scheduleId: { in: scheduleIds } },
      select: { scheduleId: true, name: true, regulationCode: true, bandsJson: true },
    });
    for (const gs of dbScales) {
      if (gs.scheduleId && Array.isArray(gs.bandsJson)) {
        scaleBySchedule.set(gs.scheduleId, {
          key: gs.regulationCode || gs.name,
          bands: gs.bandsJson as unknown as GradingScaleBand[],
        });
      }
    }

    const missingScheduleIds = scheduleIds.filter((id) => !scaleBySchedule.has(id));
    if (missingScheduleIds.length > 0) {
      const scaleKeys = missingScheduleIds.map((id) => `unilms_grading_scale_${id}`);
      const scaleSettings = await prisma.platformSetting.findMany({
        where: { key: { in: scaleKeys } },
        select: { key: true, value: true },
      });
      for (const s of scaleSettings) {
        const schedId = s.key.replace('unilms_grading_scale_', '');
        const val = typeof s.value === 'string' ? JSON.parse(s.value) : s.value;
        if (val && typeof val === 'object') {
          scaleBySchedule.set(schedId, val as GradingScaleConfig);
        }
      }
    }
  }

  const rules = rulesFromRegulation((studentProfile as any)?.cohort?.regulation);
  const internalMap = await loadInternalPctMap(
    prisma,
    tenantId,
    [studentId],
    latestMarks.map((m) => m.schedule?.subjectId).filter(Boolean) as string[],
    () => rules,
  );

  let weightedPoints = 0;
  let totalCredits = 0;
  let earnedCredits = 0;
  const setupIssues: string[] = [];
  const latestResults: SubjectResultRow[] = [];
  const perSem = new Map<number, { points: number; credits: number; earned: number; passedAll: boolean }>();

  for (const m of latestMarks) {
    const sub = m.schedule?.subject as any;
    const rawCredits = sub?.credits !== null && sub?.credits !== undefined ? Number(sub.credits) : 0;
    if (!sub || rawCredits <= 0) {
      const label = sub?.code || sub?.name || m.schedule?.subjectId || 'Unknown subject';
      setupIssues.push(`${label} has no credits`);
      continue;
    }

    const isWithheld = withheldScheduleIds.has(m.scheduleId);
    const res = computeSubjectResult({
      rules,
      externalObtained: Number(m.marksObtained || 0),
      externalMax: Number(m.maxMarks || 100),
      isAbsent: Boolean(m.isAbsent),
      internalPct: internalMap.has(`${studentId}:${sub.id}`) ? internalMap.get(`${studentId}:${sub.id}`)! : null,
    });
    let grade: string;
    let gradePoint: number;
    if (isWithheld) {
      grade = 'RW';
      gradePoint = 0;
    } else if (res.isAbsent) {
      grade = 'AB';
      gradePoint = 0;
    } else if (!res.passed) {
      grade = 'F';
      gradePoint = 0;
    } else {
      const scale = scaleBySchedule.get(m.scheduleId) || null;
      const g = gradePointsForMark({ marksObtained: res.totalMarks, maxMarks: 100, isAbsent: false, grade: null }, scale);
      grade = g.grade;
      gradePoint = g.gradePoint;
      if (gradePoint <= 0) {
        // Passed by the regulation's rule but below every band: lowest pass grade.
        grade = 'P';
        gradePoint = 4;
      }
    }

    const semester = Number((m.schedule?.exam as any)?.semester || sub.semester || 0) || 0;
    if (!isWithheld) {
      weightedPoints += gradePoint * rawCredits;
      totalCredits += rawCredits;
      if (res.passed) earnedCredits += rawCredits;
    }
    const ps = perSem.get(semester) || { points: 0, credits: 0, earned: 0, passedAll: true };
    if (!isWithheld) {
      ps.points += gradePoint * rawCredits;
      ps.credits += rawCredits;
      if (res.passed) ps.earned += rawCredits;
      else ps.passedAll = false;
    } else {
      ps.passedAll = false;
    }
    perSem.set(semester, ps);

    latestResults.push({
      subjectId: sub.id,
      subjectCode: sub.code,
      subjectName: sub.name,
      credits: rawCredits,
      semester,
      grade,
      gradePoint,
      marksObtained: isWithheld ? 0 : Number(m.marksObtained || 0),
      maxMarks: Number(m.maxMarks || 100),
      internalMarks: isWithheld ? 0 : res.internalMarks,
      internalMax: res.internalMax,
      externalMarks: isWithheld ? 0 : res.externalMarks,
      externalMax: res.externalMax,
      totalMarks: isWithheld ? 0 : res.totalMarks,
      passed: isWithheld ? false : res.passed,
      failReason: isWithheld ? 'Result withheld pending malpractice review' : res.failReason,
      isAbsent: res.isAbsent,
      externalOnly: res.externalOnly,
      isSupplementary: isSupplementaryExam((m.schedule?.exam as any)?.examType),
      examId: m.schedule?.exam?.id || '',
      examName: m.schedule?.exam?.title || 'Published Examination',
    });
  }

  let sgpaPending = false;
  const publishedExamIds = Array.from(new Set(latestMarks.map((m) => m.schedule?.exam?.id).filter(Boolean) as string[]));
  if (publishedExamIds.length > 0 && studentProfile?.programId) {
    const scheduledSubjects = await prisma.examSchedule.findMany({
      where: {
        tenantId,
        examId: { in: publishedExamIds },
        subject: { programId: studentProfile.programId },
      },
      select: { subjectId: true },
    });
    const gradedSubjectIds = new Set(latestMarks.map((m) => m.schedule?.subjectId).filter(Boolean));
    if (scheduledSubjects.some((s) => !gradedSubjectIds.has(s.subjectId))) {
      sgpaPending = true;
    }
  }

  const semesters: SemesterSummary[] = Array.from(perSem.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([semester, v]) => ({
      semester,
      sgpa: v.credits > 0 ? Math.round((v.points / v.credits) * 100) / 100 : 0,
      credits: v.credits,
      earnedCredits: v.earned,
      passedAll: v.passedAll,
    }));
  latestResults.sort((a, b) => a.semester - b.semester || a.subjectCode.localeCompare(b.subjectCode));
  const cgpa = totalCredits > 0 ? Math.round((weightedPoints / totalCredits) * 100) / 100 : 0;
  const sgpa = semesters.length ? semesters[semesters.length - 1].sgpa : 0;
  return { cgpa, sgpa, sgpaPending, totalCredits, earnedCredits, activeBacklogs, setupIssues, semesters, latestResults };
}

export function evaluateDriveEligibility(params: {
  student: { programId?: string | null; cohortId?: string | null };
  cgpa: number;
  activeBacklogs: number;
  drive: {
    requiredCgpa: any;
    maxBacklogs: number;
    deadlineDate?: Date | string | null;
    status?: string | null;
  };
  eligibilities: Array<{ programId?: string | null; cohortId?: string | null }>;
  oneOfferEnabled: boolean;
  hasAcceptedOffer: boolean;
  now?: Date;
}): { eligible: boolean; reasons: string[]; reasonSummary: string } {
  const reasons: string[] = [];
  const now = params.now || new Date();

  if (params.drive.deadlineDate) {
    const d = new Date(params.drive.deadlineDate);
    // End of day in IST (23:59:59.999 IST = UTC+5:30)
    const istOffsetMs = 330 * 60 * 1000;
    const deadlineEndIst =
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999) - istOffsetMs;
    if (now.getTime() > deadlineEndIst) {
      reasons.push('Application deadline has passed');
    }
  }

  if (params.oneOfferEnabled && params.hasAcceptedOffer) {
    reasons.push('Blocked by campus one-offer policy (already accepted an offer)');
  }

  if (params.eligibilities && params.eligibilities.length > 0) {
    const matches = params.eligibilities.some(
      (e) =>
        (!e.programId || e.programId === params.student.programId) &&
        (!e.cohortId || e.cohortId === params.student.cohortId),
    );
    if (!matches) {
      reasons.push('Program or batch is not eligible for this drive');
    }
  }

  const reqCgpa = Number(params.drive.requiredCgpa ?? 0);
  if (params.cgpa < reqCgpa) {
    reasons.push(`CGPA ${params.cgpa.toFixed(2)} is below required ${reqCgpa.toFixed(1)}`);
  }

  const maxBacklogs = Number(params.drive.maxBacklogs ?? 0);
  if (params.activeBacklogs > maxBacklogs) {
    reasons.push(`${params.activeBacklogs} active backlog(s) exceed maximum allowed (${maxBacklogs})`);
  }

  return {
    eligible: reasons.length === 0,
    reasons,
    reasonSummary: reasons.length === 0 ? 'Eligible' : reasons.join('; '),
  };
}
