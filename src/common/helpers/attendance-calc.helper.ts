import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export interface AttendanceRulesConfig {
  attendanceThresholdPct: number;
  attendanceBasis: 'SUBJECT' | 'OVERALL';
  condonationMinPct: number;
  onDutyCapPct: number;
  hallTicketOnShortage: 'BLOCK' | 'PROVISIONAL';
  /** Where the numbers come from: "College rule" or "Regulation <code>". */
  source?: string;
}

export interface SubjectAttendanceSummary {
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  classesHeld: number;
  presentBase: number;
  onDutyRaw: number;
  onDutyCredited: number;
  present: number;
  absent: number;
  percentage: number;
  shortage: boolean;
  condonable: boolean;
  condoned: boolean;
  condonationLapsed: boolean;
  /** Semester number of the subject (null if not set). */
  subjectSemester: number | null;
  /** True when the subject belongs to the student's current semester. */
  inCurrentSemester: boolean;
}

export interface StudentAttendanceSummary {
  studentId: string;
  academicYear: string | null;
  semester: string;
  setupIssue: 'NO_ACTIVE_ACADEMIC_YEAR' | null;
  rules: AttendanceRulesConfig;
  subjects: SubjectAttendanceSummary[];
  overall: {
    classesHeld: number;
    present: number;
    onDutyCredited: number;
    absent: number;
    percentage: number;
    shortage: boolean;
    condonable: boolean;
    condoned: boolean;
  };
}

export interface AttendanceQueryOptions {
  subjectId?: string;
  from?: Date;
  to?: Date;
  allowNoActiveYear?: boolean;
}

/**
 * Attendance rules for a student's regulation: the college rule (Campus Settings → acad_rules)
 * with the regulation's own minimum / condonation / on-duty cap where it sets them (MP1),
 * e.g. 80% for a B.Pharm regulation while B.Tech keeps the college 75%.
 */
export async function getAttendanceRules(
  prisma: PrismaService,
  tenantId: string,
  regulationId?: string | null,
): Promise<AttendanceRulesConfig> {
  const base = await getCollegeAttendanceRules(prisma, tenantId);
  if (!regulationId) return base;
  const reg = await prisma.regulation
    .findFirst({
      where: { id: regulationId, tenantId },
      select: { code: true, attendanceThresholdPct: true, condonationMinPct: true, onDutyCapPct: true },
    })
    .catch(() => null);
  return applyRegulationRules(base, reg);
}

function applyRegulationRules(base: AttendanceRulesConfig, reg: any): AttendanceRulesConfig {
  if (!reg) return base;
  const pick = (v: any, fallback: number) => {
    const n = v === null || v === undefined ? NaN : Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : fallback;
  };
  const hasOwn = [reg.attendanceThresholdPct, reg.condonationMinPct, reg.onDutyCapPct].some((v) => v !== null && v !== undefined);
  if (!hasOwn) return base;
  return {
    ...base,
    attendanceThresholdPct: pick(reg.attendanceThresholdPct, base.attendanceThresholdPct),
    condonationMinPct: pick(reg.condonationMinPct, base.condonationMinPct),
    onDutyCapPct: pick(reg.onDutyCapPct, base.onDutyCapPct),
    source: `Regulation ${reg.code}`,
  };
}

/** The college-wide rule (setting `acad_rules`). */
export async function getCollegeAttendanceRules(
  prisma: PrismaService,
  tenantId: string,
): Promise<AttendanceRulesConfig> {
  const record = await prisma.platformSetting
    .findUnique({ where: { key: `${tenantId}:acad_rules` } })
    .catch(() => null);
  const saved: any = record?.value && typeof record.value === 'object' ? record.value : {};
  const num = (v: any, fallback: number, min = 0, max = 100) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  };
  return {
    attendanceThresholdPct: num(saved.attendanceThresholdPct, 75, 1, 100),
    attendanceBasis: saved.attendanceBasis === 'OVERALL' ? 'OVERALL' : 'SUBJECT',
    condonationMinPct: num(saved.condonationMinPct, 65, 0, 100),
    onDutyCapPct: num(saved.onDutyCapPct, 10, 0, 100),
    hallTicketOnShortage: saved.hallTicketOnShortage === 'PROVISIONAL' ? 'PROVISIONAL' : 'BLOCK',
    source: 'College rule',
  };
}

