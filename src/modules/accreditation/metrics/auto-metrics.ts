import { PrismaService } from '../../../prisma/prisma.service';

export interface AutoMetricResult {
  /** null = not enough data; `note` then says why (the dashboard shows the note, never a fake 0 / 100). */
  value: number | string | null;
  unit?: string;
  note?: string;
  table: Array<Record<string, any>>;
}

type AutoCalculator = (prisma: PrismaService, tenantId: string, academicYear: string) => Promise<AutoMetricResult>;

function parseAcademicYearBounds(academicYear?: string) {
  const m = /^(\d{4})/.exec(String(academicYear || '').trim());
  const startYear = m ? parseInt(m[1], 10) : new Date().getFullYear();
  const endYear = startYear + 1;
  return {
    startYear,
    endYear,
    startDate: new Date(Date.UTC(startYear, 5, 1)), // June 1 of startYear
    endDate: new Date(Date.UTC(endYear, 4, 31, 23, 59, 59)), // May 31 of endYear
  };
}

/** The college's own dates for the year when it exists, else 1 June – 31 May. */
async function yearBounds(prisma: PrismaService, tenantId: string, academicYear: string) {
  const fallback = parseAcademicYearBounds(academicYear);
  const ay = await prisma.academicYear.findFirst({ where: { tenantId, name: academicYear } }).catch(() => null);
  return ay ? { ...fallback, startDate: ay.startDate, endDate: ay.endDate } : fallback;
}

const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);
const nameOf = (s: any) => `${s?.firstName || ''} ${s?.lastName || ''}`.trim();
const GENERAL_CATEGORY = /^(GEN|GENERAL|OC|OPEN|UR|UNRESERVED)$/i;

/** First-year admissions of the year: the "Enrolled" history row written at enrolment (lateral entries excluded). */
async function admittedInYear(prisma: PrismaService, tenantId: string, academicYear: string) {
  const rows = await prisma.studentSemesterHistory.findMany({
    where: { tenantId, academicYear, result: 'Enrolled', semester: 1 },
    select: {
      studentId: true,
      student: { select: { id: true, rollNumber: true, firstName: true, lastName: true, email: true, programId: true, program: { select: { code: true } } } },
    },
  });
  const byId = new Map<string, any>();
  for (const r of rows) if (r.student) byId.set(r.studentId, r.student);
  return Array.from(byId.values());
}

/** Final semester numbers of a program (last two semesters, or the last year for annual programs). */
function finalTerms(program: { durationYears?: number | null; termType?: string | null }): number[] {
  const years = Math.max(1, Number(program?.durationYears || 4));
  if (String(program?.termType || '').toUpperCase() === 'ANNUAL') return [years];
  return [years * 2 - 1, years * 2];
}

/**
 * Final-year students who sat the REGULAR exams of the year, with whether they passed every paper.
 * Uses only exams whose results are published. Passed = no paper absent or graded F / AB.
 */
async function finalYearResults(prisma: PrismaService, tenantId: string, academicYear: string) {
  const marks = await prisma.examMark.findMany({
    where: { tenantId, schedule: { exam: { academicYear, examType: 'REGULAR', resultsPublished: true } } },
    select: {
      studentId: true,
      isAbsent: true,
      grade: true,
      schedule: { select: { exam: { select: { semester: true } } } },
      student: {
        select: {
          id: true, rollNumber: true, firstName: true, lastName: true, programId: true,
          program: { select: { code: true, durationYears: true, termType: true } },
        },
      },
    },
  });
  const byStudent = new Map<string, { student: any; passed: boolean }>();
  for (const m of marks) {
    const prog = m.student?.program;
    if (!prog) continue;
    if (!finalTerms(prog).includes(Number(m.schedule?.exam?.semester || 0))) continue;
    const failed = m.isAbsent || ['F', 'AB', 'FAIL'].includes(String(m.grade || '').toUpperCase());
    const cur = byStudent.get(m.studentId) || { student: m.student, passed: true };
    if (failed) cur.passed = false;
    byStudent.set(m.studentId, cur);
  }
  return Array.from(byStudent.values());
}

