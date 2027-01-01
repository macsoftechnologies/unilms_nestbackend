/**
 * Idempotent seed for the 4 API groups needed by the Faculty / Class Teacher / HOD app team:
 *   1. Mentoring: mentor assignments + mentoring meetings for EVERY teaching faculty/HOD/class teacher
 *   2. Research: research outputs for EVERY teaching faculty/HOD/class teacher
 *   3. Internships (Mentor): mentored internship applications, company-proposed PENDING tasks,
 *      SUBMITTED task submissions (+ comment), and weekly logs
 *   4. HOD Elective Approvals: elective group, specialization track, open registration window,
 *      elective class, and PENDING student elective registrations
 *
 * Usage:
 *   npx ts-node --transpile-only scripts/seed-showcase-app-data.ts --tenant=SHOWCASE
 *
 * Safe to re-run (checks existing rows first; never modifies other colleges).
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const CODE = (process.argv.find((a) => a.startsWith('--tenant='))?.split('=')[1] || 'SHOWCASE').toUpperCase();

const created: Record<string, number> = {};
const bump = (k: string, n = 1) => { created[k] = (created[k] || 0) + n; };

async function main() {
  const tenant = await prisma.tenant.findFirst({ where: { code: CODE } });
  if (!tenant) {
    throw new Error(`Tenant "${CODE}" not found. Seed it first with scripts/seed-demo-college.ts --tenant=${CODE}`);
  }
  const tenantId = tenant.id;
  console.log(`Seeding app-team data for ${tenant.name} (${tenant.code})`);

  const activeYear =
    (await prisma.academicYear.findFirst({ where: { tenantId, status: { equals: 'ACTIVE', mode: 'insensitive' } } })) ||
    (await prisma.academicYear.findFirst({ where: { tenantId }, orderBy: { startDate: 'desc' } }));
  const academicYearName = activeYear?.name || '2026-2027';

  // Fetch all teaching staff (includes HODs, Class Teachers, Faculty)
  const teachingStaff = await prisma.staffProfile.findMany({
    where: { tenantId, staffType: { equals: 'Teaching', mode: 'insensitive' } },
    orderBy: { employeeCode: 'asc' },
  });
  const students = await prisma.studentProfile.findMany({
    where: { tenantId },
    orderBy: { rollNumber: 'asc' },
  });
  if (teachingStaff.length === 0 || students.length === 0) {
    throw new Error(`Need teaching staff (${teachingStaff.length}) and students (${students.length}) in ${CODE}.`);
  }
  console.log(`Found ${teachingStaff.length} teaching staff and ${students.length} students.`);

  const now = new Date();
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86400000);
  const daysAhead = (n: number) => new Date(now.getTime() + n * 86400000);

  // =========================================================================
  // 1. Faculty: My Mentees (MentorAssignment + MentorMeeting)
  // =========================================================================
  for (let i = 0; i < teachingStaff.length; i++) {
    const staff = teachingStaff[i];
    const assigned = await prisma.mentorAssignment.findMany({
      where: { tenantId, staffId: staff.id, toDate: null },
    });
    const menteeIds = assigned.map((a) => a.studentId);

    // Ensure at least 2 active mentees per faculty
    let offset = (i * 2) % students.length;
    while (menteeIds.length < Math.min(2, students.length)) {
      const stu = students[offset % students.length];
      offset++;
      if (menteeIds.includes(stu.id)) continue;
      await prisma.mentorAssignment.create({
        data: { tenantId, staffId: staff.id, studentId: stu.id, fromDate: daysAgo(45) },
      });
      menteeIds.push(stu.id);
      bump('mentorAssignment');
    }

    // Ensure 2 mentoring meetings per faculty
    const meetingCount = await prisma.mentorMeeting.count({ where: { tenantId, staffId: staff.id } });
    if (meetingCount === 0) {
      await prisma.mentorMeeting.create({
        data: {
          tenantId,
          staffId: staff.id,
          date: daysAgo(14),
          studentIds: [menteeIds[0]],
          mode: 'ONE_TO_ONE',
          notes: 'Discussed semester attendance, mid-term preparation, and lab submission schedule.',
          concerns: ['ATTENDANCE'],
          followUpOn: daysAhead(7),
          confidential: false,
        },
      });
      await prisma.mentorMeeting.create({
        data: {
          tenantId,
          staffId: staff.id,
          date: daysAgo(3),
          studentIds: menteeIds.slice(0, 2),
          mode: 'GROUP',
          notes: 'Reviewed mini-project milestones, internship readiness, and career preparation plan.',
          concerns: [],
          followUpOn: daysAhead(14),
          confidential: false,
        },
      });
      bump('mentorMeeting', 2);
    }
  }

  // =========================================================================
  // 2. Faculty: My Research (ResearchOutput)
  // =========================================================================
  for (let i = 0; i < teachingStaff.length; i++) {
    const staff = teachingStaff[i];
    const existing = await prisma.researchOutput.count({ where: { tenantId, staffId: staff.id } });
    if (existing >= 2) continue;

    const samples = [
      {
        type: 'JOURNAL',
        title: `Adaptive Learning Analytics for Engineering Outcomes (${staff.employeeCode})`,
        venue: 'IEEE Access',
        issnIsbn: '2169-3536',
        indexing: 'SCOPUS',
        publishedOn: daysAgo(90),
        coAuthors: `${staff.firstName} ${staff.lastName || ''}, Dr. R. Kumar`.trim(),
        doiUrl: `https://doi.org/10.1109/ACCESS.2026.${1000 + i}`,
        academicYear: academicYearName,
        status: 'VERIFIED',
      },
      {
        type: 'CONFERENCE',
        title: `Automated OBE Attainment Verification Using Campus ERP Data (${staff.employeeCode})`,
        venue: 'IEEE International Conference on Education Technology (ICET 2026)',
        issnIsbn: '978-1-6654-0001-2',
        indexing: 'IEEE',
        publishedOn: daysAgo(25),
        coAuthors: `${staff.firstName} ${staff.lastName || ''}, Faculty Research Group`.trim(),
        doiUrl: `https://doi.org/10.1109/ICET.2026.${2000 + i}`,
        academicYear: academicYearName,
        status: 'SUBMITTED',
      },
    ];
    for (const s of samples.slice(existing)) {
      await prisma.researchOutput.create({
        data: { tenantId, staffId: staff.id, ...s },
      });
      bump('researchOutput');
    }
  }

  // =========================================================================
  // 3. Faculty: Internships (Mentor)
  // =========================================================================
  const posting = await prisma.internshipPosting.findFirst({ where: { tenantId } });
  if (posting) {
    let milestone = await prisma.internshipMilestone.findFirst({
      where: { tenantId, postingId: posting.id },
      orderBy: { order: 'asc' },
    });
    if (!milestone) {
      milestone = await prisma.internshipMilestone.create({
        data: {
          tenantId,
          postingId: posting.id,
          order: 1,
          title: 'Initial Project Plan',
          dueDate: daysAhead(20),
          maxScore: 25,
        },
      });
      bump('internshipMilestone');
    }

    for (let i = 0; i < teachingStaff.length; i++) {
      const staff = teachingStaff[i];
      let app = await prisma.internshipApplication.findFirst({
        where: { tenantId, mentorStaffId: staff.id },
      });

      if (!app) {
        const student = students[i % students.length];
        const existingApp = await prisma.internshipApplication.findFirst({
          where: { tenantId, postingId: posting.id, studentId: student.id },
        });
        if (existingApp) {
          app = await prisma.internshipApplication.update({
            where: { id: existingApp.id },
            data: { mentorStaffId: staff.id, status: 'Accepted' },
          });
          bump('internshipApplicationUpdated');
        } else {
          app = await prisma.internshipApplication.create({
            data: {
              tenantId,
              postingId: posting.id,
              studentId: student.id,
              mentorStaffId: staff.id,
              status: 'Accepted',
              remarks: 'Assigned for faculty mentorship and workspace review.',
            },
          });
          bump('internshipApplication');
        }
      }

      // Company-proposed PENDING task (for approve/reject APIs)
      let pendingTask = await prisma.internshipTask.findFirst({
        where: { tenantId, applicationId: app.id, source: 'COMPANY' },
      });
      if (!pendingTask) {
        pendingTask = await prisma.internshipTask.create({
          data: {
            tenantId,
            postingId: app.postingId,
            milestoneId: milestone.id,
            applicationId: app.id,
            title: `API Integration & Test Report (${staff.employeeCode})`,
            description: 'Build REST integration tests and prepare a demo walkthrough for the supervisor.',
            expectedOutput: 'Git repository link + test summary PDF',
            estimatedHours: 8,
            submissionType: 'LINK',
            weight: 15,
            sortOrder: 9,
            source: 'COMPANY',
            approvalStatus: 'PENDING',
            createdByName: 'Rajesh Kumar (Company Supervisor)',
          },
        });
        bump('internshipTask_pending');
      }

      // Approved task + SUBMITTED submission (for mentor-review & comment APIs)
      let reviewTask = await prisma.internshipTask.findFirst({
        where: { tenantId, postingId: app.postingId, approvalStatus: 'APPROVED', source: 'TPO' },
        orderBy: { sortOrder: 'asc' },
      });
      if (!reviewTask) {
        reviewTask = await prisma.internshipTask.create({
          data: {
            tenantId,
            postingId: app.postingId,
            milestoneId: milestone.id,
            applicationId: app.id,
            title: 'Architecture & Module Design Document',
            description: 'Prepare system architecture diagram and API contract.',
            expectedOutput: 'Design PDF',
            estimatedHours: 6,
            submissionType: 'LINK',
            weight: 20,
            sortOrder: 1,
            source: 'TPO',
            approvalStatus: 'APPROVED',
          },
        });
        bump('internshipTask_approved');
      }

      let sub = await prisma.internshipTaskSubmission.findFirst({
        where: { tenantId, applicationId: app.id, taskId: reviewTask.id },
      });
      if (!sub) {
        sub = await prisma.internshipTaskSubmission.create({
          data: {
            tenantId,
            applicationId: app.id,
            taskId: reviewTask.id,
            linkUrl: 'https://github.com/example/unilms-internship-demo',
            text: 'Completed module architecture and API contract. Ready for faculty review.',
            trackedSeconds: 14400,
            submittedAt: daysAgo(2),
            attempt: 1,
            status: 'SUBMITTED',
            mentorStatus: 'PENDING',
            supervisorStatus: 'PENDING',
          },
        });
        bump('internshipTaskSubmission');

        await prisma.internshipTaskComment.create({
          data: {
            tenantId,
            submissionId: sub.id,
            authorType: 'STUDENT',
            authorId: app.studentId,
            authorName: 'Student Intern',
            message: 'Shared the initial design and API contract — please share feedback.',
          },
        });
        bump('internshipTaskComment');
      }

      // Weekly logs (weeks 1 and 2)
      for (const weekNo of [1, 2]) {
        const exists = await prisma.internshipWeeklyLog.findFirst({
          where: { tenantId, applicationId: app.id, weekNo },
        });
        if (!exists) {
          await prisma.internshipWeeklyLog.create({
            data: {
              tenantId,
              applicationId: app.id,
              weekNo,
              hours: weekNo === 1 ? 32 : 36,
              summary:
                weekNo === 1
                  ? 'Completed onboarding, dev environment setup, and codebase walkthrough with team mentor.'
                  : 'Implemented API endpoints, added unit checks, and presented sprint progress.',
              mentorNote: weekNo === 1 ? 'Good start — focus on API documentation next week.' : null,
            },
          });
          bump('internshipWeeklyLog');
        }
      }
    }
  } else {
    console.log('No InternshipPosting found — skipping internship mentor seeding.');
  }

  // =========================================================================
  // 4. HOD: Elective Approvals (ElectiveClass + PENDING registrations)
  // =========================================================================
  if (activeYear) {
    const program = await prisma.program.findFirst({ where: { tenantId } });
    const regulation = program
      ? (await prisma.regulation.findFirst({ where: { tenantId, programId: program.id } })) ||
        (await prisma.regulation.findFirst({ where: { tenantId } }))
      : null;

    if (program && regulation) {
      let group = await prisma.electiveGroup.findFirst({
        where: { tenantId, programId: program.id, code: 'PE-1' },
      });
      if (!group) {
        group = await prisma.electiveGroup.create({
          data: {
            tenantId,
            programId: program.id,
            regulationId: regulation.id,
            code: 'PE-1',
            semester: 3,
            name: 'Professional Elective I',
            category: 'PROFESSIONAL_ELECTIVE',
            minChoose: 1,
            maxChoose: 1,
          },
        });
        bump('electiveGroup');
      }

      const trackExists = await prisma.specializationTrack.findFirst({
        where: { tenantId, programId: program.id, code: 'AI-ML' },
      });
      if (!trackExists) {
        await prisma.specializationTrack.create({
          data: {
            tenantId,
            programId: program.id,
            regulationId: regulation.id,
            code: 'AI-ML',
            name: 'Artificial Intelligence & ML',
            minCredits: 12,
            chooseInSemester: 3,
            maxStudents: 60,
            status: 'ACTIVE',
          },
        });
        bump('specializationTrack');
      }

      let windowRow = await prisma.subjectRegistrationWindow.findFirst({
        where: { tenantId, academicYearId: activeYear.id },
      });
      const cohort = await prisma.cohort.findFirst({ where: { tenantId, programId: program.id } });
      if (!windowRow && cohort) {
        windowRow = await prisma.subjectRegistrationWindow.create({
          data: {
            tenantId,
            cohortId: cohort.id,
            academicYearId: activeYear.id,
            semester: 3,
            opensAt: daysAgo(2),
            closesAt: daysAhead(30),
            approvalMode: 'MANUAL',
            status: 'OPEN',
          },
        });
        bump('subjectRegistrationWindow');
      }

      const elecSubject =
        (await prisma.subject.findFirst({ where: { tenantId, programId: program.id, semester: 3 } })) ||
        (await prisma.subject.findFirst({ where: { tenantId, programId: program.id } }));

      if (elecSubject) {
        let elecClass = await prisma.electiveClass.findFirst({
          where: { tenantId, subjectId: elecSubject.id, academicYearId: activeYear.id },
        });
        if (!elecClass) {
          elecClass = await prisma.electiveClass.create({
            data: {
              tenantId,
              subjectId: elecSubject.id,
              academicYearId: activeYear.id,
              semester: elecSubject.semester || 3,
              name: `${elecSubject.code} — Elective Batch A`,
              capacity: 60,
              room: 'LH-204',
              status: 'ACTIVE',
            },
          });
          bump('electiveClass');
        }

        // Ensure at least 3 PENDING registrations so HOD can test approve/reject
        const pendingCount = await prisma.studentSubjectRegistration.count({
          where: { tenantId, academicYearId: activeYear.id, status: 'PENDING' },
        });
        let added = 0;
        for (const stu of students) {
          if (pendingCount + added >= 3) break;
          const exists = await prisma.studentSubjectRegistration.findFirst({
            where: { tenantId, studentId: stu.id, subjectId: elecSubject.id, academicYearId: activeYear.id },
          });
          if (exists) continue;
          await prisma.studentSubjectRegistration.create({
            data: {
              tenantId,
              studentId: stu.id,
              subjectId: elecSubject.id,
              electiveGroupId: group.id,
              windowId: windowRow?.id || null,
              academicYearId: activeYear.id,
              semester: elecSubject.semester || 3,
              status: 'PENDING',
              source: 'SELF',
              preferenceRank: 1,
              electiveClassId: elecClass.id,
            },
          });
          added++;
          bump('studentSubjectRegistration_pending');
        }
      }
    }
  }

  console.log('\nRows added/updated this run:');
  for (const [k, v] of Object.entries(created).sort()) {
    console.log(`  ${k.padEnd(36)} ${v}`);
  }
  if (!Object.keys(created).length) console.log('  none (all data already existed)');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
