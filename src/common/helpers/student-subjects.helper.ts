import { PrismaClient } from '@prisma/client';

export interface StudentSubjectsResult {
  student: {
    id: string;
    tenantId: string;
    programId: string | null;
    cohortId: string | null;
    sectionId: string | null;
    currentSemester: number;
    cohort?: { id: string; name: string; regulationId: string | null } | null;
    section?: { id: string; name: string } | null;
    program?: { id: string; name: string; code: string } | null;
  } | null;
  subjects: Array<{
    id: string;
    code: string;
    name: string;
    shortName: string | null;
    type: string;
    semester: number;
    departmentId: string | null;
    programId: string | null;
    regulationId: string | null;
    category?: string;
    credits?: number;
  }>;
  regulationId: string | null;
  setupIssue: string | null;
}

/**
 * Resolves the active subjects for a student:
 * subjects matching their program, current semester, and their cohort's regulation.
 * If the cohort has no regulationId yet, falls back only when the institution has
 * exactly one active regulation; never guesses among multiple regulations.
 */
export function parseExemptionIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (Array.isArray(parsed)) return parsed.map(String);
    if (Array.isArray((parsed as any)?.subjectIds)) return (parsed as any).subjectIds.map(String);
  } catch {
    // Ignore malformed exemption JSON
  }
  return [];
}

export async function getTenantExemptionsMap(prisma: any, tenantId: string): Promise<Map<string, Set<string>>> {
  const prefix = `student_exemptions_${tenantId}_`;
  const rows = (await prisma?.platformSetting?.findMany?.({
    where: { key: { startsWith: prefix } },
  })) || [];
  const map = new Map<string, Set<string>>();
  for (const row of rows) {
    const studentId = String(row.key || '').slice(prefix.length);
    const ids = parseExemptionIds(row.value);
    if (studentId && ids.length > 0) {
      map.set(studentId, new Set(ids));
    }
  }
  return map;
}

export async function getStudentCurrentSubjects(
  prisma: Pick<PrismaClient, 'studentProfile' | 'regulation' | 'subject'>,
  tenantId: string,
  studentId: string,
): Promise<StudentSubjectsResult> {
  const student = await prisma.studentProfile.findFirst({
    where: { id: studentId, tenantId },
    select: {
      id: true,
      tenantId: true,
      programId: true,
      cohortId: true,
      sectionId: true,
      currentSemester: true,
      cohort: { select: { id: true, name: true, regulationId: true } },
      section: { select: { id: true, name: true } },
      program: { select: { id: true, name: true, code: true } },
    },
  });

  if (!student) {
    return { student: null, subjects: [], regulationId: null, setupIssue: 'Student profile not found.' };
  }
  if (!student.programId) {
    return { student, subjects: [], regulationId: null, setupIssue: 'Student has no degree program assigned.' };
  }

  let regulationId = student.cohort?.regulationId || null;
  if (!regulationId) {
    const activeRegs = await prisma.regulation.findMany({
      where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
      select: { id: true },
      take: 2,
    });
    if (activeRegs.length === 1) {
      regulationId = activeRegs[0].id;
    } else {
      return {
        student,
        subjects: [],
        regulationId: null,
        setupIssue:
          activeRegs.length === 0
            ? 'No active curriculum regulation configured.'
            : 'Multiple regulations exist; assign a regulation to this batch.',
      };
    }
  }

  const semester = student.currentSemester || 1;
  const [coreSubjects, approvedRegs] = await Promise.all([
    prisma.subject.findMany({
      where: {
        tenantId,
        programId: student.programId,
        regulationId,
        semester,
        category: 'CORE',
        status: { equals: 'active', mode: 'insensitive' },
      },
      select: {
        id: true,
        code: true,
        name: true,
        shortName: true,
        type: true,
        semester: true,
        departmentId: true,
        programId: true,
        regulationId: true,
        category: true,
        credits: true,
      },
      orderBy: { code: 'asc' },
    }),
    (prisma as any).studentSubjectRegistration?.findMany
      ? (prisma as any).studentSubjectRegistration.findMany({
          where: { tenantId, studentId, semester, status: 'APPROVED' },
          include: {
            subject: {
              select: {
                id: true,
                code: true,
                name: true,
                shortName: true,
                type: true,
                semester: true,
                departmentId: true,
                programId: true,
                regulationId: true,
                category: true,
                credits: true,
                status: true,
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);

  const byId = new Map<string, any>();
  for (const s of coreSubjects) {
    byId.set(s.id, { ...s, credits: Number(s.credits || 0) });
  }
  for (const r of approvedRegs || []) {
    const s = r?.subject;
    if (s && String(s.status || 'active').toLowerCase() === 'active' && !byId.has(s.id)) {
      byId.set(s.id, { ...s, credits: Number(s.credits || 0) });
    }
  }
  const subjects = Array.from(byId.values()).sort((a, b) => String(a.code).localeCompare(String(b.code)));

  let filteredSubjects = subjects;
  const exemptionSetting = await (prisma as any).platformSetting?.findUnique({
    where: { key: `student_exemptions_${tenantId}_${studentId}` },
  });
  if (exemptionSetting?.value !== undefined && exemptionSetting?.value !== null) {
    const exemptIds = parseExemptionIds(exemptionSetting.value);
    if (exemptIds.length > 0) {
      const exemptSet = new Set(exemptIds);
      filteredSubjects = subjects.filter((s) => !exemptSet.has(s.id));
    }
  }

  return { student, subjects: filteredSubjects, regulationId, setupIssue: null };
}