/**
 * The college's current academic year.
 * Among years marked active, the one whose dates cover today wins; otherwise the
 * most recent one that has already started. A year that starts in the future is
 * never "current", so creating next year early does not switch anything.
 * Accepts the Prisma client or a transaction client.
 */
export async function getActiveAcademicYear(
  prisma: Pick<PrismaService, 'academicYear'>,
  tenantId: string,
  allowNoActiveYear = false,
): Promise<{ name: string; startDate: Date } | null> {
  const activeYears = await prisma.academicYear.findMany({
    where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
    orderBy: { startDate: 'desc' },
    select: { name: true, startDate: true, endDate: true },
  });
  const now = new Date();
  const covering = activeYears.find((y) => y.startDate <= now && y.endDate >= now);
  const started = activeYears.find((y) => y.startDate <= now);
  const chosen = covering || started || activeYears[0] || null;
  if (!chosen && !allowNoActiveYear) {
    throw new BadRequestException('Set an active academic year first.');
  }
  return chosen ? { name: chosen.name, startDate: chosen.startDate } : null;
}

export async function getStudentAcademicContext(
  prisma: PrismaService,
  tenantId: string,
  studentId: string,
): Promise<{ academicYear: string; semester: string; periodStart: Date }> {
  const [activeYear, student] = await Promise.all([
    getActiveAcademicYear(prisma, tenantId, false),
    prisma.studentProfile
      .findFirst({
        where: { id: studentId, tenantId },
        select: { currentSemester: true },
      })
      .catch(() => null),
  ]);
  return {
    academicYear: activeYear!.name,
    semester: String(student?.currentSemester || 1),
    periodStart: activeYear!.startDate,
  };
}

function emptyStudentSummary(
  studentId: string,
  academicYear: string | null,
  semester: string,
  rules: AttendanceRulesConfig,
  setupIssue: 'NO_ACTIVE_ACADEMIC_YEAR' | null = null,
): StudentAttendanceSummary {
  return {
    studentId,
    academicYear,
    semester,
    setupIssue,
    rules,
    subjects: [],
    overall: {
      classesHeld: 0,
      present: 0,
      onDutyCredited: 0,
      absent: 0,
      percentage: 0,
      shortage: false,
      condonable: false,
      condoned: false,
    },
  };
}

/**
 * Batch single-source attendance calculation for many students in O(1) queries
 * (rules + activeYear + students + periodAttendances + condonations).
 */
