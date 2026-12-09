import { PrismaService } from '../../prisma/prisma.service';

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

export async function computeStudentCgpaAndBacklogs(
  prisma: PrismaService,
  tenantId: string,
  studentId: string,
): Promise<{
  cgpa: number;
  sgpaPending: boolean;
  totalCredits: number;
  activeBacklogs: number;
  setupIssues: string[];
  latestResults: Array<{
    subjectId: string;
    subjectCode: string;
    subjectName: string;
    credits: number;
    grade: string;
    gradePoint: number;
    marksObtained: number;
    maxMarks: number;
    isAbsent: boolean;
    examName: string;
  }>;
}> {
  const [marks, activeBacklogs, studentProfile] = await Promise.all([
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
            exam: { select: { id: true, title: true, semester: true, startDate: true, createdAt: true } },
            subject: { select: { id: true, code: true, name: true, credits: true } },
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
      select: { programId: true },
    }),
  ]);

  // Keep only the latest published result per subject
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

  let weightedPoints = 0;
  let totalCredits = 0;
  const setupIssues: string[] = [];
  const latestResults: Array<{
    subjectId: string;
    subjectCode: string;
    subjectName: string;
    credits: number;
    grade: string;
    gradePoint: number;
    marksObtained: number;
    maxMarks: number;
    isAbsent: boolean;
    examName: string;
  }> = [];

  for (const m of latestMarks) {
    const sub = m.schedule?.subject;
    const rawCredits = sub?.credits !== null && sub?.credits !== undefined ? Number(sub.credits) : 0;
    if (!sub || rawCredits <= 0) {
      const label = sub?.code || sub?.name || m.schedule?.subjectId || 'Unknown subject';
      setupIssues.push(`${label} has no credits`);
      continue;
    }

    const scale = scaleBySchedule.get(m.scheduleId) || null;
    const { grade, gradePoint } = gradePointsForMark(m, scale);
    weightedPoints += gradePoint * rawCredits;
    totalCredits += rawCredits;

    latestResults.push({
      subjectId: sub.id,
      subjectCode: sub.code,
      subjectName: sub.name,
      credits: rawCredits,
      grade,
      gradePoint,
      marksObtained: Number(m.marksObtained || 0),
      maxMarks: Number(m.maxMarks || 100),
      isAbsent: Boolean(m.isAbsent),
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

  const cgpa = totalCredits > 0 ? Math.round((weightedPoints / totalCredits) * 100) / 100 : 0;
  return { cgpa, sgpaPending, totalCredits, activeBacklogs, setupIssues, latestResults };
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
