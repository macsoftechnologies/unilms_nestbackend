const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');

const prisma = new PrismaClient();

async function main() {
  const tenant = await prisma.tenant.findFirst();
  if (!tenant) {
    throw new Error('No tenant found in database.');
  }
  const tenantId = tenant.id;
  console.log(`Working with Tenant: ${tenant.name} (${tenant.code}) [${tenantId}]`);

  // Load departments, access groups, and sections
  const depts = await prisma.department.findMany({ where: { tenantId } });
  const cseDept = depts.find(d => d.code === 'CS' || d.name.includes('Computer')) || depts[0];
  const mbaDept = depts.find(d => d.code === 'MBA') || depts[0];
  const bpharmDept = depts.find(d => d.code === 'BPHARM') || depts[0];

  const accessGroups = await prisma.accessGroup.findMany({ where: { tenantId } });
  const groupMap = {};
  accessGroups.forEach(g => {
    groupMap[g.name] = g.id;
  });

  const sections = await prisma.section.findMany({ where: { tenantId } });
  const sectionA = sections.find(s => s.name === 'A') || sections[0];

  const defaultPassword = 'Welcome@2026';
  const passwordHash = await bcrypt.hash(defaultPassword, 10);

  // Define the comprehensive personnel roster
  const personnel = [
    // --- Category A: Teaching Staff ---
    {
      employeeCode: 'EMP-TCH-001',
      name: 'Dr. Rameshwar Varma',
      firstName: 'Rameshwar',
      lastName: 'Varma',
      email: 'principal@college.edu',
      phone: '9876500001',
      designation: 'Principal & Dean of Academics',
      staffType: 'Teaching',
      departmentId: cseDept?.id,
      department: cseDept?.name,
      role: 'FACULTY',
      groupNames: ['Admin / College Administrator', 'HOD (Head of Department)', 'Faculty / Teaching Staff'],
      basicSalary: 125000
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
      departmentId: cseDept?.id,
      department: cseDept?.name,
      role: 'FACULTY',
      groupNames: ['HOD (Head of Department)', 'Faculty / Teaching Staff'],
      basicSalary: 95000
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
      departmentId: cseDept?.id,
      department: cseDept?.name,
      role: 'FACULTY',
      groupNames: ['Faculty / Teaching Staff'],
      basicSalary: 65000
    },
    {
      employeeCode: 'EMP-TCH-004',
      name: 'Dr. Meera Nambisan',
      firstName: 'Meera',
      lastName: 'Nambisan',
      email: 'classteacher.cse@college.edu',
      phone: '9876500004',
      designation: 'Associate Professor & Class In-Charge',
      staffType: 'Teaching',
      departmentId: cseDept?.id,
      department: cseDept?.name,
      role: 'FACULTY',
      groupNames: ['Class Teacher', 'Faculty / Teaching Staff'],
      classTeacherSections: sectionA ? [`Section ${sectionA.name}`] : ['Section A'],
      section: sectionA ? sectionA.name : 'A',
      basicSalary: 78000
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
      departmentId: cseDept?.id,
      department: cseDept?.name,
      role: 'FACULTY',
      groupNames: ['Faculty / Teaching Staff'],
      basicSalary: 45000
    },

    // --- Category B: Non-Teaching Staff ---
    {
      employeeCode: 'EMP-ADM-001',
      name: 'Rakesh Verma',
      firstName: 'Rakesh',
      lastName: 'Verma',
      email: 'admissions@college.edu',
      phone: '9876500006',
      designation: 'Senior Admissions & Enrollment Officer',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Admissions Counselor'],
      basicSalary: 55000
    },
    {
      employeeCode: 'EMP-FO-001',
      name: 'Pooja Hegde',
      firstName: 'Pooja',
      lastName: 'Hegde',
      email: 'frontoffice@college.edu',
      phone: '9876500007',
      designation: 'Front Office Executive & Receptionist',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Front Office / Reception Desk'],
      basicSalary: 38000
    },
    {
      employeeCode: 'EMP-ACC-001',
      name: 'Sunil Deshmukh',
      firstName: 'Sunil',
      lastName: 'Deshmukh',
      email: 'accounts@college.edu',
      phone: '9876500008',
      designation: 'Accounts Officer & Fee Cashier',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Accounts Officer / Fee Cashier'],
      basicSalary: 60000
    },
    {
      employeeCode: 'EMP-EXAM-001',
      name: 'Kavita Srinivasan',
      firstName: 'Kavita',
      lastName: 'Srinivasan',
      email: 'exams@college.edu',
      phone: '9876500009',
      designation: 'Examinations Assistant',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Examinations Assistant'],
      basicSalary: 52000
    },
    {
      employeeCode: 'EMP-LIB-001',
      name: 'Gopalakrishnan Nair',
      firstName: 'Gopalakrishnan',
      lastName: 'Nair',
      email: 'librarian@college.edu',
      phone: '9876500010',
      designation: 'Chief Librarian',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Librarian / Library Assistant'],
      basicSalary: 58000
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
      basicSalary: 72000
    },
    {
      employeeCode: 'EMP-HST-001',
      name: 'Col. Balwant Singh',
      firstName: 'Balwant',
      lastName: 'Singh',
      email: 'warden@college.edu',
      phone: '9876500012',
      designation: 'Chief Hostel Warden',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Hostel Warden'],
      basicSalary: 50000
    },
    {
      employeeCode: 'EMP-TR-001',
      name: 'Dharmendra Yadav',
      firstName: 'Dharmendra',
      lastName: 'Yadav',
      email: 'transport@college.edu',
      phone: '9876500013',
      designation: 'Transport Supervisor & Fleet Manager',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['Transport Supervisor'],
      basicSalary: 42000
    },
    // Existing HR & IT persons: update their access groups
    {
      employeeCode: 'EMP-IT-001',
      name: 'Karthik Nambiar Staff',
      firstName: 'Karthik',
      lastName: 'Nambiar Staff',
      email: 'itdesk@college.edu',
      phone: '9876500014',
      designation: 'IT Systems Administrator',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['IT Systems & User Security Desk'],
      basicSalary: 62000
    },
    {
      employeeCode: 'EMP-HR-001',
      name: 'Amitabh Sen Staff',
      firstName: 'Amitabh',
      lastName: 'Sen Staff',
      email: 'hr@college.edu',
      phone: '9876500015',
      designation: 'HR Operations Executive',
      staffType: 'Administrative',
      role: 'STAFF',
      groupNames: ['HR Operations Executive'],
      basicSalary: 65000
    }
  ];

  console.log(`Processing ${personnel.length} staff accounts...`);

  for (const p of personnel) {
    // 1. Find or create User
    let user = await prisma.user.findFirst({
      where: {
        tenantId,
        OR: [
          { email: p.email },
          { employeeCode: p.employeeCode }
        ]
      }
    });

    if (user) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          name: p.name,
          email: p.email,
          role: p.role,
          employeeCode: p.employeeCode,
          designation: p.designation,
          department: p.department || null,
          section: p.section || null,
          status: 'active',
          mustChangePassword: true
        }
      });
      console.log(`Updated user: ${user.name} (${user.email})`);
    } else {
      user = await prisma.user.create({
        data: {
          tenantId,
          name: p.name,
          email: p.email,
          role: p.role,
          employeeCode: p.employeeCode,
          designation: p.designation,
          department: p.department || null,
          section: p.section || null,
          passwordHash,
          status: 'active',
          mustChangePassword: true
        }
      });
      console.log(`Created user: ${user.name} (${user.email})`);
    }

    // 2. Find or create StaffProfile in HR
    let staff = await prisma.staffProfile.findFirst({
      where: {
        tenantId,
        OR: [
          { email: p.email },
          { employeeCode: p.employeeCode },
          { userId: user.id }
        ]
      }
    });

    if (staff) {
      staff = await prisma.staffProfile.update({
        where: { id: staff.id },
        data: {
          userId: user.id,
          firstName: p.firstName,
          lastName: p.lastName,
          email: p.email,
          phone: p.phone,
          employeeCode: p.employeeCode,
          designation: p.designation,
          staffType: p.staffType,
          departmentId: p.departmentId || null,
          basicSalary: p.basicSalary,
          status: 'active'
        }
      });
    } else {
      staff = await prisma.staffProfile.create({
        data: {
          tenantId,
          userId: user.id,
          firstName: p.firstName,
          lastName: p.lastName,
          email: p.email,
          phone: p.phone,
          employeeCode: p.employeeCode,
          designation: p.designation,
          staffType: p.staffType,
          departmentId: p.departmentId || null,
          basicSalary: p.basicSalary,
          status: 'active'
        }
      });
    }

    // 3. Bind Access Groups
    for (const groupName of p.groupNames) {
      const groupId = groupMap[groupName];
      if (groupId) {
        const existingMembership = await prisma.userAccessGroup.findFirst({
          where: { userId: user.id, groupId, tenantId }
        });
        if (!existingMembership) {
          await prisma.userAccessGroup.create({
            data: {
              userId: user.id,
              groupId,
              tenantId
            }
          });
          console.log(`  -> Assigned group "${groupName}" to ${user.name}`);
        }
      } else {
        console.warn(`  ! Group "${groupName}" not found in tenant access groups.`);
      }
    }
  }

  console.log('\nAll 15 college personnel successfully created in HR and provisioned with proper Access Groups!');
}

main()
  .catch(console.error)
  .finally(() => prisma['$disconnect']());