export async function getAttendanceForStudents(
  prisma: PrismaService,
  tenantId: string,
  studentIds: string[],
  options?: AttendanceQueryOptions,
): Promise<Map<string, StudentAttendanceSummary>> {
  const result = new Map<string, StudentAttendanceSummary>();
  const uniqueIds = Array.from(new Set(studentIds.filter(Boolean)));
  if (uniqueIds.length === 0) return result;

  const { subjectId, from, to, allowNoActiveYear = false } = options || {};

  const [collegeRules, activeYear, studentRows] = await Promise.all([
    getCollegeAttendanceRules(prisma, tenantId),
    getActiveAcademicYear(prisma, tenantId, allowNoActiveYear),
    prisma.studentProfile.findMany({
      where: { tenantId, id: { in: uniqueIds } },
      select: { id: true, currentSemester: true, cohort: { select: { regulationId: true } } },
    }),
  ]);

  const semesterByStudent = new Map<string, string>();
  for (const s of studentRows) {
    semesterByStudent.set(s.id, String(s.currentSemester || 1));
  }

  // Each student's rules come from their batch's regulation (falls back to the college rule).
  const regulationIds = Array.from(new Set(studentRows.map((s) => s.cohort?.regulationId).filter(Boolean) as string[]));
  const regulations = regulationIds.length
    ? await prisma.regulation.findMany({
        where: { tenantId, id: { in: regulationIds } },
        select: { id: true, code: true, attendanceThresholdPct: true, condonationMinPct: true, onDutyCapPct: true },
      })
    : [];
  const rulesByRegulation = new Map(regulations.map((r) => [r.id, applyRegulationRules(collegeRules, r)]));
  const rulesByStudent = new Map<string, AttendanceRulesConfig>();
  for (const s of studentRows) {
    const rid = s.cohort?.regulationId;
    rulesByStudent.set(s.id, (rid && rulesByRegulation.get(rid)) || collegeRules);
  }
  const rulesFor = (sid: string) => rulesByStudent.get(sid) || collegeRules;

  if (!activeYear) {
    for (const sid of uniqueIds) {
      result.set(
        sid,
        emptyStudentSummary(sid, null, semesterByStudent.get(sid) || '1', rulesFor(sid), 'NO_ACTIVE_ACADEMIC_YEAR'),
      );
    }
    return result;
  }

  const effectiveFrom = from ?? activeYear.startDate;
  const effectiveTo = to ?? new Date();
  const CHUNK_SIZE = 5000;

  type AggRow = {
    studentId: string;
    subjectId: string;
    status: string;
    n: number;
  };

  const aggRows: AggRow[] = [];
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    const chunkRows = subjectId
      ? await prisma.$queryRaw<AggRow[]>`
          SELECT pa."studentId"::text AS "studentId", cs."subjectId"::text AS "subjectId", UPPER(pa.status) AS status, COUNT(*)::int AS n
          FROM period_attendances pa
          JOIN class_sessions cs ON cs.id = pa."sessionId"
          WHERE pa."tenantId" = ${tenantId}::uuid
            AND pa."studentId" = ANY(${chunk}::uuid[])
            AND cs."sessionDate" BETWEEN ${effectiveFrom} AND ${effectiveTo}
            AND cs."subjectId" = ${subjectId}::uuid
          GROUP BY 1, 2, 3
        `
      : await prisma.$queryRaw<AggRow[]>`
          SELECT pa."studentId"::text AS "studentId", cs."subjectId"::text AS "subjectId", UPPER(pa.status) AS status, COUNT(*)::int AS n
          FROM period_attendances pa
          JOIN class_sessions cs ON cs.id = pa."sessionId"
          WHERE pa."tenantId" = ${tenantId}::uuid
            AND pa."studentId" = ANY(${chunk}::uuid[])
            AND cs."sessionDate" BETWEEN ${effectiveFrom} AND ${effectiveTo}
          GROUP BY 1, 2, 3
        `;
    aggRows.push(...chunkRows);
  }

  const distinctSubjectIds = Array.from(new Set(aggRows.map((r) => r.subjectId).filter(Boolean)));
  const [subjectRows, condonationRows] = await Promise.all([
    distinctSubjectIds.length > 0
      ? prisma.subject.findMany({
          where: { tenantId, id: { in: distinctSubjectIds } },
          select: { id: true, code: true, name: true, semester: true },
        })
      : Promise.resolve([]),
    prisma.attendanceCondonation.findMany({
      where: {
        tenantId,
        studentId: { in: uniqueIds },
        academicYear: activeYear.name,
        ...(subjectId ? { subjectId } : {}),
      },
      select: { studentId: true, subjectId: true, semester: true },
    }),
  ]);

  const subjectMeta = new Map<string, { code: string; name: string; semester: number | null }>();
  for (const sub of subjectRows) {
    subjectMeta.set(sub.id, {
      code: sub.code || '',
      name: sub.name || 'Subject',
      semester: typeof sub.semester === 'number' ? sub.semester : null,
    });
  }

  const condonedByStudent = new Map<string, Set<string>>();
  for (const c of condonationRows) {
    const stuSem = semesterByStudent.get(c.studentId) || '1';
    if (String(c.semester) !== stuSem) continue;
    let set = condonedByStudent.get(c.studentId);
    if (!set) {
      set = new Set<string>();
      condonedByStudent.set(c.studentId, set);
    }
    set.add(c.subjectId);
  }

  const bucketsByStudent = new Map<
    string,
    Map<
      string,
      {
        subjectId: string;
        subjectCode: string;
        subjectName: string;
        subjectSemester: number | null;
        classesHeld: number;
        presentBase: number;
        onDutyRaw: number;
        absent: number;
      }
    >
  >();

  for (const row of aggRows) {
    const subId = row.subjectId;
    if (!subId) continue;
    let stuMap = bucketsByStudent.get(row.studentId);
    if (!stuMap) {
      stuMap = new Map();
      bucketsByStudent.set(row.studentId, stuMap);
    }
    let bucket = stuMap.get(subId);
    if (!bucket) {
      const meta = subjectMeta.get(subId);
      bucket = {
        subjectId: subId,
        subjectCode: meta?.code || '',
        subjectName: meta?.name || 'Subject',
        subjectSemester: meta?.semester ?? null,
        classesHeld: 0,
        presentBase: 0,
        onDutyRaw: 0,
        absent: 0,
      };
      stuMap.set(subId, bucket);
    }
    const cnt = Number(row.n || 0);
    bucket.classesHeld += cnt;
    const st = String(row.status || '').toUpperCase();
    if (st === 'PRESENT' || st === 'LATE') {
      bucket.presentBase += cnt;
    } else if (st === 'ON_DUTY') {
      bucket.onDutyRaw += cnt;
    } else {
      bucket.absent += cnt;
    }
  }

  for (const sid of uniqueIds) {
    const rules = rulesFor(sid);
    const sem = semesterByStudent.get(sid) || '1';
    const stuMap = bucketsByStudent.get(sid);
    if (!stuMap || stuMap.size === 0) {
      result.set(sid, emptyStudentSummary(sid, activeYear.name, sem, rules, null));
      continue;
    }

    const condonedSet = condonedByStudent.get(sid) || new Set<string>();
    const subjects: SubjectAttendanceSummary[] = Array.from(stuMap.values()).map((b) => {
      const maxOd = (b.classesHeld * rules.onDutyCapPct) / 100;
      const onDutyCredited = Math.min(b.onDutyRaw, maxOd);
      const present = b.presentBase + onDutyCredited;
      const percentage = b.classesHeld > 0 ? Number(((present / b.classesHeld) * 100).toFixed(2)) : 0;
      const hasCondonation = condonedSet.has(b.subjectId);
      const condoned = hasCondonation && percentage >= rules.condonationMinPct;
      const condonationLapsed = hasCondonation && percentage < rules.condonationMinPct;
      const belowThreshold = b.classesHeld > 0 && percentage < rules.attendanceThresholdPct;
      const shortage = belowThreshold && !condoned;
      const condonable = belowThreshold && !condoned && percentage >= rules.condonationMinPct;
      return {
        subjectId: b.subjectId,
        subjectCode: b.subjectCode,
        subjectName: b.subjectName,
        classesHeld: b.classesHeld,
        presentBase: b.presentBase,
        onDutyRaw: b.onDutyRaw,
        onDutyCredited: Number(onDutyCredited.toFixed(2)),
        present: Number(present.toFixed(2)),
        absent: b.absent,
        percentage,
        shortage,
        condonable,
        condoned,
        condonationLapsed,
        subjectSemester: b.subjectSemester ?? null,
        inCurrentSemester: b.subjectSemester == null || String(b.subjectSemester) === String(sem),
      };
    });

    // The overall figure covers the current semester's subjects; earlier semesters of the
    // year stay visible subject by subject. If no subject carries the current semester
    // (semesters not set up), every subject counts.
    const currentSubjects = subjects.filter((x) => x.inCurrentSemester);
    const scope = currentSubjects.length > 0 ? currentSubjects : subjects;
    const totalHeld = scope.reduce((s, x) => s + x.classesHeld, 0);
    const totalPresent = scope.reduce((s, x) => s + x.present, 0);
    const totalOd = scope.reduce((s, x) => s + x.onDutyCredited, 0);
    const totalAbsent = scope.reduce((s, x) => s + x.absent, 0);
    const overallPct = totalHeld > 0 ? Number(((totalPresent / totalHeld) * 100).toFixed(2)) : 0;
    const overallBelow = totalHeld > 0 && overallPct < rules.attendanceThresholdPct;
    const allShortageCondoned = scope.length > 0 && scope.every((s) => !s.shortage);

    result.set(sid, {
      studentId: sid,
      academicYear: activeYear.name,
      semester: sem,
      setupIssue: null,
      rules,
      subjects,
      overall: {
        classesHeld: totalHeld,
        present: Number(totalPresent.toFixed(2)),
        onDutyCredited: Number(totalOd.toFixed(2)),
        absent: totalAbsent,
        percentage: overallPct,
        shortage:
          rules.attendanceBasis === 'OVERALL'
            ? overallBelow && !allShortageCondoned
            : scope.some((s) => s.shortage),
        condonable: overallBelow && overallPct >= rules.condonationMinPct && !allShortageCondoned,
        condoned: allShortageCondoned && overallBelow,
      },
    });
  }

  return result;
}