const CALCULATORS: Record<string, AutoCalculator> = {
  async enrolment_vs_intake(prisma, tenantId, academicYear) {
    const [intakes, admitted] = await Promise.all([
      prisma.programIntake.findMany({
        where: { tenantId, academicYear },
        include: { program: { select: { id: true, code: true } } },
      }),
      admittedInYear(prisma, tenantId, academicYear),
    ]);
    const admittedByProgram = new Map<string, number>();
    for (const s of admitted) if (s.programId) admittedByProgram.set(s.programId, (admittedByProgram.get(s.programId) || 0) + 1);
    const programsWithAdmissions = await prisma.program.findMany({
      where: { tenantId, id: { in: Array.from(admittedByProgram.keys()) } },
      select: { id: true, code: true },
    });
    const intakeByProgram = new Map(intakes.map((i) => [i.programId, i]));
    const missing = programsWithAdmissions.filter((p) => !intakeByProgram.has(p.id)).map((p) => p.code);
    if (intakes.length === 0) {
      return {
        value: null,
        unit: '%',
        note: `Not enough data: sanctioned intake for ${academicYear} is not entered (Academics → Programs → Sanctioned intake).`,
        table: [],
      };
    }
    let totalIntake = 0;
    let totalAdmitted = 0;
    const table = intakes.map((i) => {
      const adm = admittedByProgram.get(i.programId) || 0;
      totalIntake += i.sanctionedIntake;
      totalAdmitted += adm;
      return { recordId: i.id, program: i.program?.code || '—', sanctionedIntake: i.sanctionedIntake, admittedFirstYear: adm, pct: pct(adm, i.sanctionedIntake) };
    });
    return {
      value: pct(totalAdmitted, totalIntake),
      unit: '%',
      note: missing.length ? `Sanctioned intake missing for ${missing.join(', ')} (their admissions are not counted).` : undefined,
      table,
    };
  },

  async reserved_category_admissions(prisma, tenantId, academicYear) {
    const { startDate, endDate } = await yearBounds(prisma, tenantId, academicYear);
    const [categories, intakes, apps] = await Promise.all([
      prisma.admissionCategory.findMany({ where: { tenantId, status: { equals: 'active', mode: 'insensitive' } } }),
      prisma.programIntake.findMany({ where: { tenantId, academicYear } }),
      prisma.application.findMany({
        where: { tenantId, status: { in: ['Enrolled', 'ENROLLED', 'enrolled'] }, createdAt: { gte: startDate, lte: endDate } },
        select: { id: true, applicationNumber: true, fullName: true, admissionCategory: true },
      }),
    ]);
    const reservedCats = categories.filter((c) => !GENERAL_CATEGORY.test(String(c.code || '').trim()) && !GENERAL_CATEGORY.test(String(c.name || '').trim()));
    const totalIntake = intakes.reduce((s, i) => s + i.sanctionedIntake, 0);
    if (reservedCats.length === 0) {
      return { value: null, unit: '%', note: 'Not enough data: no reserved categories with quota % (Admissions → Categories).', table: [] };
    }
    if (totalIntake === 0) {
      return { value: null, unit: '%', note: `Not enough data: sanctioned intake for ${academicYear} is not entered.`, table: [] };
    }
    let earmarked = 0;
    let filled = 0;
    const table = reservedCats.map((c) => {
      const seats = Math.round((Number(c.quotaPercentage || 0) * totalIntake) / 100);
      const key = [String(c.code || '').trim().toUpperCase(), String(c.name || '').trim().toUpperCase()];
      const got = apps.filter((a) => key.includes(String(a.admissionCategory || '').trim().toUpperCase())).length;
      earmarked += seats;
      filled += got;
      return { recordId: c.id, category: c.name, quotaPct: Number(c.quotaPercentage || 0), seatsEarmarked: seats, seatsFilled: got };
    });
    if (earmarked === 0) {
      return { value: null, unit: '%', note: 'Not enough data: reserved categories have 0% quota.', table };
    }
    return { value: pct(filled, earmarked), unit: '%', table };
  },

  async student_teacher_ratio(prisma, tenantId, academicYear) {
    const { endDate } = await yearBounds(prisma, tenantId, academicYear);
    const [historyRows, activeYear, teachers] = await Promise.all([
      prisma.studentSemesterHistory.findMany({ where: { tenantId, academicYear }, select: { studentId: true } }),
      prisma.academicYear.findFirst({ where: { tenantId, name: academicYear, status: { equals: 'active', mode: 'insensitive' } }, select: { id: true } }),
      prisma.staffProfile.findMany({
        where: {
          tenantId,
          status: 'active',
          staffType: { equals: 'Teaching', mode: 'insensitive' },
          OR: [{ joiningDate: null }, { joiningDate: { lte: endDate } }],
        },
        select: { id: true, employeeCode: true, firstName: true, lastName: true, designation: true },
      }),
    ]);
    const students = new Set(historyRows.map((r) => r.studentId));
    if (activeYear) {
      // The current year: students studying now have no history row until they are promoted.
      const current = await prisma.studentProfile.findMany({ where: { tenantId, status: { equals: 'Active', mode: 'insensitive' } }, select: { id: true } });
      for (const s of current) students.add(s.id);
    }
    if (teachers.length === 0) return { value: null, unit: 'Ratio', note: 'Not enough data: no full-time teaching staff recorded.', table: [] };
    const ratio = Math.round((students.size / teachers.length) * 10) / 10;
    return {
      value: `${ratio}:1`,
      unit: 'Ratio',
      note: `${students.size} students, ${teachers.length} full-time teachers.`,
      table: teachers.map((t) => ({ recordId: t.id, employeeCode: t.employeeCode, name: nameOf(t), designation: t.designation })),
    };
  },

  async faculty_phd_count(prisma, tenantId, academicYear) {
    const { endDate } = parseAcademicYearBounds(academicYear);
    const staff = await prisma.staffProfile.findMany({
      where: {
        tenantId,
        status: 'active',
        AND: [
          { OR: [{ joiningDate: null }, { joiningDate: { lte: endDate } }] },
          {
            OR: [
              { highestQualification: { contains: 'Ph', mode: 'insensitive' } },
              { qualification: { contains: 'Ph', mode: 'insensitive' } },
            ],
          },
        ],
      },
      select: { id: true, employeeCode: true, firstName: true, lastName: true, highestQualification: true, qualification: true },
    });
    return {
      value: staff.length,
      unit: 'Faculty',
      table: staff.map((s) => ({
        recordId: s.id,
        employeeCode: s.employeeCode,
        name: `${s.firstName} ${s.lastName || ''}`.trim(),
        qualification: s.highestQualification || s.qualification || 'Ph.D.',
      })),
    };
  },

  async pass_percentage(prisma, tenantId, academicYear) {
    const results = await finalYearResults(prisma, tenantId, academicYear);
    if (results.length === 0) {
      return { value: null, unit: '%', note: `Not enough data: no published final-year regular exam results for ${academicYear}.`, table: [] };
    }
    const byProgram = new Map<string, { appeared: number; passed: number }>();
    for (const r of results) {
      const code = r.student?.program?.code || '—';
      const cur = byProgram.get(code) || { appeared: 0, passed: 0 };
      cur.appeared += 1;
      if (r.passed) cur.passed += 1;
      byProgram.set(code, cur);
    }
    const passed = results.filter((r) => r.passed).length;
    return {
      value: pct(passed, results.length),
      unit: '%',
      note: `${passed} of ${results.length} final-year students passed every paper.`,
      table: Array.from(byProgram.entries()).map(([program, v]) => ({
        recordId: program, program, appeared: v.appeared, passed: v.passed, passPct: pct(v.passed, v.appeared),
      })),
    };
  },

  async result_declaration_days(prisma, tenantId, academicYear) {
    const exams = await prisma.exam.findMany({
      where: { tenantId, academicYear, examType: 'REGULAR', endDate: { not: null } },
      select: { id: true, title: true, endDate: true, resultsPublished: true, resultsPublishedAt: true },
    });
    const published = exams.filter((e) => e.resultsPublished && e.resultsPublishedAt && e.endDate);
    const pending = exams.filter((e) => !(e.resultsPublished && e.resultsPublishedAt)).map((e) => e.title);
    if (published.length === 0) {
      return { value: null, unit: 'Days', note: `Not enough data: no regular exam of ${academicYear} has published results.`, table: [] };
    }
    const table = published.map((e) => {
      const days = Math.max(0, Math.round((new Date(e.resultsPublishedAt as Date).getTime() - new Date(e.endDate as Date).getTime()) / 86400000));
      return { recordId: e.id, exam: e.title, days };
    });
    const avg = Math.round((table.reduce((s, r) => s + r.days, 0) / table.length) * 10) / 10;
    return { value: avg, unit: 'Days', note: pending.length ? `Results not yet published: ${pending.join(', ')}.` : undefined, table };
  },

  async attendance_summary(prisma, tenantId, academicYear) {
    const { startDate, endDate } = parseAcademicYearBounds(academicYear);
    const rows = await prisma.periodAttendance.groupBy({
      by: ['status'],
      where: { tenantId, createdAt: { gte: startDate, lte: endDate } },
      _count: { id: true },
    });
    const total = rows.reduce((s, r) => s + r._count.id, 0);
    const present = rows
      .filter((r) => ['PRESENT', 'LATE', 'ON_DUTY'].includes(String(r.status).toUpperCase()))
      .reduce((s, r) => s + r._count.id, 0);
    const pct = total > 0 ? Math.round((present / total) * 1000) / 10 : 0;
    return {
      value: pct,
      unit: '%',
      table: rows.map((r) => ({ recordId: r.status, status: r.status, count: r._count.id })),
    };
  },

  async co_po_attainment(prisma, tenantId, academicYear) {
    const [cos, pos] = await Promise.all([
      prisma.coAttainment.findMany({
        where: { tenantId, academicYear, finalLevel: { not: null } },
        include: { courseOutcome: { select: { code: true, subject: { select: { code: true } } } } },
      }),
      prisma.poAttainment.findMany({
        where: { tenantId, academicYear },
        include: { program: { select: { code: true } }, programOutcome: { select: { code: true } } },
      }),
    ]);
    if (cos.length === 0) {
      return {
        value: null,
        unit: '%',
        note: `Not enough data: no CO attainment saved for ${academicYear} (OBE → Attainment report → Save attainment for the year).`,
        table: [],
      };
    }
    const attained = cos.filter((c) => c.attained).length;
    const table = [
      ...cos.map((c) => ({
        recordId: c.id,
        level: 'CO',
        subject: c.courseOutcome?.subject?.code || '—',
        outcome: c.courseOutcome?.code || '—',
        finalLevel: c.finalLevel !== null ? Number(c.finalLevel) : null,
        attained: c.attained ? 'Yes' : 'No',
      })),
      ...pos.map((p) => ({
        recordId: p.id,
        level: 'PO',
        subject: p.program?.code || '—',
        outcome: p.programOutcome?.code || '—',
        finalLevel: p.finalLevel !== null ? Number(p.finalLevel) : null,
        attained: p.attained === null ? '—' : p.attained ? 'Yes' : 'No',
      })),
    ];
    return {
      value: pct(attained, cos.length),
      unit: '%',
      note: `${attained} of ${cos.length} course outcomes attained${pos.length ? `; ${pos.filter((p) => p.attained).length} of ${pos.length} program outcomes attained` : '; PO attainment not saved yet'}.`,
      table,
    };
  },

  async placement_summary(prisma, tenantId, academicYear) {
    const { endDate } = await yearBounds(prisma, tenantId, academicYear);
    const [finalYear, graduated] = await Promise.all([
      finalYearResults(prisma, tenantId, academicYear),
      prisma.studentSemesterHistory.findMany({ where: { tenantId, academicYear, result: 'Graduated' }, select: { studentId: true } }),
    ]);
    const outgoing = new Set<string>([...finalYear.map((r) => r.student.id), ...graduated.map((g) => g.studentId)]);
    if (outgoing.size === 0) {
      return { value: null, unit: '%', note: `Not enough data: no outgoing (final-year) students found for ${academicYear}.`, table: [] };
    }
    const offers = await prisma.placementOffer.findMany({
      where: {
        tenantId,
        studentId: { in: Array.from(outgoing) },
        status: { equals: 'Accepted', mode: 'insensitive' },
        OR: [{ offerDate: null }, { offerDate: { lte: endDate } }],
      },
      include: { student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } } },
    });
    const placed = new Set(offers.map((o) => o.studentId));
    return {
      value: pct(placed.size, outgoing.size),
      unit: '%',
      note: `${placed.size} of ${outgoing.size} outgoing students placed (accepted offer).`,
      table: offers.map((o) => ({
        recordId: o.id,
        rollNumber: o.student?.rollNumber || '—',
        student: nameOf(o.student),
        jobRole: o.jobRole || '—',
        ctc: o.ctc ? Number(o.ctc) : null,
      })),
    };
  },

  async higher_ed_progression(prisma, tenantId, academicYear) {
    const { endYear } = parseAcademicYearBounds(academicYear);
    const alumni = await prisma.alumniProfile.findMany({
      where: { tenantId, passingYear: endYear },
      include: { student: { select: { rollNumber: true, firstName: true, lastName: true } } },
    });
    const progressed = alumni.filter((a) => ['EMPLOYED', 'HIGHER_STUDIES', 'ENTREPRENEUR'].includes(a.status));
    const pct = alumni.length > 0 ? Math.round((progressed.length / alumni.length) * 1000) / 10 : 0;
    return {
      value: pct,
      unit: '%',
      table: progressed.map((a) => ({
        recordId: a.id,
        rollNumber: a.student?.rollNumber || '—',
        name: `${a.student?.firstName || ''} ${a.student?.lastName || ''}`.trim(),
        passingYear: a.passingYear,
        status: a.status,
        organisation: a.organisation || '—',
      })),
    };
  },

  async internships_with_credits(prisma, tenantId, academicYear) {
    const { startDate, endDate } = await yearBounds(prisma, tenantId, academicYear);
    const apps = await prisma.internshipApplication.findMany({
      where: {
        tenantId,
        status: { equals: 'Completed', mode: 'insensitive' },
        OR: [
          { certificateIssuedAt: { gte: startDate, lte: endDate } },
          { certificateIssuedAt: null, updatedAt: { gte: startDate, lte: endDate } },
        ],
      },
      include: {
        student: { select: { rollNumber: true, firstName: true, lastName: true } },
        posting: { select: { companyName: true } },
      },
    });
    return {
      value: apps.length,
      unit: 'Students',
      table: apps.map((a) => ({
        recordId: a.id,
        rollNumber: a.student?.rollNumber || '—',
        student: nameOf(a.student),
        company: a.posting?.companyName || '—',
        credits: a.creditsEarned ?? 0,
      })),
    };
  },

  async library_usage(prisma, tenantId, academicYear) {
    const { startDate, endDate } = await yearBounds(prisma, tenantId, academicYear);
    const where = { tenantId, issueDate: { gte: startDate, lte: endDate } };
    const [books, issueCount, issues] = await Promise.all([
      prisma.libraryBook.count({ where: { tenantId } }),
      prisma.libraryIssue.count({ where }),
      prisma.libraryIssue.findMany({
        where,
        select: { id: true, issueDate: true, status: true },
        take: 100,
        orderBy: { issueDate: 'desc' },
      }),
    ]);
    return {
      value: issueCount,
      unit: `Issues (${books} books)`,
      note: issueCount > 100 ? 'Table shows the latest 100 issues.' : undefined,
      table: issues.map((i) => ({ recordId: i.id, issueDate: i.issueDate, status: i.status })),
    };
  },

  async research_counts(prisma, tenantId, academicYear) {
    const rows = await prisma.researchOutput.findMany({
      where: { tenantId, status: 'VERIFIED', ...(academicYear ? { academicYear } : {}) },
      include: { staff: { select: { firstName: true, lastName: true, employeeCode: true } } },
    });
    return {
      value: rows.length,
      unit: 'Verified Outputs',
      table: rows.map((r) => ({
        recordId: r.id,
        type: r.type,
        title: r.title,
        indexing: r.indexing,
        faculty: `${r.staff?.firstName || ''} ${r.staff?.lastName || ''}`.trim(),
      })),
    };
  },

  async events_extension_counts(prisma, tenantId, academicYear) {
    const rows = await prisma.institutionEvent.findMany({
      where: { tenantId, ...(academicYear ? { academicYear } : {}) },
      select: { id: true, title: true, type: true, status: true, studentCount: true, startDate: true },
    });
    return {
      value: rows.length,
      unit: 'Activities',
      table: rows.map((e) => ({
        recordId: e.id,
        title: e.title,
        type: e.type,
        status: e.status,
        studentCount: e.studentCount,
      })),
    };
  },

  async feedback_summary(prisma, tenantId, academicYear) {
    const surveys = await prisma.survey.findMany({
      where: { tenantId, ...(academicYear ? { academicYear } : {}) },
      include: { _count: { select: { responses: true } } },
    });
    return {
      value: surveys.length,
      unit: 'Surveys',
      table: surveys.map((s) => ({
        recordId: s.id,
        title: s.title,
        audience: s.audience,
        responses: s._count.responses,
        actionTaken: s.actionTaken ? 'Recorded' : 'Pending',
      })),
    };
  },

  async mentor_ratio(prisma, tenantId, academicYear) {
    const { startDate, endDate } = parseAcademicYearBounds(academicYear);
    const open = await prisma.mentorAssignment.findMany({
      where: {
        tenantId,
        fromDate: { lte: endDate },
        OR: [{ toDate: null }, { toDate: { gte: startDate } }],
      },
      select: { id: true, staffId: true, studentId: true },
    });
    const mentors = new Set(open.map((o) => o.staffId)).size;
    const ratio = mentors > 0 ? Math.round((open.length / mentors) * 10) / 10 : 0;
    return {
      value: `${ratio}:1`,
      unit: 'Ratio',
      table: open.slice(0, 100).map((o) => ({
        recordId: o.id,
        staffId: o.staffId,
        studentId: o.studentId,
      })),
    };
  },

  async alumni_contributions(prisma, tenantId, academicYear) {
    const { startDate, endDate } = parseAcademicYearBounds(academicYear);
    const rows = await prisma.alumniContribution.findMany({
      where: { tenantId, date: { gte: startDate, lte: endDate } },
      include: {
        alumni: { include: { student: { select: { firstName: true, lastName: true, rollNumber: true } } } },
      },
    });
    const totalAmount = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    return {
      value: Math.round(totalAmount),
      unit: 'INR',
      table: rows.map((r) => ({
        recordId: r.id,
        alumnus: `${r.alumni?.student?.firstName || ''} ${r.alumni?.student?.lastName || ''}`.trim(),
        type: r.type,
        amount: r.amount !== null ? Number(r.amount) : 0,
      })),
    };
  },
};

export async function computeAutoMetric(
  prisma: PrismaService,
  tenantId: string,
  source: string,
  academicYear: string,
): Promise<AutoMetricResult> {
  const key = String(source || '').replace(/^AUTO:/i, '').trim();
  const fn = CALCULATORS[key];
  if (!fn) {
    return { value: 0, unit: '', table: [] };
  }
  return fn(prisma, tenantId, academicYear);
}
