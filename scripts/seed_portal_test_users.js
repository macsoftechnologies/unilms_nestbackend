/**
 * Idempotent dev/QA test-roster seeder for UniLMS.
 * Provisions Faculty, HODs, Class Teachers, TPOs, Students, and Parents
 * for a specific tenant (default: VORG), wiring:
 *   - Department.headOfDepartment for HODs
 *   - PlatformSetting (`<tenantId>:user_class_teacher:<userId>`) + FacultySubjectAllocation for Class Teachers
 *   - Subject allocations across CSE subjects
 *   - StudentProfile + STUDENT Users + accurate Section.currentEnrolled counts
 *   - ParentProfile + PARENT Users linked to students
 *
 * Usage:
 *   node scripts/seed_portal_test_users.js --tenant=VORG [--dev-ready]
 *
 * Keep for local/QA testing only; never run on production.
 */
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');

const prisma = new PrismaClient();

function parseArgs(argv) {
  const opts = { tenant: 'VORG', devReady: false };
  for (const arg of argv) {
    if (arg.startsWith('--tenant=')) opts.tenant = arg.split('=')[1].trim().toUpperCase();
    if (arg === '--dev-ready') opts.devReady = true;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tenant = await prisma.tenant.findUnique({ where: { code: opts.tenant } });
  if (!tenant) {
    throw new Error(`Tenant with code "${opts.tenant}" not found.`);
  }
  const tenantId = tenant.id;
  console.log(`Seeding test roster for ${tenant.name} (${tenant.code}) [${tenantId}] (devReady=${opts.devReady})`);

  const passwordHash = await bcrypt.hash('Welcome@2026', 10);
  const mustChangePassword = !opts.devReady;

  // Load tenant academics & access groups
  const [depts, programs, cohorts, subjects, accessGroups, activeYear] = await Promise.all([
    prisma.department.findMany({ where: { tenantId } }),
    prisma.program.findMany({ where: { tenantId } }),
    prisma.cohort.findMany({ where: { tenantId }, include: { sections: true } }),
    prisma.subject.findMany({ where: { tenantId } }),
    prisma.accessGroup.findMany({ where: { tenantId } }),
    prisma.academicYear.findFirst({ where: { tenantId, status: { equals: 'active', mode: 'insensitive' } } }),
  ]);

  const groupMap = Object.fromEntries(accessGroups.map((g) => [g.name, g.id]));
  const deptByCode = Object.fromEntries(depts.map((d) => [d.code.toUpperCase(), d]));
  const progByCode = Object.fromEntries(programs.map((p) => [p.code.toUpperCase(), p]));
  const subByCode = Object.fromEntries(subjects.map((s) => [s.code.toUpperCase(), s]));

  const cseProg = progByCode.CSE || programs[0];
  const bpharmProg = progByCode.BPHARM || programs[0];
  const cseCohort = cohorts.find((c) => c.programId === cseProg?.id && c.name === 'A') || cohorts.find((c) => c.programId === cseProg?.id);
  const cseSecA = cseCohort?.sections.find((s) => s.name === 'A') || cseCohort?.sections[0];
  const cseSecB = cseCohort?.sections.find((s) => s.name === 'B') || cseCohort?.sections[1] || cseSecA;

  const bpharmCohort = cohorts.find((c) => c.programId === bpharmProg?.id);
  const bpharmSecA = bpharmCohort?.sections[0];
  const academicYearLabel = (activeYear?.name || '2026-2027').replace(/[\u2012-\u2015\u2212]/g, '-');

  // ------------------------------------------------------------------
  // 1. Faculty, HOD, Class Teacher, and TPO staff roster
  // ------------------------------------------------------------------
  const staffSpecs = [
    // Existing seeded staff (ensure wiring + optional dev-ready password flag)
    {
      employeeCode: 'EMP-TCH-001',
      name: 'Dr. Rameshwar Varma',
      firstName: 'Rameshwar',
      lastName: 'Varma',
      email: 'principal@college.edu',
      phone: '9876500001',
      designation: 'Principal & Dean of Academics',
      staffType: 'Teaching',
      deptCode: 'CS',
      role: 'FACULTY',
      groupNames: ['Admin / College Administrator', 'HOD (Head of Department)', 'Faculty / Teaching Staff'],
      basicSalary: 125000,
    },
    {
      employeeCode: 'EMP-TCH-002',
      name: 'Dr. Arun Kumar Sahoo',
      firstName: 'Arun Kumar',
      lastName: 'Sahoo',
      email: 'hod.cse@college.edu',
      phone: '9876500002',
      designation: 'Professor & HOD (CSE)',
      staffType: 'Teaching',
      deptCode: 'CS',
      isHodForDeptCode: 'CS',
      role: 'FACULTY',
      groupNames: ['HOD (Head of Department)', 'Faculty / Teaching Staff'],
      basicSalary: 95000,
    },
    {
      employeeCode: 'EMP-TCH-003',
      name: 'Prof. Sneha Kulkarni',
      firstName: 'Sneha',
      lastName: 'Kulkarni',
      email: 'faculty.cse@college.edu',
      phone: '9876500003',
      designation: 'Assistant Professor (Computer Science)',
      staffType: 'Teaching',
      deptCode: 'CS',
      role: 'FACULTY',
      groupNames: ['Faculty / Teaching Staff'],
      basicSalary: 65000,
    },
    {
      employeeCode: 'EMP-TCH-004',
      name: 'Dr. Meera Nambisan',
      firstName: 'Meera',
      lastName: 'Nambisan',
      email: 'classteacher.cse@college.edu',
      phone: '9876500004',
      designation: 'Associate Professor & Class In-Charge (CSE Sec A)',
      staffType: 'Teaching',
      deptCode: 'CS',
      sectionLabel: 'A',
      ctLabels: cseCohort && cseSecA ? [`${cseCohort.name} • ${cseSecA.name}`] : ['A • A'],
      role: 'FACULTY',
      groupNames: ['Class Teacher', 'Faculty / Teaching Staff'],
      basicSalary: 78000,
    },
    {
      employeeCode: 'EMP-TCH-005',
      name: 'Er. Manoj Pandey',
      firstName: 'Manoj',
      lastName: 'Pandey',
      email: 'labinstructor.cse@college.edu',
      phone: '9876500005',
      designation: 'Senior Lab Instructor (Computing Systems)',
      staffType: 'Teaching',
      deptCode: 'CS',
      role: 'FACULTY',
      groupNames: ['Faculty / Teaching Staff'],
      basicSalary: 45000,
    },
    {
      employeeCode: 'EMP-TPO-001',
      name: 'Rajeev Chawla',
      firstName: 'Rajeev',
      lastName: 'Chawla',
      email: 'tpo@college.edu',
      phone: '9876500011',
      designation: 'Training & Placement Officer (TPO)',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Training & Placement Officer (TPO)'],
      basicSalary: 72000,
    },
    // Additional HODs, Class Teachers, Faculty, and Assistant TPO
    {
      employeeCode: 'EMP-TCH-006',
      name: 'Dr. Kavitha Reddy',
      firstName: 'Kavitha',
      lastName: 'Reddy',
      email: 'hod.bpharm@college.edu',
      phone: '9876500021',
      designation: 'Professor & HOD (B. Pharmacy)',
      staffType: 'Teaching',
      deptCode: 'BPHARM',
      isHodForDeptCode: 'BPHARM',
      role: 'FACULTY',
      groupNames: ['HOD (Head of Department)', 'Faculty / Teaching Staff'],
      basicSalary: 94000,
    },
    {
      employeeCode: 'EMP-TCH-007',
      name: 'Dr. Siddharth Menon',
      firstName: 'Siddharth',
      lastName: 'Menon',
      email: 'hod.mba@college.edu',
      phone: '9876500022',
      designation: 'Professor & HOD (MBA)',
      staffType: 'Teaching',
      deptCode: 'MBA',
      isHodForDeptCode: 'MBA',
      role: 'FACULTY',
      groupNames: ['HOD (Head of Department)', 'Faculty / Teaching Staff'],
      basicSalary: 96000,
    },
    {
      employeeCode: 'EMP-TCH-008',
      name: 'Prof. Arvind Joshi',
      firstName: 'Arvind',
      lastName: 'Joshi',
      email: 'classteacher.cseb@college.edu',
      phone: '9876500023',
      designation: 'Assistant Professor & Class Teacher (CSE Sec B)',
      staffType: 'Teaching',
      deptCode: 'CS',
      sectionLabel: 'B',
      ctLabels: cseCohort && cseSecB ? [`${cseCohort.name} • ${cseSecB.name}`] : ['A • B'],
      role: 'FACULTY',
      groupNames: ['Class Teacher', 'Faculty / Teaching Staff'],
      basicSalary: 68000,
    },
    {
      employeeCode: 'EMP-TCH-009',
      name: 'Dr. Nandini Iyer',
      firstName: 'Nandini',
      lastName: 'Iyer',
      email: 'classteacher.bpharm@college.edu',
      phone: '9876500024',
      designation: 'Associate Professor & Class Teacher (B. Pharmacy)',
      staffType: 'Teaching',
      deptCode: 'BPHARM',
      sectionLabel: bpharmSecA?.name || 'Section A',
      ctLabels: bpharmCohort && bpharmSecA ? [`${bpharmCohort.name} • ${bpharmSecA.name}`] : [],
      role: 'FACULTY',
      groupNames: ['Class Teacher', 'Faculty / Teaching Staff'],
      basicSalary: 74000,
    },
    {
      employeeCode: 'EMP-TCH-010',
      name: 'Prof. Vikramaditya Rao',
      firstName: 'Vikramaditya',
      lastName: 'Rao',
      email: 'faculty2.cse@college.edu',
      phone: '9876500025',
      designation: 'Assistant Professor (CSE)',
      staffType: 'Teaching',
      deptCode: 'CS',
      role: 'FACULTY',
      groupNames: ['Faculty / Teaching Staff'],
      basicSalary: 64000,
    },
    {
      employeeCode: 'EMP-TCH-011',
      name: 'Prof. Ananya Chatterjee',
      firstName: 'Ananya',
      lastName: 'Chatterjee',
      email: 'faculty.bpharm@college.edu',
      phone: '9876500026',
      designation: 'Assistant Professor (Pharmaceutics)',
      staffType: 'Teaching',
      deptCode: 'BPHARM',
      role: 'FACULTY',
      groupNames: ['Faculty / Teaching Staff'],
      basicSalary: 62000,
    },
    {
      employeeCode: 'EMP-TCH-012',
      name: 'Prof. Rohan Malhotra',
      firstName: 'Rohan',
      lastName: 'Malhotra',
      email: 'faculty.mba@college.edu',
      phone: '9876500027',
      designation: 'Assistant Professor (Finance & Strategy)',
      staffType: 'Teaching',
      deptCode: 'MBA',
      role: 'FACULTY',
      groupNames: ['Faculty / Teaching Staff'],
      basicSalary: 66000,
    },
    {
      employeeCode: 'EMP-TPO-002',
      name: 'Meenakshi Sundaram',
      firstName: 'Meenakshi',
      lastName: 'Sundaram',
      email: 'tpo.coord@college.edu',
      phone: '9876500028',
      designation: 'Placement Coordinator (TPO Cell)',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Training & Placement Officer (TPO)'],
      basicSalary: 56000,
    },
  ];

  const staffByEmail = {};
  for (const s of staffSpecs) {
    const dept = s.deptCode ? deptByCode[s.deptCode] : null;
    let user = await prisma.user.findFirst({
      where: {
        tenantId,
        OR: [{ email: s.email }, { employeeCode: s.employeeCode }],
      },
    });

    if (user) {
      const updateData = {
        name: s.name,
        email: s.email,
        phone: s.phone,
        role: s.role,
        employeeCode: s.employeeCode,
        designation: s.designation,
        department: dept?.name || null,
        section: s.sectionLabel || user.section || null,
        status: 'active',
      };
      if (opts.devReady) updateData.mustChangePassword = false;
      user = await prisma.user.update({ where: { id: user.id }, data: updateData });
    } else {
      user = await prisma.user.create({
        data: {
          tenantId,
          name: s.name,
          email: s.email,
          phone: s.phone,
          role: s.role,
          employeeCode: s.employeeCode,
          designation: s.designation,
          department: dept?.name || null,
          section: s.sectionLabel || null,
          passwordHash,
          status: 'active',
          mustChangePassword,
        },
      });
    }

    let staff = await prisma.staffProfile.findFirst({
      where: {
        tenantId,
        OR: [{ userId: user.id }, { email: s.email }, { employeeCode: s.employeeCode }],
      },
    });

    if (staff) {
      staff = await prisma.staffProfile.update({
        where: { id: staff.id },
        data: {
          userId: user.id,
          firstName: s.firstName,
          lastName: s.lastName,
          email: s.email,
          phone: s.phone,
          employeeCode: s.employeeCode,
          designation: s.designation,
          staffType: s.staffType,
          departmentId: dept?.id || null,
          basicSalary: s.basicSalary,
          status: 'active',
        },
      });
    } else {
      staff = await prisma.staffProfile.create({
        data: {
          tenantId,
          userId: user.id,
          firstName: s.firstName,
          lastName: s.lastName,
          email: s.email,
          phone: s.phone,
          employeeCode: s.employeeCode,
          designation: s.designation,
          staffType: s.staffType,
          departmentId: dept?.id || null,
          basicSalary: s.basicSalary,
          status: 'active',
        },
      });
    }

    for (const gName of s.groupNames) {
      const groupId = groupMap[gName];
      if (!groupId) continue;
      const exists = await prisma.userAccessGroup.findFirst({ where: { tenantId, userId: user.id, groupId } });
      if (!exists) {
        await prisma.userAccessGroup.create({ data: { tenantId, userId: user.id, groupId } });
      }
    }

    if (s.isHodForDeptCode && deptByCode[s.isHodForDeptCode]) {
      await prisma.department.update({
        where: { id: deptByCode[s.isHodForDeptCode].id },
        data: { headOfDepartment: s.name },
      });
    }

    if (Array.isArray(s.ctLabels) && s.ctLabels.length > 0) {
      await prisma.platformSetting.upsert({
        where: { key: `${tenantId}:user_class_teacher:${user.id}` },
        update: { value: s.ctLabels },
        create: { key: `${tenantId}:user_class_teacher:${user.id}`, value: s.ctLabels },
      });
    }

    staffByEmail[s.email] = { user, staff };
  }

  // ------------------------------------------------------------------
  // 2. Wire Faculty Subject Allocations for CSE subjects
  // ------------------------------------------------------------------
  const allocSpecs = [
    { email: 'hod.cse@college.edu', subCode: 'CS01', cohort: cseCohort, section: cseSecA, isClassTeacher: false },
    { email: 'faculty.cse@college.edu', subCode: 'CS02', cohort: cseCohort, section: cseSecA, isClassTeacher: false },
    { email: 'classteacher.cse@college.edu', subCode: 'CS01', cohort: cseCohort, section: cseSecA, isClassTeacher: true },
    { email: 'labinstructor.cse@college.edu', subCode: 'LAB1', cohort: cseCohort, section: cseSecA, isClassTeacher: false },
    { email: 'classteacher.cseb@college.edu', subCode: 'CS02', cohort: cseCohort, section: cseSecB, isClassTeacher: true },
    { email: 'faculty2.cse@college.edu', subCode: 'CS01', cohort: cseCohort, section: cseSecB, isClassTeacher: false },
  ];

  for (const a of allocSpecs) {
    const st = staffByEmail[a.email]?.staff;
    const sub = subByCode[a.subCode];
    if (!st || !sub || !a.cohort || !a.section) continue;
    await prisma.facultySubjectAllocation.upsert({
      where: {
        tenantId_staffId_subjectId_academicYear: {
          tenantId,
          staffId: st.id,
          subjectId: sub.id,
          academicYear: academicYearLabel,
        },
      },
      update: {
        cohortId: a.cohort.id,
        sectionId: a.section.id,
        cohortName: `${a.cohort.name} • ${a.section.name}`,
        semesterName: a.cohort.semesterName || `Semester ${sub.semester}`,
        isClassTeacher: a.isClassTeacher,
        status: 'ACTIVE',
      },
      create: {
        tenantId,
        staffId: st.id,
        subjectId: sub.id,
        cohortId: a.cohort.id,
        sectionId: a.section.id,
        cohortName: `${a.cohort.name} • ${a.section.name}`,
        semesterName: a.cohort.semesterName || `Semester ${sub.semester}`,
        academicYear: academicYearLabel,
        isClassTeacher: a.isClassTeacher,
        status: 'ACTIVE',
      },
    });
  }

  // ------------------------------------------------------------------
  // 3. Students + linked Parents
  // ------------------------------------------------------------------
  const studentSpecs = [
    {
      rollNumber: '26CSE001',
      firstName: 'Aarav',
      lastName: 'Sharma',
      email: 'student1@college.edu',
      phone: '9880100001',
      program: cseProg,
      cohort: cseCohort,
      section: cseSecA,
      gender: 'Male',
      parent: {
        email: 'parent1@college.edu',
        phone: '9890100001',
        fatherName: 'Rajesh Sharma',
        motherName: 'Sunita Sharma',
        occupation: 'Software Architect',
        relationship: 'Father',
      },
    },
    {
      rollNumber: '26CSE002',
      firstName: 'Diya',
      lastName: 'Sharma',
      email: 'student2@college.edu',
      phone: '9880100002',
      program: cseProg,
      cohort: cseCohort,
      section: cseSecA,
      gender: 'Female',
      parent: {
        email: 'parent1@college.edu',
        phone: '9890100001',
        fatherName: 'Rajesh Sharma',
        motherName: 'Sunita Sharma',
        occupation: 'Software Architect',
        relationship: 'Father',
      },
    },
    {
      rollNumber: '26CSE003',
      firstName: 'Vivaan',
      lastName: 'Patel',
      email: 'student3@college.edu',
      phone: '9880100003',
      program: cseProg,
      cohort: cseCohort,
      section: cseSecA,
      gender: 'Male',
      parent: {
        email: 'parent2@college.edu',
        phone: '9890100002',
        fatherName: 'Mahesh Patel',
        motherName: 'Kiran Patel',
        occupation: 'Business Owner',
        relationship: 'Father',
      },
    },
    {
      rollNumber: '26CSE004',
      firstName: 'Ananya',
      lastName: 'Verma',
      email: 'student4@college.edu',
      phone: '9880100004',
      program: cseProg,
      cohort: cseCohort,
      section: cseSecA,
      gender: 'Female',
      parent: {
        email: 'parent3@college.edu',
        phone: '9890100003',
        fatherName: 'Suresh Verma',
        motherName: 'Rekha Verma',
        occupation: 'Civil Engineer',
        relationship: 'Father',
      },
    },
    {
      rollNumber: '26CSE005',
      firstName: 'Kabir',
      lastName: 'Nair',
      email: 'student5@college.edu',
      phone: '9880100005',
      program: cseProg,
      cohort: cseCohort,
      section: cseSecB,
      gender: 'Male',
      parent: {
        email: 'parent4@college.edu',
        phone: '9890100004',
        fatherName: 'Venkatesh Nair',
        motherName: 'Lakshmi Nair',
        occupation: 'Bank Manager',
        relationship: 'Father',
      },
    },
    {
      rollNumber: '26CSE006',
      firstName: 'Ishita',
      lastName: 'Rao',
      email: 'student6@college.edu',
      phone: '9880100006',
      program: cseProg,
      cohort: cseCohort,
      section: cseSecB,
      gender: 'Female',
      parent: {
        email: 'parent5@college.edu',
        phone: '9890100005',
        fatherName: 'Narasimha Rao',
        motherName: 'Padma Rao',
        occupation: 'Doctor',
        relationship: 'Father',
      },
    },
    {
      rollNumber: '26BPH001',
      firstName: 'Aditya',
      lastName: 'Kulkarni',
      email: 'bpharm1@college.edu',
      phone: '9880100007',
      program: bpharmProg,
      cohort: bpharmCohort,
      section: bpharmSecA,
      gender: 'Male',
      parent: {
        email: 'parent6@college.edu',
        phone: '9890100006',
        fatherName: 'Prakash Kulkarni',
        motherName: 'Meera Kulkarni',
        occupation: 'Pharmacist',
        relationship: 'Father',
      },
    },
    {
      rollNumber: '26BPH002',
      firstName: 'Snehal',
      lastName: 'Deshpande',
      email: 'bpharm2@college.edu',
      phone: '9880100008',
      program: bpharmProg,
      cohort: bpharmCohort,
      section: bpharmSecA,
      gender: 'Female',
      parent: {
        email: 'parent7@college.edu',
        phone: '9890100007',
        fatherName: 'Ashok Deshpande',
        motherName: 'Shobha Deshpande',
        occupation: 'Professor',
        relationship: 'Father',
      },
    },
  ];

  const parentUserCache = {};
  const touchedSectionIds = new Set();

  for (const st of studentSpecs) {
    if (!st.program || !st.cohort || !st.section) continue;
    touchedSectionIds.add(st.section.id);

    // 3a. Student User
    let sUser = await prisma.user.findFirst({
      where: {
        tenantId,
        OR: [{ rollNumber: st.rollNumber }, { email: st.email }],
      },
    });

    if (sUser) {
      sUser = await prisma.user.update({
        where: { id: sUser.id },
        data: {
          role: 'STUDENT',
          name: `${st.firstName} ${st.lastName}`.trim(),
          email: st.email,
          phone: st.phone,
          rollNumber: st.rollNumber,
          program: st.program.name,
          semester: '1',
          section: st.section.name,
          status: 'active',
          ...(opts.devReady ? { mustChangePassword: false } : {}),
        },
      });
    } else {
      sUser = await prisma.user.create({
        data: {
          tenantId,
          role: 'STUDENT',
          name: `${st.firstName} ${st.lastName}`.trim(),
          email: st.email,
          phone: st.phone,
          rollNumber: st.rollNumber,
          program: st.program.name,
          semester: '1',
          section: st.section.name,
          passwordHash,
          status: 'active',
          mustChangePassword,
        },
      });
    }

    // 3b. StudentProfile
    let profile = await prisma.studentProfile.findUnique({
      where: { tenantId_rollNumber: { tenantId, rollNumber: st.rollNumber } },
    });

    if (profile) {
      profile = await prisma.studentProfile.update({
        where: { id: profile.id },
        data: {
          userId: sUser.id,
          firstName: st.firstName,
          lastName: st.lastName,
          email: st.email,
          phone: st.phone,
          programId: st.program.id,
          cohortId: st.cohort.id,
          sectionId: st.section.id,
          currentSemester: 1,
          parentName: st.parent.fatherName,
          parentPhone: st.parent.phone,
          parentEmail: st.parent.email,
          gender: st.gender,
          status: 'Active',
        },
      });
    } else {
      profile = await prisma.studentProfile.create({
        data: {
          tenantId,
          userId: sUser.id,
          rollNumber: st.rollNumber,
          firstName: st.firstName,
          lastName: st.lastName,
          email: st.email,
          phone: st.phone,
          programId: st.program.id,
          cohortId: st.cohort.id,
          sectionId: st.section.id,
          currentSemester: 1,
          parentName: st.parent.fatherName,
          parentPhone: st.parent.phone,
          parentEmail: st.parent.email,
          gender: st.gender,
          status: 'Active',
        },
      });
    }

    // 3c. Parent User
    let pUser = parentUserCache[st.parent.email];
    if (!pUser) {
      pUser = await prisma.user.findFirst({
        where: { tenantId, email: st.parent.email },
      });
      if (pUser) {
        pUser = await prisma.user.update({
          where: { id: pUser.id },
          data: {
            role: 'PARENT',
            name: st.parent.fatherName,
            email: st.parent.email,
            phone: st.parent.phone,
            status: 'active',
            ...(opts.devReady ? { mustChangePassword: false } : {}),
          },
        });
      } else {
        pUser = await prisma.user.create({
          data: {
            tenantId,
            role: 'PARENT',
            name: st.parent.fatherName,
            email: st.parent.email,
            phone: st.parent.phone,
            passwordHash,
            status: 'active',
            mustChangePassword,
          },
        });
      }
      parentUserCache[st.parent.email] = pUser;
    }

    // 3d. ParentProfile (note ParentProfile.userId is @unique, so only attach userId if not already linked to another ParentProfile; ParentService also matches by email)
    const existingParentProfile = await prisma.parentProfile.findFirst({
      where: { tenantId, studentId: profile.id, email: st.parent.email },
    });
    const userIdAlreadyLinked = await prisma.parentProfile.findUnique({
      where: { userId: pUser.id },
    });

    if (!existingParentProfile) {
      await prisma.parentProfile.create({
        data: {
          tenantId,
          userId: userIdAlreadyLinked ? null : pUser.id,
          studentId: profile.id,
          fatherName: st.parent.fatherName,
          motherName: st.parent.motherName,
          phone: st.parent.phone,
          email: st.parent.email,
          occupation: st.parent.occupation,
          relationship: st.parent.relationship,
        },
      });
    }
  }

  // ------------------------------------------------------------------
  // 4. Keep Section.currentEnrolled synced with actual StudentProfile counts
  // ------------------------------------------------------------------
  for (const sectionId of touchedSectionIds) {
    const enrolledCount = await prisma.studentProfile.count({
      where: { tenantId, sectionId },
    });
    await prisma.section.update({
      where: { id: sectionId },
      data: { currentEnrolled: enrolledCount },
    });
  }

  console.log('\nSeeded/verified portal test roster cleanly for', opts.tenant);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma['$disconnect']());
