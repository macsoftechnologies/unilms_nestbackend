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

  const subjects = await prisma.subject.findMany({
    where: {
      tenantId,
      programId: student.programId,
      regulationId,
      semester: student.currentSemester || 1,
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
    },
    orderBy: { code: 'asc' },
  });

  return { student, subjects, regulationId, setupIssue: null };
}