/**
 * Single source of truth for student attendance percentages, shortage, OD cap,
 * and condonation status — computed exclusively from ClassSession + PeriodAttendance.
 */
export function eligibilityFromAttendance(att: StudentAttendanceSummary): {
  status: 'ELIGIBLE' | 'CONDONATION_POSSIBLE' | 'DETAINED' | 'NO_DATA';
  reason: string;
  shortSubjects: { code: string; pct: number }[];
} {
  if (!att || !att.overall || att.overall.classesHeld === 0) {
    return { status: 'NO_DATA', reason: 'No sessions conducted yet', shortSubjects: [] };
  }
  const shortSubjects = (att.subjects || [])
    .filter((s) => s.shortage)
    .map((s) => ({ code: s.subjectCode, pct: s.percentage }));

  if (!att.overall.shortage) {
    const hasCondoned = att.overall.condoned || (att.subjects || []).some((s) => s.condoned);
    return {
      status: 'ELIGIBLE',
      reason: hasCondoned ? 'Eligible (Condonation granted)' : 'Hall Ticket & Exams Cleared',
      shortSubjects: [],
    };
  }

  const minCondonation = Number(att.rules?.condonationMinPct ?? 65);
  const isOverall = att.rules?.attendanceBasis === 'OVERALL';
  const condonable = isOverall
    ? att.overall.condonable || att.overall.percentage >= minCondonation
    : shortSubjects.length > 0 && shortSubjects.every((s) => s.pct >= minCondonation);

  if (condonable) {
    const detail = isOverall
      ? `${att.overall.percentage}%`
      : shortSubjects.map((s) => `${s.code} ${s.pct}%`).join(', ');
    return {
      status: 'CONDONATION_POSSIBLE',
      reason: `Condonation possible — ${detail}`,
      shortSubjects,
    };
  }

  const detail = isOverall
    ? `${att.overall.percentage}% (overall)`
    : `${shortSubjects.map((s) => `${s.code} ${s.pct}%`).join(', ')} (subject-wise)`;
  return {
    status: 'DETAINED',
    reason: `Detained — ${detail}`,
    shortSubjects,
  };
}

export async function getStudentAttendance(
  prisma: PrismaService,
  tenantId: string,
  studentId: string,
  options?: AttendanceQueryOptions,
): Promise<StudentAttendanceSummary> {
  const map = await getAttendanceForStudents(prisma, tenantId, [studentId], options);
  const entry = map.get(studentId);
  if (entry) return entry;
  const stu = await prisma.studentProfile
    .findFirst({ where: { id: studentId, tenantId }, select: { cohort: { select: { regulationId: true } } } })
    .catch(() => null);
  const rules = await getAttendanceRules(prisma, tenantId, stu?.cohort?.regulationId || null);
  return emptyStudentSummary(studentId, null, '1', rules, options?.allowNoActiveYear ? 'NO_ACTIVE_ACADEMIC_YEAR' : null);
}
