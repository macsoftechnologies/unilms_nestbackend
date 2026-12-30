/**
 * UniLMS demo college seed (testing / development servers only, never production).
 *
 * Creates ONE complete sample college (default code DEMO) with data in every module, so
 * developers can sign in as admin, HOD, faculty, class teacher, desk staff, student and parent
 * and check that every screen shows real data.
 *
 *   cd nestbackend
 *   npx ts-node --transpile-only scripts/seed-demo-college.ts
 *   npx ts-node --transpile-only scripts/seed-demo-college.ts --tenant=DEMO2 --name="Another Demo College" --password=Demo@2026
 *
 * Add-only: every record is looked up first and created only when missing, so the script can be
 * re-run safely. Other colleges are never touched. Accounts it creates use the password Demo@2026
 * (or --password=...). The full login list is printed at the end.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { seedStandardAccessGroups, ADMIN_GROUP_NAME, FACULTY_GROUP_NAME, HOD_GROUP_NAME, CLASS_TEACHER_GROUP_NAME } from '../src/common/constants/standard-access-groups';

const prisma = new PrismaClient();
const PASSWORD = process.argv.find((a) => a.startsWith('--password='))?.split('=')[1] || 'Demo@2026';
const CODE = (process.argv.find((a) => a.startsWith('--tenant='))?.split('=')[1] || 'DEMO').toUpperCase().replace(/[^A-Z0-9]/g, '');
const COLLEGE_NAME = process.argv.find((a) => a.startsWith('--name='))?.split('=').slice(1).join('=') || 'UniLMS Demo Engineering College';
const DOMAIN = `${CODE.toLowerCase()}.edu.in`;

// ---------------------------------------------------------------- utilities

let seed = 20261201;
function rand() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}
const pick = <T>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
const between = (min: number, max: number) => Math.round(min + rand() * (max - min));
const d = (s: string) => new Date(s.length === 10 ? `${s}T00:00:00.000Z` : s);
const addDays = (date: Date, n: number) => new Date(date.getTime() + n * 86400000);
const iso = (date: Date) => date.toISOString().slice(0, 10);
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const created: Record<string, number> = {};
function count(model: string, n = 1) {
  created[model] = (created[model] || 0) + n;
}

/** Find by `where`; create with `data` (defaults to where) only when missing. */
async function ensure<T = any>(model: string, where: any, data?: any): Promise<T> {
  const delegate = (prisma as any)[model];
  const found = await delegate.findFirst({ where });
  if (found) return found;
  const row = await delegate.create({ data: { ...where, ...(data || {}) } });
  count(model);
  return row;
}

/** A small, valid one-page PDF so seeded files open and download like real uploads. */
function tinyPdf(title: string) {
  const text = title.replace(/[()\\]/g, '');
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Stores a seed PDF where the API reads uploads from (UPLOAD_DIR, default ./uploads). Run the seed from the nestbackend folder. */
function writeSeedFile(storageKey: string, title: string) {
  const base = path.resolve(process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'));
  const full = path.join(base, storageKey);
  if (!fs.existsSync(full)) {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, tinyPdf(title));
  }
  return fs.statSync(full).size;
}

async function nextSeq(name: string): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ seq: bigint }>>(`SELECT nextval('${name}')::bigint AS seq`);
  return Number(rows?.[0]?.seq || 1);
}

// ---------------------------------------------------------------- reference data

const FIRST_M = ['Aarav', 'Vihaan', 'Arjun', 'Rohan', 'Karthik', 'Siddharth', 'Rahul', 'Aditya', 'Nikhil', 'Varun', 'Pranav', 'Harsh', 'Manish', 'Yash', 'Abhinav'];
const FIRST_F = ['Ananya', 'Diya', 'Priya', 'Sneha', 'Kavya', 'Meera', 'Ishita', 'Pooja', 'Riya', 'Aditi', 'Neha', 'Swathi', 'Lakshmi', 'Divya', 'Tanvi'];
const LAST = ['Sharma', 'Reddy', 'Iyer', 'Nair', 'Patel', 'Gupta', 'Rao', 'Menon', 'Kulkarni', 'Das', 'Verma', 'Naidu', 'Joshi', 'Pillai', 'Mehta'];
const CITIES = ['Hyderabad', 'Bengaluru', 'Chennai', 'Pune', 'Vijayawada', 'Visakhapatnam', 'Warangal', 'Mysuru'];

type StaffSpec = {
  code: string; first: string; last: string; email: string; phone: string; designation: string;
  type: 'Teaching' | 'Non-Teaching'; dept?: string; groups: string[]; salary: number; qualification: string; exp: number;
};

const STAFF: StaffSpec[] = [
  { code: `${CODE}-T001`, first: 'Ramesh', last: 'Varma', email: `hod.cse@${DOMAIN}`, phone: '9100000001', designation: 'Professor & HOD (CSE)', type: 'Teaching', dept: 'CSE', groups: [FACULTY_GROUP_NAME, HOD_GROUP_NAME], salary: 120000, qualification: 'Ph.D. (Computer Science)', exp: 18 },
  { code: `${CODE}-T002`, first: 'Sneha', last: 'Kulkarni', email: `sneha.k@${DOMAIN}`, phone: '9100000002', designation: 'Associate Professor', type: 'Teaching', dept: 'CSE', groups: [FACULTY_GROUP_NAME], salary: 90000, qualification: 'M.Tech, Ph.D.', exp: 11 },
  { code: `${CODE}-T003`, first: 'Arjun', last: 'Menon', email: `arjun.m@${DOMAIN}`, phone: '9100000003', designation: 'Assistant Professor', type: 'Teaching', dept: 'CSE', groups: [FACULTY_GROUP_NAME], salary: 70000, qualification: 'M.Tech (CSE)', exp: 6 },
  { code: `${CODE}-T004`, first: 'Kavya', last: 'Iyer', email: `kavya.i@${DOMAIN}`, phone: '9100000004', designation: 'Assistant Professor', type: 'Teaching', dept: 'CSE', groups: [FACULTY_GROUP_NAME], salary: 68000, qualification: 'M.Tech (AI)', exp: 4 },
  { code: `${CODE}-T005`, first: 'Prakash', last: 'Rao', email: `hod.ece@${DOMAIN}`, phone: '9100000005', designation: 'Professor & HOD (ECE)', type: 'Teaching', dept: 'ECE', groups: [FACULTY_GROUP_NAME, HOD_GROUP_NAME], salary: 118000, qualification: 'Ph.D. (VLSI)', exp: 17 },
  { code: `${CODE}-T006`, first: 'Divya', last: 'Nair', email: `divya.n@${DOMAIN}`, phone: '9100000006', designation: 'Assistant Professor', type: 'Teaching', dept: 'ECE', groups: [FACULTY_GROUP_NAME], salary: 69000, qualification: 'M.Tech (Communication)', exp: 5 },
  { code: `${CODE}-T007`, first: 'Suresh', last: 'Pillai', email: `suresh.p@${DOMAIN}`, phone: '9100000007', designation: 'Assistant Professor (Mathematics)', type: 'Teaching', dept: 'CSE', groups: [FACULTY_GROUP_NAME], salary: 66000, qualification: 'M.Sc, Ph.D. (Mathematics)', exp: 9 },
  // Non-teaching desk staff (each in one desk group)
  { code: `${CODE}-S001`, first: 'Lakshmi', last: 'Das', email: `accounts@${DOMAIN}`, phone: '9100000101', designation: 'Accounts Officer', type: 'Non-Teaching', groups: ['Accounts Officer / Fee Cashier'], salary: 45000, qualification: 'M.Com', exp: 8 },
  { code: `${CODE}-S002`, first: 'Mahesh', last: 'Joshi', email: `library@${DOMAIN}`, phone: '9100000102', designation: 'Librarian', type: 'Non-Teaching', groups: ['Librarian / Library Assistant'], salary: 42000, qualification: 'M.Lib.Sc', exp: 10 },
  { code: `${CODE}-S003`, first: 'Anitha', last: 'Reddy', email: `exams@${DOMAIN}`, phone: '9100000103', designation: 'Examinations Assistant', type: 'Non-Teaching', groups: ['Examinations Assistant'], salary: 40000, qualification: 'MBA', exp: 6 },
  { code: `${CODE}-S004`, first: 'Vikram', last: 'Mehta', email: `tpo@${DOMAIN}`, phone: '9100000104', designation: 'Training & Placement Officer', type: 'Non-Teaching', groups: ['Training & Placement Officer (TPO)'], salary: 60000, qualification: 'MBA (HR)', exp: 12 },
  { code: `${CODE}-S005`, first: 'Gita', last: 'Sharma', email: `frontoffice@${DOMAIN}`, phone: '9100000105', designation: 'Front Office Executive', type: 'Non-Teaching', groups: ['Front Office / Reception Desk'], salary: 28000, qualification: 'B.Com', exp: 3 },
  { code: `${CODE}-S006`, first: 'Ravi', last: 'Naidu', email: `hostel@${DOMAIN}`, phone: '9100000106', designation: 'Hostel Warden', type: 'Non-Teaching', groups: ['Hostel Warden'], salary: 32000, qualification: 'B.A.', exp: 7 },
  { code: `${CODE}-S007`, first: 'Imran', last: 'Khan', email: `transport@${DOMAIN}`, phone: '9100000107', designation: 'Transport Supervisor', type: 'Non-Teaching', groups: ['Transport Supervisor'], salary: 30000, qualification: 'Diploma', exp: 9 },
  { code: `${CODE}-S008`, first: 'Pooja', last: 'Gupta', email: `hr@${DOMAIN}`, phone: '9100000108', designation: 'HR Executive', type: 'Non-Teaching', groups: ['HR Operations Executive'], salary: 38000, qualification: 'MBA (HR)', exp: 5 },
  { code: `${CODE}-S009`, first: 'Naveen', last: 'Kumar', email: `admissions@${DOMAIN}`, phone: '9100000109', designation: 'Admissions Counselor', type: 'Non-Teaching', groups: ['Admissions Counselor'], salary: 30000, qualification: 'MBA', exp: 4 },
];

// Subjects per program and semester. Semester 3 is the running semester; semester 2 is history.
const SUBJECTS: Record<string, Array<{ sem: number; code: string; name: string; short: string; type: string; credits: number }>> = {
  CSE: [
    { sem: 2, code: 'MA201', name: 'Engineering Mathematics II', short: 'M-II', type: 'Theory', credits: 4 },
    { sem: 2, code: 'CS201', name: 'Programming in C', short: 'PC', type: 'Theory', credits: 3 },
    { sem: 2, code: 'CS202', name: 'Digital Logic Design', short: 'DLD', type: 'Theory', credits: 3 },
    { sem: 3, code: 'CS301', name: 'Data Structures', short: 'DS', type: 'Theory', credits: 4 },
    { sem: 3, code: 'CS302', name: 'Object Oriented Programming with Java', short: 'OOPJ', type: 'Theory', credits: 3 },
    { sem: 3, code: 'CS303', name: 'Database Management Systems', short: 'DBMS', type: 'Theory', credits: 3 },
    { sem: 3, code: 'MA301', name: 'Discrete Mathematics', short: 'DM', type: 'Theory', credits: 3 },
    { sem: 3, code: 'CS351', name: 'Data Structures Lab', short: 'DS Lab', type: 'Lab', credits: 2 },
  ],
  ECE: [
    { sem: 2, code: 'MA202', name: 'Engineering Mathematics II', short: 'M-II', type: 'Theory', credits: 4 },
    { sem: 2, code: 'EC201', name: 'Network Analysis', short: 'NA', type: 'Theory', credits: 3 },
    { sem: 2, code: 'EC202', name: 'Electronic Devices', short: 'ED', type: 'Theory', credits: 3 },
    { sem: 3, code: 'EC301', name: 'Signals and Systems', short: 'SS', type: 'Theory', credits: 4 },
    { sem: 3, code: 'EC302', name: 'Analog Circuits', short: 'AC', type: 'Theory', credits: 3 },
    { sem: 3, code: 'EC303', name: 'Digital System Design', short: 'DSD', type: 'Theory', credits: 3 },
    { sem: 3, code: 'MA302', name: 'Probability and Random Processes', short: 'PRP', type: 'Theory', credits: 3 },
    { sem: 3, code: 'EC351', name: 'Analog Circuits Lab', short: 'AC Lab', type: 'Lab', credits: 2 },
  ],
};

// Running-semester teaching load: subject code -> staff code, per section key.
const TEACHING: Record<string, Record<string, string>> = {
  'CSE-A': { CS301: `${CODE}-T002`, CS302: `${CODE}-T003`, CS303: `${CODE}-T001`, MA301: `${CODE}-T007`, CS351: `${CODE}-T002` },
  'CSE-B': { CS301: `${CODE}-T004`, CS302: `${CODE}-T003`, CS303: `${CODE}-T001`, MA301: `${CODE}-T007`, CS351: `${CODE}-T004` },
  'ECE-A': { EC301: `${CODE}-T005`, EC302: `${CODE}-T006`, EC303: `${CODE}-T006`, MA302: `${CODE}-T007`, EC351: `${CODE}-T006` },
};
// Class teacher of each section (by staff code).
const CLASS_TEACHER: Record<string, string> = { 'CSE-A': `${CODE}-T002`, 'CSE-B': `${CODE}-T004`, 'ECE-A': `${CODE}-T006` };
const SECTION_SIZE: Record<string, number> = { 'CSE-A': 12, 'CSE-B': 8, 'ECE-A': 10 };

// ---------------------------------------------------------------- main

async function main() {
  const tenantCode = CODE;
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const logins: Array<{ role: string; name: string; login: string; note?: string }> = [];

  // ---------------- tenant
  let tenant = await prisma.tenant.findUnique({ where: { code: tenantCode } });
  if (!tenant) {
    const plan =
      (await prisma.subscriptionPlan.findFirst({ orderBy: { id: 'asc' } })) ||
      (await prisma.subscriptionPlan.create({ data: { name: 'Standard', price: 0, features: 'CMS, LMS, OBE', maxStudents: 2000 } }));
    tenant = await prisma.tenant.create({
      data: {
        code: tenantCode, name: COLLEGE_NAME, domain: `${tenantCode.toLowerCase()}.unilms.local`, planId: plan.id,
        adminEmail: `admin@${DOMAIN}`, subscriptionEndDate: d('2027-12-31'), cmsEnabled: true, lmsEnabled: true, obeEnabled: true,
      },
    });
    count('tenant');
  }
  const tenantId = tenant.id;
  if (!tenant.cmsEnabled || !tenant.lmsEnabled || !tenant.obeEnabled) {
    await prisma.tenant.update({ where: { id: tenantId }, data: { cmsEnabled: true, lmsEnabled: true, obeEnabled: true } });
    console.log('Turned on the CMS, LMS and OBE modules for this institution so every screen can be tested.');
  }
  const T = { tenantId };
  console.log(`Seeding ${tenant.name} (${tenant.code})`);

  await seedStandardAccessGroups(prisma, tenantId);
  const groups = await prisma.accessGroup.findMany({ where: T });
  const groupId = (name: string) => groups.find((g) => g.name.toLowerCase() === name.toLowerCase())?.id;

  async function addGroup(userId: string, name: string) {
    const gid = groupId(name);
    if (!gid) return;
    const exists = await prisma.userAccessGroup.findUnique({ where: { userId_groupId: { userId, groupId: gid } } });
    if (!exists) {
      await prisma.userAccessGroup.create({ data: { userId, groupId: gid, tenantId } });
      count('userAccessGroup');
    }
  }

  // ---------------- college admin
  const adminEmail = (tenant.adminEmail || `admin@${DOMAIN}`).toLowerCase();
  let admin = await prisma.user.findFirst({ where: { tenantId, role: 'CAMPUS_ADMIN' }, orderBy: { createdAt: 'asc' } });
  if (!admin) {
    admin = await prisma.user.create({
      data: { tenantId, role: 'CAMPUS_ADMIN', name: 'College Administrator', email: adminEmail, passwordHash, phone: '9100009999', status: 'active', designation: 'Registrar' },
    });
    count('user');
    logins.push({ role: 'College admin', name: admin.name, login: adminEmail });
  } else {
    logins.push({ role: 'College admin', name: admin.name, login: admin.email || '-', note: 'existing account, password unchanged' });
  }
  await addGroup(admin.id, ADMIN_GROUP_NAME);

  // ---------------- academic structure
  const today = new Date();
  let year =
    (await prisma.academicYear.findFirst({ where: { tenantId, status: { equals: 'active', mode: 'insensitive' }, startDate: { lte: today }, endDate: { gte: today } } })) ||
    (await prisma.academicYear.findFirst({ where: { tenantId, name: '2026-2027' } }));
  if (!year) {
    const anyActive = await prisma.academicYear.findFirst({ where: { tenantId, status: { equals: 'active', mode: 'insensitive' } } });
    year = await prisma.academicYear.create({
      data: { tenantId, name: '2026-2027', startDate: d('2026-06-15'), endDate: d('2027-05-31'), status: anyActive ? 'inactive' : 'active' },
    });
    count('academicYear');
  }
  await ensure('academicYear', { tenantId, name: '2025-2026' }, { startDate: d('2025-06-15'), endDate: d('2026-05-31'), status: 'inactive' });
  const AY = year.name.replace(/[‒-―−]/g, '-');

  for (let s = 1; s <= 8; s++) await ensure('semester', { tenantId, sequence: s }, { name: `Semester ${s}`, status: 'active' });

  const activeRegs = await prisma.regulation.findMany({ where: { tenantId, status: { equals: 'active', mode: 'insensitive' } } });
  const regulation =
    activeRegs.find((r) => r.code === 'R24') ||
    activeRegs[0] ||
    (await ensure('regulation', { tenantId, code: 'R24' }, { name: 'Regulation 2024', startYear: 2024, totalCredits: 160, passPercentage: 40, description: 'Autonomous regulation for batches admitted from 2024.' }));

  const depts: Record<string, any> = {};
  depts.CSE = await ensure('department', { tenantId, code: 'CSE' }, { name: 'Computer Science and Engineering' });
  depts.ECE = await ensure('department', { tenantId, code: 'ECE' }, { name: 'Electronics and Communication Engineering' });
  depts.BSH = await ensure('department', { tenantId, code: 'BSH' }, { name: 'Basic Sciences and Humanities' });

  const programs: Record<string, any> = {};
  programs.CSE = await ensure('program', { tenantId, code: 'BTECH-CSE' }, { departmentId: depts.CSE.id, name: 'B.Tech Computer Science and Engineering', type: 'UG', durationYears: 4, termType: 'SEMESTER', accreditationType: 'ENGINEERING', degreeCode: 'BTECH', branchName: 'Computer Science and Engineering', outcomeVersion: 'NBA-ENG-2025' });
  programs.ECE = await ensure('program', { tenantId, code: 'BTECH-ECE' }, { departmentId: depts.ECE.id, name: 'B.Tech Electronics and Communication Engineering', type: 'UG', durationYears: 4, termType: 'SEMESTER', accreditationType: 'ENGINEERING', degreeCode: 'BTECH', branchName: 'Electronics and Communication Engineering', outcomeVersion: 'NBA-ENG-2025' });

  // Offered degrees (Super Admin > Edit college > Offered Degrees)
  {
    const key = `${tenantId}:offered_degrees`;
    const exists = await prisma.platformSetting.findUnique({ where: { key } });
    if (!exists) {
      await prisma.platformSetting.create({ data: { key, value: { mode: 'SELECTED', codes: ['BTECH', 'MTECH', 'MBA'], allowOther: false } } });
      count('platformSetting');
    }
  }

  const cohorts: Record<string, any> = {};
  for (const p of ['CSE', 'ECE']) {
    cohorts[p] = await ensure(
      'cohort',
      { tenantId, programId: programs[p].id, name: `${p} 2025-2029` },
      { academicYearId: year.id, regulationId: regulation.id, semesterName: 'Semester 3', status: 'active' },
    );
  }
  const sections: Record<string, any> = {};
  sections['CSE-A'] = await ensure('section', { tenantId, cohortId: cohorts.CSE.id, name: 'A' }, { maxStudents: 60 });
  sections['CSE-B'] = await ensure('section', { tenantId, cohortId: cohorts.CSE.id, name: 'B' }, { maxStudents: 60 });
  sections['ECE-A'] = await ensure('section', { tenantId, cohortId: cohorts.ECE.id, name: 'A' }, { maxStudents: 60 });
  const sectionLabel = (key: string) => `${cohorts[key.split('-')[0]].name} • ${sections[key].name}`;
  const sessionLabel = (key: string) => `${cohorts[key.split('-')[0]].name} - ${sections[key].name}`;

  const subjects: Record<string, any> = {};
  for (const p of ['CSE', 'ECE']) {
    for (const s of SUBJECTS[p]) {
      subjects[s.code] = await ensure(
        'subject',
        { tenantId, programId: programs[p].id, regulationId: regulation.id, code: s.code },
        { departmentId: s.code.startsWith('MA') ? depts.BSH.id : depts[p].id, semester: s.sem, name: s.name, shortName: s.short, type: s.type, credits: s.credits, sessions: s.type === 'Lab' ? 30 : 45 },
      );
    }
  }
  const currentSubjects = (p: string) => SUBJECTS[p].filter((s) => s.sem === 3).map((s) => subjects[s.code]);

  // ---------------- staff
  const staff: Record<string, any> = {};
  for (const s of STAFF) {
    let user = await prisma.user.findFirst({ where: { tenantId, OR: [{ email: s.email }, { employeeCode: s.code }] } });
    const isNew = !user;
    if (!user) {
      user = await prisma.user.create({
        data: {
          tenantId, role: s.type === 'Teaching' ? 'FACULTY' : 'STAFF', name: `${s.first} ${s.last}`, email: s.email, passwordHash, phone: s.phone,
          employeeCode: s.code, department: s.dept ? depts[s.dept].name : 'Administration', designation: s.designation, status: 'active',
        },
      });
      count('user');
    }
    staff[s.code] = await ensure(
      'staffProfile',
      { tenantId, employeeCode: s.code },
      {
        userId: user.id, departmentId: s.dept ? depts[s.dept].id : null, firstName: s.first, lastName: s.last, email: s.email, phone: s.phone,
        designation: s.designation, staffType: s.type, joiningDate: d(`${2026 - s.exp}-07-01`), qualification: s.qualification, experienceYears: s.exp,
        panNumber: `ABCPV${1000 + STAFF.indexOf(s)}K`, bankAccount: `5010023${String(4000 + STAFF.indexOf(s)).padStart(6, '0')}`, bankIfsc: 'HDFC0001234', basicSalary: s.salary,
        employmentType: s.code.endsWith('T004') ? 'Contractual Faculty' : 'Full-Time Regular',
      },
    );
    for (const g of s.groups) await addGroup(user.id, g);
    logins.push({ role: s.type !== 'Teaching' ? 'Staff' : s.groups.includes(HOD_GROUP_NAME) ? 'HOD (faculty)' : Object.values(CLASS_TEACHER).includes(s.code) ? 'Class teacher (faculty)' : 'Faculty', name: `${s.first} ${s.last} (${s.designation})`, login: s.email, note: isNew ? undefined : 'existing account, password unchanged' });
  }
  // Heads of department
  for (const [dept, code] of [['CSE', `${CODE}-T001`], ['ECE', `${CODE}-T005`]] as const) {
    const dep = await prisma.department.findUnique({ where: { id: depts[dept].id } });
    if (!dep?.headStaffId) {
      await prisma.department.update({ where: { id: depts[dept].id }, data: { headStaffId: staff[code].id, headOfDepartment: `${staff[code].firstName} ${staff[code].lastName}` } });
    }
  }
  const staffName = (code: string) => `${staff[code].firstName} ${staff[code].lastName}`;
  const staffUserId = (code: string) => staff[code].userId as string;

  // ---------------- students & parents
  const students: Record<string, any[]> = { 'CSE-A': [], 'CSE-B': [], 'ECE-A': [] };
  let n = 0;
  for (const key of Object.keys(students)) {
    const p = key.split('-')[0];
    for (let i = 1; i <= SECTION_SIZE[key]; i++) {
      n++;
      const female = n % 2 === 0;
      const first = female ? FIRST_F[n % FIRST_F.length] : FIRST_M[n % FIRST_M.length];
      const last = LAST[(n * 7) % LAST.length];
      const roll = `25VT1A${p === 'CSE' ? '05' : '04'}${key.endsWith('B') ? 'B' : ''}${String(i).padStart(2, '0')}`;
      const email = `${first.toLowerCase()}.${roll.toLowerCase()}@student.${DOMAIN}`;
      let user = await prisma.user.findFirst({ where: { tenantId, rollNumber: roll } });
      if (!user) {
        user = await prisma.user.create({
          data: { tenantId, role: 'STUDENT', name: `${first} ${last}`, email, passwordHash, phone: `98${String(48000000 + n).padStart(8, '0')}`, rollNumber: roll, program: programs[p].name, semester: '3', section: sections[key].name, status: 'active' },
        });
        count('user');
      }
      const profile = await ensure(
        'studentProfile',
        { tenantId, rollNumber: roll },
        {
          userId: user.id, firstName: first, lastName: last, email, phone: user.phone, programId: programs[p].id, cohortId: cohorts[p].id, sectionId: sections[key].id,
          currentSemester: 3, parentName: `${pick(FIRST_M)} ${last}`, parentPhone: `97${String(10000000 + n).padStart(8, '0')}`, parentEmail: `parent.${roll.toLowerCase()}@gmail.com`,
          gender: female ? 'Female' : 'Male', dob: d(`2007-${String(1 + (n % 12)).padStart(2, '0')}-${String(1 + (n % 27)).padStart(2, '0')}`),
          bloodGroup: pick(['A+', 'B+', 'O+', 'AB+', 'O-']), address: `${between(1, 99)}-${between(1, 9)}, ${pick(['MG Road', 'Gandhi Nagar', 'Ameerpet', 'Indiranagar', 'Anna Nagar'])}, ${pick(CITIES)}`, status: 'Active',
        },
      );
      students[key].push(profile);
      if (i === 1) logins.push({ role: 'Student', name: `${first} ${last} (${sectionLabel(key)})`, login: roll });
    }
  }
  for (const key of Object.keys(students)) {
    const enrolled = await prisma.studentProfile.count({ where: { tenantId, sectionId: sections[key].id } });
    await prisma.section.update({ where: { id: sections[key].id }, data: { currentEnrolled: enrolled } });
  }
  const allStudents = Object.values(students).flat();

  // Parents: one login per student for the first 6 of each section; the first parent has two children.
  const parentUsers: any[] = [];
  for (const key of Object.keys(students)) {
    for (const st of students[key].slice(0, 6)) {
      const email = st.parentEmail || `parent.${st.rollNumber.toLowerCase()}@gmail.com`;
      let pu = await prisma.user.findFirst({ where: { tenantId, email } });
      if (!pu) {
        pu = await prisma.user.create({ data: { tenantId, role: 'PARENT', name: st.parentName || `Parent of ${st.firstName}`, email, phone: st.parentPhone, passwordHash, studentId: st.id, status: 'active' } });
        count('user');
      }
      if (pu.role !== 'PARENT') continue;
      await ensure('parentProfile', { tenantId, studentId: st.id, email }, { userId: pu.id, fatherName: pu.name, motherName: `${pick(FIRST_F)} ${st.lastName}`, phone: st.parentPhone || '9700000000', occupation: pick(['Engineer', 'Teacher', 'Business', 'Doctor', 'Farmer', 'Government Employee']), relationship: 'Father' });
      parentUsers.push({ user: pu, student: st });
    }
  }
  // Sibling link: the first parent is also a guardian of the first CSE-B student.
  if (parentUsers[0]) {
    const sib = students['CSE-B'][0];
    await ensure('parentProfile', { tenantId, studentId: sib.id, email: parentUsers[0].user.email }, { userId: parentUsers[0].user.id, fatherName: parentUsers[0].user.name, phone: parentUsers[0].user.phone || '9700000000', relationship: 'Guardian' });
    logins.push({ role: 'Parent (two children)', name: parentUsers[0].user.name, login: parentUsers[0].user.email });
  }
  if (parentUsers[6]) logins.push({ role: 'Parent', name: parentUsers[6].user.name, login: parentUsers[6].user.email });

  // ---------------- timetable, allocations
  const PERIODS = [
    ['Period 1', 1, '09:00', '09:50', false], ['Period 2', 2, '09:50', '10:40', false], ['Short Break', 3, '10:40', '10:55', true],
    ['Period 3', 4, '10:55', '11:45', false], ['Period 4', 5, '11:45', '12:35', false], ['Lunch Break', 6, '12:35', '13:25', true],
    ['Period 5', 7, '13:25', '14:15', false], ['Period 6', 8, '14:15', '15:05', false],
  ] as const;
  const periods: any[] = [];
  for (const [name, num, start, end, isBreak] of PERIODS) {
    periods.push(await ensure('timetablePeriod', { tenantId, periodNumber: num }, { name, startTime: start, endTime: end, isBreak }));
  }
  const teachPeriods = periods.filter((p) => !p.isBreak);

  const allocations: Record<string, any> = {}; // `${sectionKey}:${subjectCode}`
  for (const key of Object.keys(TEACHING)) {
    const p = key.split('-')[0];
    for (const [code, staffCode] of Object.entries(TEACHING[key])) {
      const isCT = CLASS_TEACHER[key] === staffCode && code === Object.keys(TEACHING[key]).find((c) => TEACHING[key][c] === staffCode);
      allocations[`${key}:${code}`] = await ensure(
        'facultySubjectAllocation',
        { tenantId, staffId: staff[staffCode].id, subjectId: subjects[code].id, sectionId: sections[key].id, academicYear: AY },
        { cohortId: cohorts[p].id, cohortName: sectionLabel(key), semesterName: 'Semester 3', isClassTeacher: isCT, status: 'ACTIVE' },
      );
    }
    const ctCode = CLASS_TEACHER[key];
    await addGroup(staffUserId(ctCode), CLASS_TEACHER_GROUP_NAME);
    // One class teacher per section (section_class_teachers is what the app reads)
    const openCt = await prisma.sectionClassTeacher.findFirst({ where: { tenantId, sectionId: sections[key].id, toDate: null } });
    if (!openCt) {
      await prisma.sectionClassTeacher.create({ data: { tenantId, sectionId: sections[key].id, staffId: staff[ctCode].id, fromDate: d('2026-07-01'), assignedBy: 'seed-demo-college' } });
      count('sectionClassTeacher');
    }
    const ctKey = `${tenantId}:user_class_teacher:${staffUserId(ctCode)}`;
    const existing = await prisma.platformSetting.findUnique({ where: { key: ctKey } });
    const list = Array.isArray(existing?.value) ? (existing!.value as string[]) : [];
    if (!list.includes(sectionLabel(key))) {
      await prisma.platformSetting.upsert({ where: { key: ctKey }, update: { value: [...list, sectionLabel(key)] }, create: { key: ctKey, value: [...list, sectionLabel(key)] } });
    }
  }

  // Weekly timetable: 6 days x 6 teaching periods, rotating the section's subjects (labs take 2 adjacent periods on Thursday).
  const weekPlan: Record<string, Array<{ day: string; periodNumber: number; code: string }>> = {};
  for (const key of Object.keys(TEACHING)) {
    const codes = Object.keys(TEACHING[key]);
    const theory = codes.filter((c) => !c.endsWith('51'));
    const lab = codes.find((c) => c.endsWith('51'))!;
    weekPlan[key] = [];
    let k = key === 'CSE-B' ? 2 : key === 'ECE-A' ? 1 : 0;
    for (const day of DAYS) {
      for (const per of teachPeriods) {
        let code: string;
        if (day === 'Thursday' && (per.periodNumber === 7 || per.periodNumber === 8)) code = lab;
        else if (day === 'Saturday' && per.periodNumber >= 7) continue; // Saturday half day
        else code = theory[k++ % theory.length];
        weekPlan[key].push({ day, periodNumber: per.periodNumber, code });
        const period = periods.find((x) => x.periodNumber === per.periodNumber);
        await ensure(
          'timetableSlot',
          { tenantId, day, periodId: period.id, sectionId: sections[key].id },
          { cohortId: cohorts[key.split('-')[0]].id, subjectId: subjects[code].id, staffId: staff[TEACHING[key][code]].id, room: code.endsWith('51') ? `${key.split('-')[0]} Lab 1` : `${key.split('-')[0]}-${200 + Object.keys(TEACHING).indexOf(key)}` },
        );
      }
    }
  }

  // ---------------- attendance (class sessions + per-student marks), 19 Oct to 28 Nov 2026
  const absentProne = new Set(allStudents.filter((_, i) => i % 9 === 4).map((s) => s.id)); // a few students fall below 75%
  const start = d('2026-10-19');
  const end = d('2026-11-28');
  const DAY_IDX: Record<string, number> = { Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 };
  for (const key of Object.keys(TEACHING)) {
    const already = await prisma.classSession.count({ where: { tenantId, sectionId: sections[key].id, sessionDate: { gte: start, lte: end } } });
    if (already > 0) continue;
    const roster = students[key];
    const sessionRows: any[] = [];
    const attendanceRows: any[] = [];
    for (let day = new Date(start); day <= end; day = addDays(day, 1)) {
      const dow = day.getUTCDay();
      if (dow === 0 || iso(day) === '2026-11-14') continue; // Sundays and a college holiday
      for (const slot of weekPlan[key].filter((x) => DAY_IDX[x.day] === dow)) {
        const alloc = allocations[`${key}:${slot.code}`];
        const id = crypto.randomUUID();
        let present = 0;
        for (const st of roster) {
          const r = rand();
          let status = 'PRESENT';
          if (absentProne.has(st.id) ? r < 0.32 : r < 0.07) status = 'ABSENT';
          else if (r > 0.985) status = 'LATE';
          if (status !== 'ABSENT') present++;
          attendanceRows.push({ tenantId, sessionId: id, studentId: st.id, status });
        }
        sessionRows.push({
          id, tenantId, allocationId: alloc.id, sectionId: sections[key].id, staffId: alloc.staffId, subjectId: alloc.subjectId, cohortName: sessionLabel(key),
          sessionDate: day, periodNumber: slot.periodNumber, topicTaught: `${subjects[slot.code].shortName || subjects[slot.code].name}: session on ${iso(day)}`,
          totalStudents: roster.length, presentStudents: present, status: 'COMPLETED',
        });
      }
    }
    for (let i = 0; i < sessionRows.length; i += 500) await prisma.classSession.createMany({ data: sessionRows.slice(i, i + 500) });
    for (let i = 0; i < attendanceRows.length; i += 2000) await prisma.periodAttendance.createMany({ data: attendanceRows.slice(i, i + 2000) });
    count('classSession', sessionRows.length);
    count('periodAttendance', attendanceRows.length);
  }
  // Give the topics real names for the first few Data Structures sessions.
  const dsTopics = ['Arrays and complexity', 'Singly linked lists', 'Doubly and circular lists', 'Stacks and applications', 'Queues and circular queues', 'Recursion', 'Binary trees', 'Tree traversals', 'Binary search trees', 'Heaps and priority queues'];
  const dsSessions = await prisma.classSession.findMany({ where: { tenantId, subjectId: subjects.CS301.id, topicTaught: { contains: 'session on' } }, orderBy: { sessionDate: 'asc' }, take: 30 });
  for (const [i, s] of dsSessions.entries()) await prisma.classSession.update({ where: { id: s.id }, data: { topicTaught: dsTopics[i % dsTopics.length] } });

  // Staff attendance (entityType staff) for the last two weeks.
  if (!(await prisma.attendanceRecord.count({ where: { tenantId, entityType: 'staff' } }))) {
    const rows: any[] = [];
    for (let day = d('2026-11-16'); day <= d('2026-11-28'); day = addDays(day, 1)) {
      if (day.getUTCDay() === 0) continue;
      for (const s of Object.values(staff)) rows.push({ tenantId, date: day, entityType: 'staff', staffId: s.id, status: rand() < 0.05 ? 'ABSENT' : 'PRESENT', markedBy: 'Biometric' });
    }
    await prisma.attendanceRecord.createMany({ data: rows });
    count('attendanceRecord', rows.length);
  }

  // ---------------- lesson plans, materials, files
  for (const [allocKey, alloc] of Object.entries(allocations)) {
    const code = allocKey.split(':')[1];
    for (let u = 1; u <= 3; u++) {
      await ensure(
        'lessonPlan',
        { tenantId, subjectId: alloc.subjectId, staffId: alloc.staffId, unitNumber: u },
        { unitTitle: `Unit ${u}`, topicTitle: `${subjects[code].name}: Unit ${u}`, plannedSessions: 12, completedSessions: u === 1 ? 12 : u === 2 ? 7 : 0, status: u === 1 ? 'COMPLETED' : u === 2 ? 'IN_PROGRESS' : 'PLANNED', completionDate: u === 1 ? d('2026-09-30') : null },
      );
    }
  }
  const notesKey = `${tenantId}/seed-ds-unit1-notes.pdf`;
  const materialFile = await ensure('storedFile', { tenantId, storageKey: notesKey }, { uploadedByUserId: staffUserId(`${CODE}-T002`), purpose: 'material', originalName: 'DS-Unit1-Notes.pdf', mimeType: 'application/pdf', sizeBytes: writeSeedFile(notesKey, 'Data Structures - Unit 1 notes') });
  for (const key of Object.keys(TEACHING)) {
    for (const code of Object.keys(TEACHING[key])) {
      const staffCode = TEACHING[key][code];
      await ensure(
        'studyMaterial',
        { tenantId, subjectId: subjects[code].id, sectionId: sections[key].id, title: `${subjects[code].name} - Unit 1 notes` },
        { cohortId: cohorts[key.split('-')[0]].id, createdByStaffId: staff[staffCode].id, description: 'Lecture notes and reference reading for Unit 1.', type: 'PDF', fileId: code === 'CS301' ? materialFile.id : null, fileName: code === 'CS301' ? 'DS-Unit1-Notes.pdf' : null, fileUrl: code === 'CS301' ? null : 'https://nptel.ac.in/courses', uploadedBy: staffName(staffCode) },
      );
      await ensure(
        'studyMaterial',
        { tenantId, subjectId: subjects[code].id, sectionId: sections[key].id, title: `${subjects[code].name} - video lecture` },
        { cohortId: cohorts[key.split('-')[0]].id, createdByStaffId: staff[staffCode].id, description: 'Recorded lecture for revision.', type: 'Video', fileUrl: 'https://www.youtube.com/watch?v=RBSGKlAvoiM', uploadedBy: staffName(staffCode) },
      );
    }
  }

  // ---------------- continuous assessment: internals, assignments, submissions, marks
  for (const [allocKey, alloc] of Object.entries(allocations)) {
    const [key, code] = allocKey.split(':');
    const roster = students[key];
    const internal = await ensure(
      'continuousAssessment',
      { tenantId, subjectId: alloc.subjectId, sectionId: sections[key].id, name: 'Internal Assessment 1' },
      { cohortId: cohorts[key.split('-')[0]].id, createdByStaffId: alloc.staffId, cohortName: sectionLabel(key), kind: 'INTERNAL', examType: 'Internal Assessment', maxMarks: 25, weightage: 20, assessmentDate: d('2026-09-25'), status: 'ACTIVE' },
    );
    if (!(await prisma.continuousAssessmentMark.count({ where: { tenantId, assessmentId: internal.id } }))) {
      await prisma.continuousAssessmentMark.createMany({ data: roster.map((s) => ({ tenantId, assessmentId: internal.id, studentId: s.id, score: absentProne.has(s.id) ? between(8, 15) : between(14, 25) })) });
      count('continuousAssessmentMark', roster.length);
    }
    if (code.endsWith('51')) continue;
    const assignment = await ensure(
      'continuousAssessment',
      { tenantId, subjectId: alloc.subjectId, sectionId: sections[key].id, name: 'Assignment 1' },
      { cohortId: cohorts[key.split('-')[0]].id, createdByStaffId: alloc.staffId, cohortName: sectionLabel(key), kind: 'ASSIGNMENT', examType: 'Assignment', description: `Answer the five questions on ${subjects[code].name} Unit 2. Upload a PDF or type your answers.`, maxMarks: 10, weightage: 10, dueAt: d('2026-11-20T18:00:00.000Z'), allowLateSubmission: true, submissionType: 'BOTH', status: 'ACTIVE' },
    );
    await ensure(
      'continuousAssessment',
      { tenantId, subjectId: alloc.subjectId, sectionId: sections[key].id, name: 'Assignment 2' },
      { cohortId: cohorts[key.split('-')[0]].id, createdByStaffId: alloc.staffId, cohortName: sectionLabel(key), kind: 'ASSIGNMENT', examType: 'Assignment', description: `Case study on ${subjects[code].name} Unit 3.`, maxMarks: 10, weightage: 10, dueAt: d('2026-12-10T18:00:00.000Z'), allowLateSubmission: false, submissionType: 'TEXT', status: 'ACTIVE' },
    );
    if (!(await prisma.assignmentSubmission.count({ where: { tenantId, assessmentId: assignment.id } }))) {
      const rows = roster.slice(0, roster.length - 2).map((s, i) => {
        const graded = i % 3 !== 2;
        return {
          tenantId, assessmentId: assignment.id, studentId: s.id, text: 'Answers submitted for all five questions. Please see the attached explanation.',
          submittedAt: d(`2026-11-${String(15 + (i % 7)).padStart(2, '0')}T10:00:00.000Z`), isLate: 15 + (i % 7) > 20, status: graded ? 'GRADED' : 'SUBMITTED',
          score: graded ? between(5, 10) : null, feedback: graded ? pick(['Good work.', 'Explain the complexity analysis in more detail.', 'Well structured answers.', 'Diagrams would help.']) : null,
          gradedByStaffId: graded ? alloc.staffId : null, gradedAt: graded ? d('2026-11-24') : null,
        };
      });
      if (rows[0]) {
        const subKey = `${tenantId}/seed-${code}-assignment1-${roster[0].rollNumber}.pdf`;
        const f = await ensure('storedFile', { tenantId, storageKey: subKey }, { uploadedByUserId: roster[0].userId, purpose: 'submission', originalName: `Assignment1-${roster[0].rollNumber}.pdf`, mimeType: 'application/pdf', sizeBytes: writeSeedFile(subKey, `Assignment 1 - ${roster[0].rollNumber}`) });
        (rows[0] as any).fileId = f.id;
      }
      await prisma.assignmentSubmission.createMany({ data: rows });
      count('assignmentSubmission', rows.length);
    }
  }

  // ---------------- examinations
  const gradingBands = [
    { grade: 'O', min: 90, max: 100, points: 10 }, { grade: 'A+', min: 80, max: 89.99, points: 9 }, { grade: 'A', min: 70, max: 79.99, points: 8 },
    { grade: 'B+', min: 60, max: 69.99, points: 7 }, { grade: 'B', min: 50, max: 59.99, points: 6 }, { grade: 'C', min: 40, max: 49.99, points: 5 }, { grade: 'F', min: 0, max: 39.99, points: 0 },
  ];
  await ensure('gradingScale', { tenantId, name: '10-point CGPA (R24)' }, { regulationCode: regulation.code, bandsJson: gradingBands, isDefault: !(await prisma.gradingScale.count({ where: { tenantId, isDefault: true } })) });
  const gradeOf = (pct: number) => gradingBands.find((b) => pct >= b.min)!.grade;

  const prevYear = '2025-2026';
  // Exams are semester exams (REGULAR / SUPPLEMENTARY). Mid-terms are the internal assessments above.
  const endSem2 = await ensure('exam', { tenantId, title: 'End Semester Examinations - Semester 2 (May 2026)' }, { examType: 'REGULAR', academicYear: prevYear, semester: 2, startDate: d('2026-05-04'), endDate: d('2026-05-16'), examFee: 1500, status: 'PUBLISHED' });
  const endSem3 = await ensure('exam', { tenantId, title: 'End Semester Examinations - Semester 3 (Dec 2026)' }, { examType: 'REGULAR', academicYear: AY, semester: 3, startDate: d('2026-12-14'), endDate: d('2026-12-24'), examFee: 1500, status: 'PUBLISHED' });
  const supply = await ensure('exam', { tenantId, title: 'Supplementary Examinations - Semester 2 (Dec 2026)' }, { examType: 'SUPPLEMENTARY', academicYear: AY, semester: 2, startDate: d('2026-12-28'), endDate: d('2026-12-31'), examFee: 600, status: 'PUBLISHED' });

  async function scheduleWithMarks(exam: any, codes: string[], first: Date, max: number, withMarks: boolean) {
    for (const [i, code] of codes.entries()) {
      const sched = await ensure(
        'examSchedule',
        { tenantId, examId: exam.id, subjectId: subjects[code].id },
        { date: addDays(first, i * 2), startTime: '09:30', endTime: '12:30', venue: pick(['Exam Hall 1', 'Exam Hall 2', 'Block A - 101']), maxMarks: max, passMarks: Math.round(max * 0.4) },
      );
      if (!withMarks || (await prisma.examMark.count({ where: { scheduleId: sched.id } }))) continue;
      const prog = SUBJECTS.CSE.some((s) => s.code === code) ? 'CSE' : 'ECE';
      const roster = allStudents.filter((s) => s.programId === programs[prog].id);
      const rows = roster.map((s, j) => {
        const weak = absentProne.has(s.id);
        const absent = !weak && j === 3 && code === codes[0] && exam.semester === 2;
        let marks = weak ? between(Math.round(max * 0.25), Math.round(max * 0.55)) : between(Math.round(max * 0.5), max);
        if (absent) marks = 0;
        return { tenantId, scheduleId: sched.id, studentId: s.id, marksObtained: marks, maxMarks: max, isAbsent: absent, grade: absent ? 'AB' : gradeOf((marks / max) * 100) };
      });
      await prisma.examMark.createMany({ data: rows });
      count('examMark', rows.length);
    }
  }
  await scheduleWithMarks(endSem2, ['MA201', 'CS201', 'CS202'], d('2026-05-04'), 100, true);
  await scheduleWithMarks(endSem2, ['MA202', 'EC201', 'EC202'], d('2026-05-04'), 100, true);
  await scheduleWithMarks(endSem3, ['CS301', 'CS302', 'CS303', 'MA301', 'CS351'], d('2026-12-14'), 100, false);
  await scheduleWithMarks(endSem3, ['EC301', 'EC302', 'EC303', 'MA302', 'EC351'], d('2026-12-14'), 100, false);
  await scheduleWithMarks(supply, ['MA201', 'CS201', 'CS202'], d('2026-12-28'), 100, false);
  await scheduleWithMarks(supply, ['MA202', 'EC201', 'EC202'], d('2026-12-28'), 100, false);

  // Backlogs for students who failed a semester-2 paper.
  const failed = await prisma.examMark.findMany({ where: { tenantId, grade: 'F', schedule: { examId: endSem2.id } }, include: { schedule: true } });
  for (const f of failed) await ensure('examBacklog', { tenantId, studentId: f.studentId, subjectId: f.schedule.subjectId, examId: endSem2.id }, { semester: 2, attempt: 2, status: 'Pending', remarks: `Register for ${supply.title}.` });

  // Exam registrations / hall tickets for the December end-semester exams.
  for (const [i, s] of allStudents.entries()) {
    if (i % 3 === 2) continue;
    const approved = i % 3 === 0;
    await ensure('studentExamRegistration', { tenantId, studentId: s.id, examId: endSem3.id }, {
      examName: endSem3.title, examType: 'REGULAR', hallTicketNumber: approved ? `HT-${String(1001 + i)}` : null, feeStatus: approved ? 'Paid' : 'Pending',
      status: approved ? 'Approved' : 'Pending', approvedByStaffId: approved ? staff[`${CODE}-S003`].id : null, approvedAt: approved ? d('2026-11-25') : null,
    });
  }
  // Exam cell desk records.
  for (const [i, code] of ['CS301', 'CS302', 'EC301', 'EC302'].entries()) {
    const sub = subjects[code];
    const staffCode = Object.values(TEACHING).map((m) => m[code]).find(Boolean)!;
    await ensure('examQuestionPaper', { tenantId, examName: endSem3.title, subjectCode: code, setLabel: 'Set A' }, { subjectName: sub.name, setterUserId: staffUserId(staffCode), facultyName: staffName(staffCode), maxMarks: 100, durationMinutes: 180, instructions: 'Answer any five questions. All questions carry equal marks.', questionsJson: [{ q: 1, text: `Explain the core concepts of ${sub.name}.`, marks: 20 }, { q: 2, text: 'Solve the given problem with complete steps.', marks: 20 }], status: i % 2 ? 'Submitted' : 'Draft' });
    await ensure('examInvigilationDuty', { tenantId, examName: endSem3.title, examDate: addDays(d('2026-12-14'), i * 2), hallRoom: `Exam Hall ${1 + (i % 2)}` }, { sessionSlot: 'FN', staffId: staff[staffCode].id, facultyName: staffName(staffCode), role: i === 0 ? 'Chief Superintendent' : 'Invigilator', status: 'Assigned' });
  }
  await ensure('examExternalRegistration', { tenantId, regNumber: 'EXT-2026-0001' }, { studentName: 'Harish Babu', rollNumber: '23VT1A0517', universityName: 'JNTU Hyderabad', examName: 'Supplementary Examinations Dec 2026', subjectCodes: 'CS201, MA201', feeAmount: 1200, paymentStatus: 'Paid', status: 'Registered' });
  await ensure('examExternalRegistration', { tenantId, regNumber: 'EXT-2026-0002' }, { studentName: 'Sameera Begum', rollNumber: '23VT1A0422', universityName: 'JNTU Hyderabad', examName: 'Supplementary Examinations Dec 2026', subjectCodes: 'EC201', feeAmount: 600, paymentStatus: 'Pending', status: 'Registered' });
  await ensure('examFinanceRecord', { tenantId, examName: endSem3.title, category: 'Question Paper Setting', payeeName: staffName(`${CODE}-T002`) }, { amount: 2500, status: 'Pending', recordDate: d('2026-11-20') });
  await ensure('examFinanceRecord', { tenantId, examName: endSem2.title, category: 'Answer Script Evaluation', payeeName: staffName(`${CODE}-T003`) }, { amount: 4200, status: 'Paid', remarks: 'Paid through payroll.', recordDate: d('2026-06-05') });

  // ---------------- OBE
  for (const p of ['CSE', 'ECE']) {
    // NBA SAR 2025 engineering POs (same wording as the built-in template) + two PSOs
    const pos = [
      ['PO1', 'Engineering Knowledge', 'Use mathematics, natural science, computing, engineering fundamentals and specialist knowledge to solve complex engineering problems.'],
      ['PO2', 'Problem Analysis', 'Identify, formulate, research and analyse complex engineering problems and reach substantiated conclusions, keeping sustainable development in view.'],
      ['PO3', 'Design/Development of Solutions', 'Design creative solutions to complex engineering problems, and systems, components or processes that meet identified needs with due regard to public health and safety, culture, society and the environment.'],
      ['PO4', 'Conduct Investigations of Complex Problems', 'Investigate complex engineering problems with research-based methods, including design of experiments, analysis and interpretation of data and synthesis of information, to reach valid conclusions.'],
      ['PO5', 'Engineering Tool Usage', 'Create, select and apply suitable techniques, resources and modern engineering and IT tools, including prediction and modelling, understanding their limitations.'],
      ['PO6', 'The Engineer and The World', 'Analyse and evaluate societal and environmental aspects — health, safety, legal, cultural, economic and sustainability — while solving complex engineering problems.'],
      ['PO7', 'Ethics', 'Apply ethical principles, commit to professional ethics and the norms of engineering practice, and respect diversity, inclusion and applicable national and international laws.'],
      ['PO8', 'Individual and Collaborative Team work', 'Work effectively as an individual and as a member or leader of diverse and multidisciplinary teams.'],
      ['PO9', 'Communication', 'Communicate effectively and inclusively about complex engineering activities with the engineering community and society, through reports, design documentation and presentations.'],
      ['PO10', 'Project Management and Finance', 'Apply engineering management principles and economic decision-making to manage projects, as a member or leader, in multidisciplinary settings.'],
      ['PO11', 'Life-Long Learning', 'Recognise the need for, and engage in, independent life-long learning, adapting to new and emerging technologies with critical thinking.'],
      ['PSO1', p === 'CSE' ? 'Software Systems' : 'Embedded & Communication Systems', p === 'CSE' ? 'Design, build and test software systems using modern programming, data and cloud tools.' : 'Design and test embedded, signal processing and communication systems for real-world needs.'],
      ['PSO2', p === 'CSE' ? 'Data & Intelligent Systems' : 'VLSI & Electronic Design', p === 'CSE' ? 'Apply data analysis and machine learning techniques to solve domain problems.' : 'Use EDA tools to design, simulate and verify analog and digital electronic circuits.'],
    ];
    const poRows: any[] = [];
    for (const [code, title, description] of pos) poRows.push(await ensure('programOutcome', { tenantId, programId: programs[p].id, code }, { title, description }));
    for (const sub of currentSubjects(p)) {
      for (let c = 1; c <= 3; c++) {
        const co = await ensure('courseOutcome', { tenantId, subjectId: sub.id, code: `CO${c}` }, { description: [`Explain the fundamental concepts of ${sub.name}.`, `Apply ${sub.name} techniques to solve problems.`, `Analyse and compare solutions using ${sub.name}.`][c - 1], bloomLevel: ['Understand', 'Apply', 'Analyse'][c - 1] });
        for (const [j, po] of poRows.entries()) {
          if ((c + j) % 2 === 0 || j === 0) await ensure('coPoMapping', { tenantId, coId: co.id, poId: po.id }, { correlationLevel: j === 0 ? 3 : 1 + ((c + j) % 3) });
        }
        const attainedPct = between(52, 82);
        const cie = attainedPct >= 70 ? 3 : attainedPct >= 60 ? 2 : 1;
        const see = between(1, 3);
        const direct = Math.round((0.4 * cie + 0.6 * see) * 100) / 100;
        const indirect = Math.round((between(35, 48) / 10 / 5) * 3 * 100) / 100;
        const final = Math.round((0.8 * direct + 0.2 * indirect) * 100) / 100;
        await ensure('coAttainment', { tenantId, coId: co.id, academicYear: AY }, {
          cohortId: cohorts[p].id, subjectId: sub.id, targetPercentage: 60, attainedPercentage: attainedPct,
          cieLevel: cie, seeLevel: see, directLevel: direct, indirectLevel: indirect, finalLevel: final, attained: final >= 2,
        });
      }
    }
    // Saved program-level PO attainment (what HOD > PO Attainment and accreditation reports read)
    for (const [j, po] of poRows.entries()) {
      const level = Math.round((1.6 + ((j * 37) % 13) / 10) * 100) / 100;
      await ensure('poAttainment', { poId: po.id, academicYear: AY }, { tenantId, programId: programs[p].id, finalLevel: level, attained: level >= 2, subjectCount: currentSubjects(p).length });
    }
  }

  // ---------------- CBT quizzes
  const quiz = await ensure('cbtQuiz', { tenantId, title: 'Data Structures - Weekly Quiz 1' }, { subjectId: subjects.CS301.id, cohortId: cohorts.CSE.id, description: 'Ten minute quiz on stacks and queues.', durationMinutes: 10, totalMarks: 20, passMarks: 8, isPublished: true });
  const questions = [
    ['Which data structure follows LIFO order?', ['Queue', 'Stack', 'Linked list', 'Tree'], 1],
    ['What is the time complexity of push on an array-based stack?', ['O(1)', 'O(n)', 'O(log n)', 'O(n log n)'], 0],
    ['Which structure is used for breadth-first search?', ['Stack', 'Heap', 'Queue', 'Hash table'], 2],
    ['A circular queue solves which problem?', ['Overflow of the stack', 'Wasted space after dequeues', 'Sorting', 'Searching'], 1],
  ] as const;
  for (const [i, [text, opts, correct]] of questions.entries()) {
    await ensure('cbtQuizQuestion', { quizId: quiz.id, order: i + 1 }, { questionText: text, optionsJson: JSON.stringify(opts), correctOption: correct, points: 5, explanation: `Correct answer: ${opts[correct]}.` });
  }
  const quiz2 = await ensure('cbtQuiz', { tenantId, title: 'Data Structures - Weekly Quiz 2' }, { subjectId: subjects.CS301.id, cohortId: cohorts.CSE.id, description: 'Quiz on trees and traversals.', durationMinutes: 10, totalMarks: 10, passMarks: 4, isPublished: true });
  for (const [i, [text, opts, correct]] of ([
    ['In-order traversal of a BST gives keys in which order?', ['Random', 'Descending', 'Ascending', 'Level order'], 2],
    ['Maximum nodes in a binary tree of height 3 (root at height 1)?', ['3', '7', '8', '15'], 1],
  ] as const).entries()) {
    await ensure('cbtQuizQuestion', { quizId: quiz2.id, order: i + 1 }, { questionText: text, optionsJson: JSON.stringify(opts), correctOption: correct, points: 5, explanation: `Correct answer: ${opts[correct]}.` });
  }
  await ensure('cbtQuiz', { tenantId, title: 'Signals and Systems - Practice Quiz' }, { subjectId: subjects.EC301.id, cohortId: cohorts.ECE.id, description: 'Practice quiz on LTI systems.', durationMinutes: 15, totalMarks: 20, passMarks: 8, isPublished: false });
  for (const [i, s] of students['CSE-A'].slice(0, 5).entries()) {
    const score = [100, 75, 50, 25, 75][i];
    await ensure('cbtExamSession', { tenantId, studentId: s.id, quizId: quiz.id }, { title: quiz.title, examType: 'ONLINE_CBT', totalDurationMinutes: 10, remainingSeconds: 0, answersJson: '{}', status: 'SUBMITTED', score, totalQuestions: 4, lastHeartbeat: d('2026-11-21T10:08:00.000Z'), submittedAt: d('2026-11-21T10:08:00.000Z'), marksObtained: (score / 100) * 20, maxMarks: 20, passed: score >= 40 });
  }

  // ---------------- finance: fee setup, invoices, payments, accounts
  for (const [code, name, desc] of [['TUITION', 'Tuition Fee', 'Semester tuition fee'], ['EXAM', 'Examination Fee', 'End semester examination fee'], ['HOSTEL', 'Hostel Fee', 'Hostel room rent'], ['TRANSPORT', 'Transport Fee', 'College bus fee'], ['LIBRARY', 'Library Fee', 'Library and digital resources']]) {
    await ensure('feeType', { tenantId, name }, { code, description: desc, glHead: code === 'TUITION' ? '4001' : '4002' });
  }
  for (const p of ['CSE', 'ECE']) {
    const total = p === 'CSE' ? 62000 : 58000;
    const fs = await ensure('feeStructure', { tenantId, programId: programs[p].id, name: `${programs[p].code} - Semester 3 fee`, academicYear: AY }, { totalAmount: total, status: 'ACTIVE' });
    for (const [name, amount] of [['Tuition Fee', total - 4500], ['Library Fee', 1500], ['Examination Fee', 1500], ['Sports & Activities Fee', 1500]] as const) {
      await ensure('feeHead', { tenantId, structureId: fs.id, name }, { amount });
    }
    for (const [i, s] of allStudents.filter((x) => x.programId === programs[p].id).entries()) {
      const title = `Semester 3 fee (${AY})`;
      let inv = await prisma.studentInvoice.findFirst({ where: { tenantId, studentId: s.id, title } });
      if (!inv) {
        const paid = i % 4 === 0 ? 0 : i % 4 === 1 ? total / 2 : total;
        const seq = await nextSeq('invoice_number_seq');
        inv = await prisma.studentInvoice.create({ data: { tenantId, studentId: s.id, invoiceNumber: `INV-2026-${String(seq).padStart(6, '0')}`, title, academicYear: AY, semester: '3', totalAmount: total, paidAmount: paid, balanceAmount: total - paid, dueDate: d('2026-08-31'), status: paid === 0 ? 'PENDING' : paid < total ? 'PARTIAL' : 'PAID' } });
        count('studentInvoice');
        if (paid > 0) {
          await prisma.feePayment.create({ data: { tenantId, invoiceId: inv.id, receiptNumber: `RCP-FEE-2026-${inv.invoiceNumber.slice(-6)}`, amountPaid: paid, paymentMode: pick(['UPI', 'Bank Transfer', 'Cash', 'Card']), transactionRef: `UTR${between(100000000, 999999999)}`, paidAt: d(`2026-08-${String(5 + (i % 20)).padStart(2, '0')}`) } });
          count('feePayment');
        }
      }
    }
  }
  const heads: Record<string, any> = {};
  for (const [code, name, type] of [['4001', 'Tuition Fee Income', 'Income'], ['4002', 'Other Fee Income', 'Income'], ['5001', 'Salaries', 'Expense'], ['5002', 'Electricity', 'Expense'], ['5003', 'Lab Consumables', 'Expense'], ['5004', 'Transport Fuel', 'Expense'], ['1001', 'Furniture & Equipment', 'Asset']] as const) {
    heads[code] = await ensure('accountHead', { tenantId, code }, { name, type, description: `${name} account` });
  }
  const bank = await ensure('bankAccount', { tenantId, accountNumber: '50200012345678' }, { accountName: 'HDFC Bank - Main Collections', accountType: 'Bank', ifscCode: 'HDFC0001234', branch: 'Madhapur, Hyderabad', openingBalance: 2500000, currentBalance: 3812500 });
  const cash = await ensure('bankAccount', { tenantId, accountNumber: 'CASH-001' }, { accountName: 'Cash in Hand', accountType: 'Cash', openingBalance: 50000, currentBalance: 42300 });
  const txns = [
    ['VCH-2026-0001', '2026-11-03', 'Receipt', 'Credit', '4001', bank, 1240000, 'Semester fee collections'],
    ['VCH-2026-0002', '2026-11-05', 'Payment', 'Debit', '5002', bank, 185000, 'TSSPDCL electricity bill - October'],
    ['VCH-2026-0003', '2026-11-07', 'Payment', 'Debit', '5003', cash, 7700, 'Lab chemicals and components'],
    ['VCH-2026-0004', '2026-11-30', 'Payment', 'Debit', '5001', bank, 1046000, 'Salaries - November 2026'],
    ['VCH-2026-0005', '2026-11-12', 'Payment', 'Debit', '5004', bank, 64000, 'Diesel for college buses'],
    ['VCH-2026-0006', '2026-11-18', 'Journal', 'Debit', '1001', bank, 230000, 'Purchase of 40 lab chairs and 10 desks'],
  ] as const;
  for (const [v, date, vt, tt, head, acc, amount, desc] of txns) {
    await ensure('financialTransaction', { tenantId, voucherNumber: v }, { transactionDate: d(date), voucherType: vt, transactionType: tt, headId: heads[head].id, bankAccountId: acc.id, amount, partyName: desc.split(' ')[0], referenceNo: `REF-${v.slice(-4)}`, description: desc, status: 'POSTED' });
  }
  const daybook = [['2026-11-25', 'INCOME', 'Fee Collection', 45000, 'UPI'], ['2026-11-25', 'EXPENSE', 'Stationery', 2300, 'CASH'], ['2026-11-26', 'INCOME', 'Hostel Fee', 36000, 'Bank Transfer'], ['2026-11-27', 'EXPENSE', 'Maintenance', 8500, 'CASH'], ['2026-11-28', 'INCOME', 'Certificate Fee', 600, 'CASH']] as const;
  for (const [date, type, cat, amount, mode] of daybook) await ensure('daybookEntry', { tenantId, date: d(date), category: cat }, { entryType: type, amount, paymentMode: mode, description: `${cat} - ${date}` });
  await ensure('payment', { tenantId, invoiceId: `SUB-${tenantCode}-2026-01` }, { amount: 150000, paymentMethod: 'Bank Transfer', status: 'completed' });

  // ---------------- HR & payroll
  for (const [code, name, type, calc, amount, pctOf] of [['BASIC', 'Basic Salary', 'Earning', 'Fixed', 0, null], ['HRA', 'House Rent Allowance', 'Earning', 'Percentage', 20, 'BASIC'], ['DA', 'Dearness Allowance', 'Earning', 'Percentage', 10, 'BASIC'], ['PF', 'Provident Fund', 'Deduction', 'Percentage', 12, 'BASIC'], ['PT', 'Professional Tax', 'Deduction', 'Fixed', 200, null], ['TDS', 'Income Tax (TDS)', 'Deduction', 'Percentage', 5, 'BASIC']] as const) {
    await ensure('payrollComponent', { tenantId, code }, { name, type, calculationType: calc, defaultAmount: amount, percentageOf: pctOf, isTaxable: type === 'Earning' });
  }
  for (const [name, desig, basic] of [['Professor Pay Scale', 'Professor', 120000], ['Assistant Professor Pay Scale', 'Assistant Professor', 68000], ['Administrative Staff Pay Scale', 'Non-Teaching', 35000]] as const) {
    const earn = basic * 1.3;
    const ded = basic * 0.12 + 200;
    await ensure('salaryStructure', { tenantId, name }, { designationName: desig, basicSalary: basic, totalEarnings: earn, totalDeductions: ded, netSalary: earn - ded, status: 'Active' });
  }
  for (const [month, status] of [[10, 'disbursed'], [11, 'processed']] as const) {
    let run = await prisma.payrollRun.findUnique({ where: { tenantId_month_year: { tenantId, month, year: 2026 } } });
    if (!run) {
      run = await prisma.payrollRun.create({ data: { tenantId, month, year: 2026, title: `Payroll - ${month === 10 ? 'October' : 'November'} 2026`, status, disbursedAt: status === 'disbursed' ? d('2026-10-31') : null } });
      count('payrollRun');
      let gross = 0, deds = 0, net = 0;
      for (const s of Object.values(staff)) {
        const basic = Number(s.basicSalary);
        const hra = basic * 0.2, allow = basic * 0.1, pf = basic * 0.12, tax = basic * 0.05;
        const netS = basic + hra + allow - pf - tax - 200;
        gross += basic + hra + allow; deds += pf + tax + 200; net += netS;
        await prisma.payslip.create({ data: { tenantId, payrollRunId: run.id, staffId: s.id, basicSalary: basic, hra, allowances: allow, providentFund: pf, taxDeducted: tax, deductions: 200, netSalary: netS, status: status === 'disbursed' ? 'paid' : 'generated', paidAt: status === 'disbursed' ? d('2026-10-31') : null } });
        count('payslip');
      }
      await prisma.payrollRun.update({ where: { id: run.id }, data: { totalGross: gross, totalDeductions: deds, totalNet: net, staffCount: Object.keys(staff).length } });
    }
  }
  const leaves = [[`${CODE}-T003`, 'Casual Leave (CL)', '2026-11-10', '2026-11-11', 'Family function', 'approved'], [`${CODE}-T004`, 'Medical Leave (ML)', '2026-12-03', '2026-12-05', 'Minor surgery', 'pending'], [`${CODE}-S002`, 'Earned Leave (EL)', '2026-12-22', '2026-12-26', 'Vacation with family', 'pending'], [`${CODE}-T007`, 'Casual Leave (CL)', '2026-10-20', '2026-10-20', 'Personal work', 'rejected']] as const;
  for (const [code, type, from, to, reason, status] of leaves) {
    await ensure('leaveApplication', { tenantId, staffId: staff[code].id, startDate: d(from) }, { leaveType: type, endDate: d(to), daysCount: Math.round((d(to).getTime() - d(from).getTime()) / 86400000) + 1, reason, status, approvedBy: status === 'pending' ? null : staffName(code.startsWith(`${CODE}-T00`) && code !== `${CODE}-T007` ? `${CODE}-T001` : `${CODE}-S008`) });
  }
  for (const [code, task, due, status] of [[`${CODE}-T002`, 'Prepare NAAC criterion 2 documents', '2026-12-15', 'In Progress'], [`${CODE}-T003`, 'Coordinate hackathon registrations', '2026-12-05', 'Pending'], [`${CODE}-S003`, 'Print hall tickets for December exams', '2026-12-08', 'Pending'], [`${CODE}-T006`, 'Lab stock verification', '2026-11-25', 'Completed']] as const) {
    await ensure('staffDuty', { tenantId, staffId: staff[code].id, taskName: task }, { assignedBy: 'Principal', dueDate: d(due), status });
  }
  await ensure('staffCertificate', { tenantId, staffId: staff[`${CODE}-T003`].id, certificateType: 'Experience Certificate' }, { issueDate: d('2026-11-15'), status: 'Issued', remarks: 'Requested for higher studies application.' });
  await ensure('staffCertificate', { tenantId, staffId: staff[`${CODE}-S005`].id, certificateType: 'Salary Certificate' }, { issueDate: d('2026-11-20'), status: 'Issued' });
  for (const item of ['Offer letter signed', 'ID card issued', 'Bank details submitted', 'Biometric enrolled']) {
    await ensure('staffChecklist', { tenantId, staffId: staff[`${CODE}-T004`].id, itemName: item }, { checklistType: 'Joining', isCompleted: item !== 'Biometric enrolled', completedAt: item !== 'Biometric enrolled' ? d('2022-07-05') : null });
  }
  for (const [code, self, rev, rating, status] of [[`${CODE}-T002`, 4.5, 4.4, 'Exceeds expectations', 'Reviewed'], [`${CODE}-T003`, 4.0, null, null, 'Submitted'], [`${CODE}-T004`, null, null, null, 'Draft']] as const) {
    await ensure('staffAppraisal', { tenantId, staffId: staff[code].id, cycle: '2025-2026' }, { reviewerUserId: staffUserId(`${CODE}-T001`), selfScore: self, reviewerScore: rev, finalRating: rating, strengths: self ? 'Strong subject knowledge and student engagement.' : null, improvements: rev ? 'Publish one journal paper this year.' : null, status, submittedAt: self ? d('2026-06-20') : null, reviewedAt: rev ? d('2026-07-05') : null });
  }

  // ---------------- admissions & front office
  const cats: Record<string, any> = {};
  for (const [code, name, quota] of [['GEN', 'General / Convener', 70], ['MGMT', 'Management Quota', 30], ['NRI', 'NRI Quota', 5]] as const) cats[code] = await ensure('admissionCategory', { tenantId, code }, { name, quotaPercentage: quota, description: `${name} seats` });
  const leadStatuses = ['new', 'contacted', 'interested', 'follow_up', 'converted', 'lost'];
  for (let i = 1; i <= 8; i++) {
    const name = `${pick(i % 2 ? FIRST_M : FIRST_F)} ${pick(LAST)}`;
    await ensure('lead', { tenantId, phone: `99${String(66000000 + i).padStart(8, '0')}` }, { fullName: name, email: `${name.split(' ')[0].toLowerCase()}${i}@gmail.com`, city: pick(CITIES), programId: i % 2 ? programs.CSE.id : programs.ECE.id, programName: i % 2 ? programs.CSE.name : programs.ECE.name, source: pick(['Website', 'Walk-In', 'Education Fair', 'Referral', 'Social Media']), status: leadStatuses[i % leadStatuses.length], assignedTo: staffName(`${CODE}-S009`), followUpDate: addDays(d('2026-12-02'), i), notes: 'Interested in 2027 admission.' });
  }
  const appStatuses = ['submitted', 'under_review', 'shortlisted', 'offered', 'admitted', 'rejected'];
  for (let i = 1; i <= 6; i++) {
    const name = `${pick(i % 2 ? FIRST_F : FIRST_M)} ${pick(LAST)}`;
    const app = await ensure('application', { tenantId, applicationNumber: `APP-2027-${String(i).padStart(4, '0')}` }, {
      fullName: name, email: `${name.split(' ')[0].toLowerCase()}.app${i}@gmail.com`, phone: `98${String(77000000 + i).padStart(8, '0')}`, programId: i % 2 ? programs.CSE.id : programs.ECE.id,
      programName: i % 2 ? programs.CSE.name : programs.ECE.name, admissionCategory: i % 3 ? 'General' : 'Management Quota', qualification: 'Intermediate (MPC)', board: 'TSBIE', passingYear: 2026, marks: between(78, 98),
      status: appStatuses[i - 1], offerLetterSent: i >= 4 && i <= 5, offerFee: i >= 4 && i <= 5 ? 62000 : null, offerDueDate: i >= 4 && i <= 5 ? '2026-12-20' : null,
    });
    for (const doc of ['10th Marks Memo', 'Intermediate Marks Memo', 'Transfer Certificate', 'Aadhaar Card']) {
      await ensure('admissionDocument', { tenantId, applicationId: app.id, documentType: doc }, { documentName: `${doc}.pdf`, status: i <= 2 ? 'Pending' : 'Verified', verifiedBy: i <= 2 ? null : staffName(`${CODE}-S009`), verifiedAt: i <= 2 ? null : d('2026-11-20') });
    }
    if (i >= 4) await ensure('admissionPayment', { tenantId, receiptNumber: `ADM-RCP-2027-${String(i).padStart(4, '0')}` }, { applicationId: app.id, applicantName: name, amount: i === 5 ? 62000 : 10000, paymentMode: 'UPI / QR', gatewayReference: `UPI${between(10000000, 99999999)}`, status: 'Completed', remarks: i === 5 ? 'Full first-semester fee' : 'Seat reservation fee' });
  }
  for (const [i, s] of allStudents.slice(0, 3).entries()) {
    await ensure('admissionScholarship', { tenantId, studentProfileId: s.id, scholarshipName: ['Merit Scholarship', 'TS ePASS Fee Reimbursement', 'Sports Excellence Scholarship'][i] }, { studentName: `${s.firstName} ${s.lastName}`, rollNumber: s.rollNumber, donorName: ['Founders Trust', 'Government of Telangana', 'Alumni Association'][i], amount: [25000, 35000, 15000][i], status: ['sanctioned', 'applied', 'sanctioned'][i], sanctionDate: i === 1 ? null : d('2026-09-10') });
  }
  for (let i = 1; i <= 5; i++) {
    const name = `${pick(FIRST_M)} ${pick(LAST)}`;
    await ensure('visitorPass', { tenantId, passNumber: `VP-2026-${String(i).padStart(5, '0')}` }, { visitorName: name, phone: `90${String(55000000 + i).padStart(8, '0')}`, visitorType: pick(['Parent', 'Vendor', 'Guest', 'Interview Candidate']), purpose: pick(['Meet HOD', 'Fee enquiry', 'Equipment delivery', 'Guest lecture']), personToMeet: staffName(pick([`${CODE}-T001`, `${CODE}-S001`, `${CODE}-T005`])), department: 'CSE', inTime: d(`2026-11-${20 + i}T10:15:00.000Z`), outTime: i < 5 ? d(`2026-11-${20 + i}T11:30:00.000Z`) : null, idProof: 'Aadhaar', status: i < 5 ? 'checked_out' : 'inside' });
  }
  for (let i = 1; i <= 4; i++) {
    await ensure('postalRecord', { tenantId, trackingNumber: `PST-2026-${String(i).padStart(5, '0')}` }, { type: i % 2 ? 'INWARD' : 'OUTWARD', sender: i % 2 ? pick(['JNTU Hyderabad', 'AICTE', 'SBI Madhapur']) : tenant.name, recipient: i % 2 ? pick(['Principal', 'Exam Cell', 'Accounts']) : pick(['JNTU Hyderabad', 'Parent of 25VT1A0503']), department: pick(['Administration', 'Examinations']), date: d(`2026-11-${10 + i * 3}`), status: i % 2 ? 'RECEIVED' : 'DISPATCHED', notes: 'Registered post' });
  }
  for (let i = 1; i <= 4; i++) {
    await ensure('frontOfficeCallLog', { tenantId, phone: `91${String(44000000 + i).padStart(8, '0')}` }, { callerName: `${pick(FIRST_F)} ${pick(LAST)}`, callType: i % 2 ? 'INCOMING' : 'OUTGOING', purpose: pick(['Admission enquiry', 'Fee due reminder', 'Bus timing', 'Hostel availability']), duration: `${between(2, 9)} min`, notes: 'Details shared.', callDate: d(`2026-11-${20 + i}T09:30:00.000Z`) });
  }
  for (let i = 1; i <= 4; i++) {
    await ensure('frontOfficeEnquiry', { tenantId, enquiryNumber: `ENQ-2026-${String(i).padStart(4, '0')}` }, { studentName: `${pick(FIRST_F)} ${pick(LAST)}`, parentName: `${pick(FIRST_M)} ${pick(LAST)}`, mobile: `93${String(33000000 + i).padStart(8, '0')}`, email: `enquiry${i}@gmail.com`, programId: i % 2 ? programs.CSE.id : programs.ECE.id, program: i % 2 ? programs.CSE.name : programs.ECE.name, enquirySource: pick(['Walk-In', 'Phone', 'Website']), assignedCounsellor: staffName(`${CODE}-S009`), status: pick(['New', 'Follow-up', 'Converted']), remarks: 'Asked about fee structure and placements.', followups: [{ date: '2026-11-25', note: 'Called back, will visit campus.' }] });
  }

  // ---------------- hostel
  const boys = await ensure('hostel', { tenantId, name: 'Vivekananda Boys Hostel' }, { type: 'BOYS', location: 'North Campus', wardenName: staffName(`${CODE}-S006`), wardenContact: '9100000106', capacity: 40 });
  const girls = await ensure('hostel', { tenantId, name: 'Saraswathi Girls Hostel' }, { type: 'GIRLS', location: 'South Campus', wardenName: 'Mrs. Usha Rani', wardenContact: '9100000110', capacity: 40 });
  const rooms: any[] = [];
  for (const h of [boys, girls]) {
    for (let r = 1; r <= 4; r++) rooms.push(await ensure('hostelRoom', { tenantId, hostelId: h.id, roomNumber: `${h.type === 'BOYS' ? 'B' : 'G'}-10${r}` }, { floor: '1st Floor', roomType: r === 4 ? 'SINGLE' : 'DOUBLE', capacity: r === 4 ? 1 : 2, monthlyFee: r === 4 ? 6500 : 4500, status: 'AVAILABLE' }));
  }
  const mainStudent = students['CSE-A'][0];
  const hostellers = allStudents.filter((_, i) => i % 5 === 1).slice(0, 5);
  for (const s of hostellers) {
    const pool = rooms.filter((r) => r.hostelId === (s.gender === 'Female' ? girls.id : boys.id));
    const room = pool[hostellers.indexOf(s) % pool.length];
    await ensure('hostelAllocation', { tenantId, studentId: s.id, status: 'ACTIVE' }, { roomId: room.id, bedNumber: 'Bed 1', allocatedFrom: d('2026-07-15'), allocatedTill: d('2027-05-31') });
    await ensure('hostelOuting', { tenantId, studentId: s.id, purpose: 'Weekend home visit' }, { outTime: d('2026-11-21T16:00:00.000Z'), inTime: d('2026-11-23T18:00:00.000Z'), parentApproved: true, status: 'RETURNED' });
  }
  for (const room of rooms) {
    const occ = await prisma.hostelAllocation.count({ where: { roomId: room.id, status: 'ACTIVE' } });
    await prisma.hostelRoom.update({ where: { id: room.id }, data: { occupied: occ, status: occ >= room.capacity ? 'FULL' : 'AVAILABLE' } });
  }
  await ensure('hostelOuting', { tenantId, studentId: hostellers[0].id, purpose: 'Medical appointment' }, { outTime: d('2026-12-02T09:00:00.000Z'), parentApproved: false, status: 'PENDING' });
  const hostelReqStudents = allStudents.filter((s) => !hostellers.includes(s) && s !== mainStudent).slice(0, 2);
  for (const [i, s] of hostelReqStudents.entries()) {
    await ensure('hostelRequest', { tenantId, studentId: s.id }, { preferredHostelId: s.gender === 'Female' ? girls.id : boys.id, roomType: 'DOUBLE', fromDate: d('2027-01-02'), reason: 'Long daily commute from home.', status: i === 0 ? 'Pending' : 'Rejected', decidedByStaffId: i === 0 ? null : staff[`${CODE}-S006`].id, decidedAt: i === 0 ? null : d('2026-11-26'), decisionNote: i === 0 ? null : 'No double rooms free until January; please apply again.' });
  }

  // ---------------- transport
  const bus1 = await ensure('transportVehicle', { tenantId, vehicleNo: 'TS09UB1234' }, { type: 'Bus', capacity: 52, modelYear: '2022', fuelType: 'Diesel', driverName: 'Yadagiri', driverPhone: '9100000201', gpsTrackingId: 'GPS-0001', status: 'In Service' });
  const bus2 = await ensure('transportVehicle', { tenantId, vehicleNo: 'TS09UB5678' }, { type: 'Bus', capacity: 45, modelYear: '2020', fuelType: 'Diesel', driverName: 'Srinivas', driverPhone: '9100000202', gpsTrackingId: 'GPS-0002', status: 'In Service' });
  const r1 = await ensure('transportRoute', { tenantId, routeNumber: 'R-01' }, { vehicleId: bus1.id, routeName: 'Kukatpally - Campus', startPoint: 'Kukatpally', endPoint: 'Campus', totalKm: 22, annualFee: 18000 });
  const r2 = await ensure('transportRoute', { tenantId, routeNumber: 'R-02' }, { vehicleId: bus2.id, routeName: 'Dilsukhnagar - Campus', startPoint: 'Dilsukhnagar', endPoint: 'Campus', totalKm: 28, annualFee: 20000 });
  const stops: any[] = [];
  for (const [route, names] of [[r1, ['Kukatpally', 'JNTU', 'Miyapur']], [r2, ['Dilsukhnagar', 'LB Nagar', 'Uppal']]] as const) {
    for (const [i, name] of names.entries()) stops.push(await ensure('transportStop', { tenantId, routeId: route.id, stopName: name }, { pickupTime: `07:${String(15 + i * 12).padStart(2, '0')} AM`, dropTime: `05:${String(30 - i * 10).padStart(2, '0')} PM`, distanceKm: 22 - i * 6, stopFee: route.annualFee, sequence: i + 1 }));
  }
  // The main test student (first roll number) has no bus pass or hostel room, so they can try those requests.
  const riders = allStudents.filter((s) => !hostellers.includes(s) && !hostelReqStudents.includes(s) && s !== mainStudent).slice(0, 6);
  for (const [i, s] of riders.entries()) {
    const stop = stops[i % stops.length];
    const exists = await prisma.transportSubscription.findFirst({ where: { tenantId, studentId: s.id, status: 'Active' } });
    if (!exists) {
      const pass = await nextSeq('transport_pass_number_seq');
      await prisma.transportSubscription.create({ data: { tenantId, studentId: s.id, routeId: stop.routeId, stopId: stop.id, academicYear: AY, rfidCardNo: `RFID-${String(5000 + i)}`, feeStatus: i % 3 ? 'Paid' : 'Pending', annualFee: Number(stop.stopFee), validTill: d('2027-05-31'), status: 'Active', passNumber: `PASS-2026-${String(pass).padStart(6, '0')}` } });
      count('transportSubscription');
    }
  }
  const transportReq = allStudents.filter((s) => !hostellers.includes(s) && !riders.includes(s) && !hostelReqStudents.includes(s) && s !== mainStudent)[0];
  await ensure('transportRequest', { tenantId, studentId: transportReq.id }, { routeId: r2.id, stopId: stops[4].id, academicYear: AY, reason: 'Shifted residence to LB Nagar.', status: 'Pending' });
  for (const [i, [vehicle, head, amount]] of ([[bus1, 'Fuel', 9800], [bus2, 'Fuel', 8700], [bus1, 'Maintenance / Repair', 14500], [bus2, 'Insurance / Permit', 42000]] as const).entries()) {
    await ensure('transportLog', { tenantId, vehicleId: vehicle.id, expenseDate: d(`2026-11-${String(5 + i * 6).padStart(2, '0')}`) }, { expenseHead: head, amount, odometerKm: 48000 + i * 900, description: `${head} - November` });
  }

  // ---------------- library
  const cat: Record<string, any> = {};
  for (const name of ['Computer Science', 'Electronics', 'Mathematics', 'General']) cat[name] = await ensure('libraryCategory', { tenantId, name }, { description: `${name} books` });
  const books = [
    ['ACC-0001', 'Introduction to Algorithms', 'Cormen, Leiserson, Rivest, Stein', 'Computer Science', '9780262046305', 'MIT Press', 5],
    ['ACC-0002', 'Data Structures Using C', 'Reema Thareja', 'Computer Science', '9780198099307', 'Oxford', 8],
    ['ACC-0003', 'Database System Concepts', 'Silberschatz, Korth, Sudarshan', 'Computer Science', '9789390727506', 'McGraw Hill', 6],
    ['ACC-0004', 'Head First Java', 'Kathy Sierra, Bert Bates', 'Computer Science', '9781491910771', "O'Reilly", 4],
    ['ACC-0005', 'Signals and Systems', 'Alan V. Oppenheim', 'Electronics', '9789332550230', 'Pearson', 5],
    ['ACC-0006', 'Microelectronic Circuits', 'Sedra and Smith', 'Electronics', '9780190853464', 'Oxford', 4],
    ['ACC-0007', 'Discrete Mathematics and Its Applications', 'Kenneth Rosen', 'Mathematics', '9789353165567', 'McGraw Hill', 6],
    ['ACC-0008', 'Higher Engineering Mathematics', 'B.S. Grewal', 'Mathematics', '9788193328491', 'Khanna', 10],
    ['ACC-0009', 'Wings of Fire', 'A.P.J. Abdul Kalam', 'General', '9788173711466', 'Universities Press', 3],
  ] as const;
  const bookRows: any[] = [];
  for (const [acc, title, author, c, isbn, pub, copies] of books) bookRows.push(await ensure('libraryBook', { tenantId, accessionNo: acc }, { categoryId: cat[c].id, title, author, isbn, rackNo: `R-${c.slice(0, 2).toUpperCase()}-0${between(1, 6)}`, totalCopies: copies, availableCopies: copies, publisher: pub, edition: 'Latest' }));
  for (const [i, s] of allStudents.slice(0, 10).entries()) await ensure('libraryMember', { tenantId, cardNo: `LIB-S-${String(i + 1).padStart(4, '0')}` }, { memberType: 'student', studentId: s.id, maxBooksAllowed: 3, validTill: d('2029-05-31') });
  for (const [i, code] of [`${CODE}-T002`, `${CODE}-T003`, `${CODE}-T005`].entries()) await ensure('libraryMember', { tenantId, cardNo: `LIB-F-${String(i + 1).padStart(4, '0')}` }, { memberType: 'staff', staffId: staff[code].id, maxBooksAllowed: 10, validTill: d('2030-05-31') });
  const issues = [[0, 1, '2026-11-10', '2026-11-24', null, 'OVERDUE'], [1, 0, '2026-11-18', '2026-12-02', null, 'ISSUED'], [2, 6, '2026-10-20', '2026-11-03', '2026-11-01', 'RETURNED'], [3, 2, '2026-11-25', '2026-12-09', null, 'ISSUED']] as const;
  for (const [si, bi, issued, due, returned, status] of issues) {
    const exists = await prisma.libraryIssue.findFirst({ where: { tenantId, bookId: bookRows[bi].id, studentId: allStudents[si].id, issueDate: d(issued) } });
    if (!exists) {
      await prisma.libraryIssue.create({ data: { tenantId, bookId: bookRows[bi].id, studentId: allStudents[si].id, issueDate: d(issued), dueDate: d(due), returnDate: returned ? d(returned) : null, fineAmount: status === 'OVERDUE' ? 35 : 0, status } });
      count('libraryIssue');
      if (!returned) await prisma.libraryBook.update({ where: { id: bookRows[bi].id }, data: { availableCopies: { decrement: 1 } } });
    }
  }
  if (!(await prisma.libraryIssue.count({ where: { tenantId, staffId: staff[`${CODE}-T002`].id } }))) {
    await prisma.libraryIssue.create({ data: { tenantId, bookId: bookRows[0].id, staffId: staff[`${CODE}-T002`].id, issueDate: d('2026-11-01'), dueDate: d('2027-01-31'), status: 'ISSUED' } });
    await prisma.libraryBook.update({ where: { id: bookRows[0].id }, data: { availableCopies: { decrement: 1 } } });
    count('libraryIssue');
  }
  for (const [title, type, freq, cost] of [['IEEE Transactions on Computers', 'Journal', 'Monthly', 45000], ['Electronics For You', 'Magazine', 'Monthly', 1800], ['The Hindu', 'Newspaper', 'Weekly', 3600]] as const) {
    await ensure('libraryPeriodical', { tenantId, title }, { type, frequency: freq, publisher: title.split(' ')[0], subscriptionStart: d('2026-01-01'), subscriptionEnd: d('2026-12-31'), annualCost: cost, status: 'Active' });
  }
  await ensure('librarySupplier', { tenantId, name: 'Sri Sai Book Distributors' }, { contactPerson: 'K. Ramana', phone: '9100000301', email: 'sales@srisaibooks.in', address: 'Koti, Hyderabad', gstin: '36ABCDE1234F1Z5' });
  await ensure('librarySupplier', { tenantId, name: 'Pearson Education India' }, { contactPerson: 'Anil Kapoor', phone: '9100000302', email: 'orders@pearson.co.in', address: 'Noida, Uttar Pradesh', gstin: '09AAACP1234L1Z2' });
  await ensure('libraryStockAudit', { tenantId, auditDate: d('2026-06-30') }, { auditorName: staffName(`${CODE}-S002`), totalPhysical: 51, verifiedCount: 49, missingCount: 1, damagedCount: 1, status: 'Completed', remarks: 'Annual stock verification.' });

  // ---------------- placements & internships
  const companies: any[] = [];
  for (const [name, industry, tier, loc] of [['Infosys', 'IT Services', 'Tier 1', 'Hyderabad'], ['Texas Instruments', 'Semiconductors', 'Super Dream', 'Bengaluru'], ['Tata Consultancy Services', 'IT Services', 'Tier 1', 'Chennai'], ['Zoho', 'Product', 'Super Dream', 'Chennai']] as const) {
    companies.push(await ensure('placementCompany', { tenantId, name }, { industry, tier, hrName: `${pick(FIRST_F)} ${pick(LAST)}`, hrEmail: `campus@${name.split(' ')[0].toLowerCase()}.com`, hrPhone: `80${between(10000000, 99999999)}`, website: `https://www.${name.split(' ')[0].toLowerCase()}.com`, location: loc, mouSigned: tier === 'Tier 1', status: 'Active' }));
  }
  const drives: any[] = [];
  for (const [i, [ci, title, role, ctc, date, status]] of ([[0, 'Infosys Campus Drive 2027', 'Systems Engineer', 6.5, '2026-12-12', 'Upcoming'], [1, 'TI Analog Design Internship + PPO', 'Analog Design Intern', 18, '2026-11-15', 'Completed'], [2, 'TCS Ninja Hiring', 'Assistant System Engineer', 3.6, '2026-12-20', 'Active'], [3, 'Zoho Developer Hiring', 'Member Technical Staff', 8.4, '2026-11-08', 'Completed']] as const).entries()) {
    const drive = await ensure('placementDrive', { tenantId, companyId: companies[ci].id, title }, { jobRole: role, ctcDetails: `₹${ctc} LPA`, ctcNumeric: ctc, driveDate: d(date), deadlineDate: addDays(d(date), -5), requiredCgpa: 6.5, maxBacklogs: i === 1 ? 0 : 1, roundsCount: 3, location: companies[ci].location, status, description: `${role} role. Open to 2025-2029 batch for pre-placement training.` });
    drives.push(drive);
    for (const p of i === 1 ? ['ECE'] : i === 3 ? ['CSE'] : ['CSE', 'ECE']) await ensure('placementDriveEligibility', { tenantId, driveId: drive.id, programId: programs[p].id }, { cohortId: cohorts[p].id });
  }
  const zohoApplicants = students['CSE-A'].slice(0, 4);
  for (const [i, s] of zohoApplicants.entries()) {
    const status = ['Offer issued', 'Rejected', 'Round 2', 'Applied'][i];
    const app = await ensure('placementApplication', { tenantId, driveId: drives[3].id, studentId: s.id }, { currentRound: status, roundNumber: [3, 2, 2, 0][i], status, remarks: i === 1 ? 'Did not clear the coding round.' : null });
    if (status === 'Offer issued') await ensure('placementOffer', { tenantId, studentId: s.id, companyId: companies[3].id, driveId: drives[3].id }, { applicationId: app.id, jobRole: 'Member Technical Staff (Intern + PPO)', ctc: 8.4, offerDate: d('2026-11-12'), offerLetterRef: 'ZOHO/2026/1123', status: 'Offer issued', department: 'CSE' });
  }
  for (const s of students['CSE-B'].slice(0, 3)) await ensure('placementApplication', { tenantId, driveId: drives[0].id, studentId: s.id }, { currentRound: 'Applied', roundNumber: 0, status: 'Applied' });
  await ensure('placementOffer', { tenantId, studentId: students['ECE-A'][0].id, companyId: companies[1].id }, { jobRole: 'Analog Design Intern (off-campus)', ctc: 18, offerDate: d('2026-11-20'), status: 'Accepted', department: 'ECE' });

  const posting = await ensure('internshipPosting', { tenantId, companyName: 'Infosys', roleTitle: 'Full Stack Development Intern' }, { workMode: 'Hybrid', location: 'Hyderabad', stipendAmount: 15000, totalSeats: 5, availableSeats: 3, startDate: d('2026-11-01'), endDate: d('2027-01-31'), milestonesJson: JSON.stringify(['Project plan', 'Mid-term demo', 'Final report']), status: 'Published' });
  const tiPosting = await ensure('internshipPosting', { tenantId, companyName: 'Texas Instruments', roleTitle: 'Embedded Systems Intern' }, { workMode: 'On-site', location: 'Bengaluru', stipendAmount: 40000, totalSeats: 2, availableSeats: 1, startDate: d('2027-01-15'), endDate: d('2027-06-30'), status: 'Published' });
  const zohoPosting = await ensure('internshipPosting', { tenantId, companyName: 'Zoho', roleTitle: 'Summer Product Intern' }, { workMode: 'On-site', location: 'Chennai', stipendAmount: 25000, totalSeats: 4, availableSeats: 4, startDate: d('2027-05-15'), endDate: d('2027-07-15'), status: 'Published' });

  const seedRoadmapForPosting = async (p: any, specs: Array<{ title: string; dueDayOffset: number; weight: number; isMidpointGate?: boolean; tasks: Array<{ title: string; description: string; expectedOutput: string; submissionType: string; dueDayOffset: number; estimatedHours: number }> }>) => {
    const outMilestones: any[] = [];
    for (const [mi, ms] of specs.entries()) {
      const m = await ensure('internshipMilestone', { tenantId, postingId: p.id, order: mi + 1 }, {
        title: ms.title,
        description: `${ms.title} deliverables`,
        dueDate: addDays(p.startDate || d('2026-11-01'), ms.dueDayOffset),
        dueDayOffset: ms.dueDayOffset,
        isMidpointGate: Boolean(ms.isMidpointGate),
        weight: ms.weight,
      });
      outMilestones.push(m);
      for (const [ti, tk] of ms.tasks.entries()) {
        await ensure('internshipTask', { tenantId, postingId: p.id, milestoneId: m.id, sortOrder: ti + 1 }, {
          title: tk.title,
          description: tk.description,
          expectedOutput: tk.expectedOutput,
          submissionType: tk.submissionType,
          dueDayOffset: tk.dueDayOffset,
          estimatedHours: tk.estimatedHours,
          weight: 10,
        });
      }
    }
    return outMilestones;
  };

  const milestones = await seedRoadmapForPosting(posting, [
    {
      title: 'Project plan',
      dueDayOffset: 14,
      weight: 20,
      tasks: [
        { title: 'Architecture & ER Diagram', description: 'Submit the database schema and module architecture PDF.', expectedOutput: 'Architecture PDF', submissionType: 'FILE', dueDayOffset: 7, estimatedHours: 6 },
        { title: 'Repository & Sprint Setup', description: 'Share the Git repository link with initial README and sprint board.', expectedOutput: 'GitHub/GitLab URL', submissionType: 'LINK', dueDayOffset: 14, estimatedHours: 4 },
      ],
    },
    {
      title: 'Mid-term demo',
      dueDayOffset: 45,
      weight: 30,
      isMidpointGate: true,
      tasks: [
        { title: 'Core APIs & UI Build', description: 'Complete primary REST endpoints and frontend screens.', expectedOutput: 'Demo link & screenshots', submissionType: 'LINK', dueDayOffset: 35, estimatedHours: 20 },
        { title: 'Mid-term Progress Reflection', description: 'Write a concise summary of blockers, learnings, and test coverage.', expectedOutput: 'Written reflection', submissionType: 'TEXT', dueDayOffset: 45, estimatedHours: 4 },
      ],
    },
    {
      title: 'Final report',
      dueDayOffset: 90,
      weight: 50,
      tasks: [
        { title: 'Final Project Report', description: 'Upload the signed final internship report PDF.', expectedOutput: 'Final Report PDF', submissionType: 'FILE', dueDayOffset: 85, estimatedHours: 10 },
        { title: 'Final Demo Walkthrough', description: 'Submit a 5-minute product demo video or presentation.', expectedOutput: 'Demo video / recording', submissionType: 'VIDEO', dueDayOffset: 90, estimatedHours: 6 },
      ],
    },
  ]);

  await seedRoadmapForPosting(tiPosting, [
    {
      title: 'Hardware Bring-up & Specs',
      dueDayOffset: 21,
      weight: 30,
      tasks: [
        { title: 'Board Bring-up Log', description: 'Upload UART boot log and pin-mux verification report.', expectedOutput: 'PDF Report', submissionType: 'FILE', dueDayOffset: 21, estimatedHours: 12 },
      ],
    },
    {
      title: 'Firmware Midpoint Review',
      dueDayOffset: 60,
      weight: 35,
      isMidpointGate: true,
      tasks: [
        { title: 'Interrupt & DMA Driver PR', description: 'Share pull request link for driver implementation.', expectedOutput: 'PR URL', submissionType: 'LINK', dueDayOffset: 60, estimatedHours: 24 },
      ],
    },
    {
      title: 'Final Validation Report',
      dueDayOffset: 120,
      weight: 35,
      tasks: [
        { title: 'Power & Timing Sign-off', description: 'Upload final benchmark and validation report.', expectedOutput: 'Sign-off PDF', submissionType: 'FILE', dueDayOffset: 120, estimatedHours: 16 },
      ],
    },
  ]);

  await seedRoadmapForPosting(zohoPosting, [
    {
      title: 'Product Discovery & Wireframes',
      dueDayOffset: 14,
      weight: 30,
      tasks: [
        { title: 'User Flow & Wireframes', description: 'Share Figma or PDF wireframes for the assigned feature.', expectedOutput: 'Design link', submissionType: 'LINK', dueDayOffset: 14, estimatedHours: 10 },
      ],
    },
    {
      title: 'Midpoint Feature Demo',
      dueDayOffset: 35,
      weight: 35,
      isMidpointGate: true,
      tasks: [
        { title: 'Working Prototype', description: 'Upload test report and staging walkthrough.', expectedOutput: 'Prototype PDF', submissionType: 'FILE', dueDayOffset: 35, estimatedHours: 20 },
      ],
    },
    {
      title: 'Final Release & Summary',
      dueDayOffset: 60,
      weight: 35,
      tasks: [
        { title: 'Release Notes & Learnings', description: 'Submit final release summary notes.', expectedOutput: 'Summary text', submissionType: 'TEXT', dueDayOffset: 60, estimatedHours: 6 },
      ],
    },
  ]);
  await ensure('internshipApplication', { tenantId, postingId: tiPosting.id, studentId: students['CSE-A'][0].id }, { status: 'Selected', remarks: 'Cleared the technical interview.' });
  for (const [i, s] of [students['CSE-A'][0], students['CSE-A'][4], students['CSE-A'][5]].entries()) {
    const status = ['Accepted', 'Selected', 'Applied'][i];
    const ia = await ensure('internshipApplication', { tenantId, postingId: posting.id, studentId: s.id }, { mentorStaffId: i < 2 ? staff[`${CODE}-T003`].id : null, status, remarks: i === 0 ? 'Working on the attendance module project.' : null });
    if (i === 0) {
      await ensure('internshipMilestoneSubmission', { tenantId, applicationId: ia.id, milestoneId: milestones[0].id }, { studentId: s.id, note: 'Project plan with timeline and tech stack.', status: 'Reviewed', score: 18, feedback: 'Clear plan. Add test strategy.', reviewedByStaffId: staff[`${CODE}-T003`].id, reviewedAt: d('2026-11-18') });
      await ensure('internshipMilestoneSubmission', { tenantId, applicationId: ia.id, milestoneId: milestones[1].id }, { studentId: s.id, note: 'Demo video and source link.', status: 'Submitted' });
      await ensure('internshipSupervisorToken', { tenantId, applicationId: ia.id }, { tokenHash: crypto.createHash('sha256').update(`seed-supervisor-${ia.id}`).digest('hex'), supervisorName: 'Rajesh Kumar (Infosys)', supervisorEmail: 'rajesh.kumar@infosys.com', expiresAt: d('2027-02-28') });
    }
  }
  for (const s of students['CSE-A'].slice(0, 3)) {
    await ensure('studentCareerProfile', { tenantId, studentId: s.id }, {
      educationJson: [{ degree: 'B.Tech CSE', institution: tenant.name, year: '2025-2029', score: '8.4 CGPA' }, { degree: 'Intermediate (MPC)', institution: 'Narayana Junior College', year: '2025', score: '96%' }],
      skillsJson: ['Java', 'Python', 'Data Structures', 'SQL', 'React'], projectsJson: [{ title: 'Campus Bus Tracker', description: 'Live bus location app using GPS feeds.', link: 'https://github.com/example/bus-tracker' }],
      experienceJson: [], certificationsJson: [{ name: 'NPTEL - Programming in Java', issuer: 'IIT Kharagpur', year: '2026' }], portfolioJson: { headline: 'Aspiring software engineer', about: 'I enjoy building useful apps.' },
      isPortfolioPublic: s === students['CSE-A'][0], portfolioSlug: s === students['CSE-A'][0] ? `${CODE.toLowerCase()}-${s.firstName.toLowerCase()}-${s.rollNumber.toLowerCase()}` : null,
    });
  }

  // ---------------- student self-service records
  for (const [i, s] of students['CSE-A'].slice(0, 4).entries()) {
    const status = ['Approved', 'Pending', 'Rejected', 'Approved'][i];
    await ensure('studentLeaveRequest', { tenantId, studentId: s.id, reason: ['Fever and doctor visit', 'Sister wedding', 'Personal work', 'Inter-college sports meet'][i] }, { sectionId: s.sectionId, fromDate: d(['2026-11-12', '2026-12-04', '2026-11-20', '2026-11-26'][i]), toDate: d(['2026-11-13', '2026-12-05', '2026-11-20', '2026-11-27'][i]), sessions: 'FULL', status, decidedByStaffId: status === 'Pending' ? null : staff[`${CODE}-T002`].id, decidedAt: status === 'Pending' ? null : d('2026-11-11'), decisionNote: status === 'Rejected' ? 'Please attend; internal lab exam that day.' : status === 'Approved' ? 'Approved.' : null });
  }
  for (const [i, s] of allStudents.slice(0, 4).entries()) {
    const status = ['Approved', 'Pending', 'Approved', 'Rejected'][i];
    await ensure('studentCertificateRequest', { tenantId, studentId: s.id, certificateType: ['Bonafide Certificate', 'Study Certificate', 'Bonafide Certificate', 'Transfer Certificate'][i] }, { reason: ['Bank education loan', 'Passport application', 'Scholarship renewal', 'Not studying further'][i], paymentStatus: 'Free', status, certificateNumber: status === 'Approved' ? `CERT-${1001 + i}` : null, issuedByStaffId: status === 'Approved' ? staff[`${CODE}-S005`].id : null, issuedAt: status === 'Approved' ? d('2026-11-22') : null, issuedDate: status === 'Approved' ? d('2026-11-22') : null, rejectReason: status === 'Rejected' ? 'TC is issued only after course completion or withdrawal approval.' : null });
  }
  for (const [i, [cat2, subject, desc, status]] of ([['Infrastructure', 'Projector not working in CSE-201', 'The projector in room CSE-201 has not worked for a week.', 'Resolved'], ['Transport', 'Bus R-02 arrives late', 'Bus R-02 has reached campus after 9:15 three days this week.', 'In Progress'], ['Hostel', 'Water supply in G block', 'No hot water in the mornings.', 'In Progress']] as const).entries()) {
    await ensure('studentComplaint', { tenantId, studentId: allStudents[i * 3].id, subject }, { category: cat2, description: desc, status, resolutionRemarks: status === 'Resolved' ? 'Projector lamp replaced on 24 Nov.' : null, resolvedAt: status === 'Resolved' ? d('2026-11-24') : null });
  }
  for (const [i, s] of students['CSE-A'].slice(0, 6).entries()) {
    const code = ['CS301', 'CS302', 'CS303'][i % 3];
    await ensure('studentFeedback', { tenantId, studentId: s.id, subjectId: subjects[code].id }, { subjectName: subjects[code].name, facultyName: staffName(TEACHING['CSE-A'][code]), rating: [5, 4, 4, 3, 5, 4][i], comments: ['Explains concepts clearly.', 'More problem solving in class would help.', 'Good pace.', 'Please share slides earlier.', 'Excellent lab sessions.', 'Helpful during doubts.'][i], isAnonymous: i % 2 === 0 });
  }
  for (const [title, category, tag, desc, date] of [
    ['End semester examination timetable released', 'Examination', 'Exam', 'The timetable for the December 2026 end semester examinations is published. Download hall tickets from the portal from 8 December.', '2026-11-25'],
    ['Infosys campus drive registrations open', 'Placement Cell', 'Placement', 'Eligible B.Tech students can register for the Infosys drive on 12 December before 7 December.', '2026-11-27'],
    ['College closed on 14 November', 'All Students', 'Holiday', "The college remains closed on 14 November on account of Children's Day celebrations at the district level.", '2026-11-10'],
    ['Hackathon 2026 - team registrations', 'CSE Department', 'Event', 'Form teams of up to four members and register with Prof. Arjun Menon by 5 December.', '2026-11-28'],
  ] as const) {
    await ensure('academicNotice', { tenantId, title }, { category, tag, tagColor: tag === 'Exam' ? '#DC2626' : tag === 'Placement' ? '#2563EB' : '#7C3AED', description: desc, publishedAt: d(date) });
  }
  const weak = allStudents.find((s) => absentProne.has(s.id));
  if (weak) {
    await ensure('attendanceCondonation', { tenantId, studentId: weak.id, subjectId: (weak.programId === programs.CSE.id ? subjects.CS303 : subjects.EC303).id, academicYear: AY, semester: '3' }, { pctAtApproval: 68.5, reason: 'Hospitalised for 8 days in October; medical certificate verified.', approvedByUserId: admin.id, approvedAt: d('2026-11-26') });
  }
  for (const [i, [cat3, remark]] of ([['ATTENDANCE', 'Attendance has dropped below 75% in Discrete Mathematics. Please ensure regular attendance.'], ['ACADEMIC', 'Scored well in Mid Term 1. Keep it up.'], ['COMMENDATION', 'Represented the college in the inter-college coding contest.']] as const).entries()) {
    const st = i === 0 && weak ? weak : students['CSE-A'][i];
    await ensure('parentRemark', { tenantId, studentId: st.id, remark }, { staffId: staff[CLASS_TEACHER['CSE-A']].id, category: cat3, isRead: i === 2 });
  }

  // ---------------- LMS (college-authored course + a licensed course from a college creator)
  const lessonsFor = (prefix: string) => [
    { title: `${prefix}: Introduction`, contentType: 'VIDEO', videoProvider: 'youtube', videoRef: 'RBSGKlAvoiM', videoUrl: 'https://www.youtube-nocookie.com/embed/RBSGKlAvoiM', durationSec: 600, durationMinutes: 10 },
    { title: `${prefix}: Reading notes`, contentType: 'ARTICLE', textContent: `<h3>${prefix}</h3><p>Key ideas, definitions and worked examples for this module.</p>`, durationMinutes: 8 },
    { title: `${prefix}: Check your understanding`, contentType: 'QUIZ', quizJson: { questions: [{ q: 'Which structure is LIFO?', options: ['Queue', 'Stack'], answer: 1 }] }, durationMinutes: 5 },
  ];
  async function course(slug: string, base: any, modules: string[]) {
    const c = await ensure('lmsCourse', { tenantId: base.tenantId ?? null, slug }, base);
    for (const [mi, mTitle] of modules.entries()) {
      const m = await ensure('lmsCourseModule', { courseId: c.id, order: mi + 1 }, { tenantId: base.tenantId ?? null, title: mTitle });
      for (const [li, l] of lessonsFor(mTitle).entries()) await ensure('lmsCourseLesson', { moduleId: m.id, order: li + 1 }, { tenantId: base.tenantId ?? null, ...l });
    }
    return c;
  }
  const dsCourse = await course('data-structures-made-easy', { tenantId, title: 'Data Structures Made Easy', description: 'Self-paced course covering arrays, lists, stacks, queues and trees with short videos and quizzes.', category: 'Computer Science', level: 'Beginner', authorUserId: staffUserId(`${CODE}-T002`), instructorId: staff[`${CODE}-T002`].id, isPublished: true, status: 'Published', submittedAt: d('2026-08-01'), reviewedAt: d('2026-08-03'), publishedAt: d('2026-08-03') }, ['Linear structures', 'Trees']);
  await course('dbms-sql-practice', { tenantId, title: 'SQL Practice Lab', description: 'Hands-on SQL exercises from basic SELECT to joins and sub-queries.', category: 'Computer Science', level: 'Intermediate', authorUserId: staffUserId(`${CODE}-T001`), isPublished: false, status: 'In review', submittedAt: d('2026-11-26') }, ['Basic queries']);
  await course('java-oop-essentials', { tenantId, title: 'Java OOP Essentials', description: 'Classes, inheritance, interfaces and collections with short exercises.', category: 'Computer Science', level: 'Beginner', authorUserId: staffUserId(`${CODE}-T003`), instructorId: staff[`${CODE}-T003`].id, isPublished: true, status: 'Published', submittedAt: d('2026-09-01'), reviewedAt: d('2026-09-03'), publishedAt: d('2026-09-03') }, ['Classes and objects', 'Inheritance']);
  await course('verilog-basics', { tenantId, title: 'Verilog Basics', description: 'Draft course on hardware description with Verilog.', category: 'Electronics', level: 'Beginner', authorUserId: staffUserId(`${CODE}-T006`), isPublished: false, status: 'Draft' }, ['Modules and ports']);
  let creator = await prisma.contentCreator.findUnique({ where: { email: `creator@${DOMAIN}` } });
  if (!creator) {
    creator = await prisma.contentCreator.create({ data: { name: `${COLLEGE_NAME} Content Studio`, email: `creator@${DOMAIN}`, passwordHash, phone: '9100000400', bio: 'In-house content team.', status: 'active', tenantId } });
    count('contentCreator');
  }
  logins.push({ role: 'Content creator (creator login page)', name: creator.name, login: creator.email });
  const softSkills = await course('communication-skills-for-engineers', { tenantId: null, title: 'Communication Skills for Engineers', description: 'Presentations, emails and interview communication.', category: 'Soft Skills', level: 'Beginner', creatorId: creator.id, isPublished: true, status: 'Published', submittedAt: d('2026-07-01'), reviewedAt: d('2026-07-04'), publishedAt: d('2026-07-04') }, ['Professional emails', 'Interview answers']);
  await ensure('lmsCourseLicense', { courseId: softSkills.id, tenantId }, { assignedBy: 'Seed script', status: 'Active' });
  const dsLessons = await prisma.lmsCourseLesson.findMany({ where: { module: { courseId: dsCourse.id } }, orderBy: [{ module: { order: 'asc' } }, { order: 'asc' }] });
  for (const [i, s] of students['CSE-A'].slice(0, 6).entries()) {
    const done = Math.min(dsLessons.length, [6, 4, 2, 1, 0, 3][i]);
    const pct = Math.round((done / dsLessons.length) * 100);
    await ensure('lmsCourseEnrollment', { tenantId, courseId: dsCourse.id, studentId: s.id }, { progressPct: pct, status: pct >= 100 ? 'COMPLETED' : 'IN_PROGRESS', completedAt: pct >= 100 ? d('2026-11-20') : null });
    for (const l of dsLessons.slice(0, done)) await ensure('lmsLessonProgress', { tenantId, studentId: s.id, lessonId: l.id }, { courseId: dsCourse.id, secondsWatched: l.durationSec || 300, lastPositionSeconds: l.durationSec || 300, lastHeartbeatAt: d('2026-11-20T10:00:00.000Z'), completedAt: d('2026-11-20T10:00:00.000Z') });
  }
  for (const s of students['CSE-A'].slice(0, 2)) await ensure('lmsCourseEnrollment', { tenantId, courseId: softSkills.id, studentId: s.id }, { progressPct: 0, status: 'IN_PROGRESS' });

  // =====================================================================================
  // Every student (and parent) gets data on every page of their portal.
  // The roll number 25VT1A0512 is kept without hostel/transport so those request flows can be tried.
  // The main test student 25VT1A0501 is left free to apply where the Postman collection applies.
  // =====================================================================================
  const requestDemo = students['CSE-A'][SECTION_SIZE['CSE-A'] - 1];
  const progOf = (s: any) => (s.programId === programs.CSE.id ? 'CSE' : 'ECE');
  const sectionOf = (s: any) => Object.keys(students).find((k) => students[k].some((x) => x.id === s.id))!;

  // Parents for every student (first ones were created above).
  for (const key of Object.keys(students)) {
    for (const st of students[key].slice(6)) {
      const email = st.parentEmail || `parent.${st.rollNumber.toLowerCase()}@gmail.com`;
      let pu = await prisma.user.findFirst({ where: { tenantId, email } });
      if (!pu) {
        pu = await prisma.user.create({ data: { tenantId, role: 'PARENT', name: st.parentName || `Parent of ${st.firstName}`, email, phone: st.parentPhone, passwordHash, studentId: st.id, status: 'active' } });
        count('user');
      }
      if (pu.role !== 'PARENT') continue;
      await ensure('parentProfile', { tenantId, studentId: st.id, email }, { userId: pu.id, fatherName: pu.name, motherName: `${FIRST_F[(st.rollNumber.length + key.length) % FIRST_F.length]} ${st.lastName}`, phone: st.parentPhone || '9700000000', occupation: 'Business', relationship: 'Father' });
    }
  }

  // LMS: an ECE course, and every student enrolled in their courses with real progress.
  const ssCourse = await course('signals-and-systems-primer', { tenantId, title: 'Signals and Systems Primer', description: 'Short videos on signals, LTI systems and convolution with practice quizzes.', category: 'Electronics', level: 'Beginner', authorUserId: staffUserId(`${CODE}-T005`), instructorId: staff[`${CODE}-T005`].id, isPublished: true, status: 'Published', submittedAt: d('2026-08-10'), reviewedAt: d('2026-08-12'), publishedAt: d('2026-08-12') }, ['Signals', 'LTI systems']);
  const javaCourse = await prisma.lmsCourse.findFirst({ where: { tenantId, slug: 'java-oop-essentials' } });
  const lessonCache: Record<string, any[]> = {};
  const lessonsOf = async (courseId: string) => (lessonCache[courseId] ||= await prisma.lmsCourseLesson.findMany({ where: { module: { courseId } }, orderBy: [{ module: { order: 'asc' } }, { order: 'asc' }] }));
  const enrol = async (s: any, c: any, done: number) => {
    if (!c) return;
    const lessons = await lessonsOf(c.id);
    const n = Math.min(lessons.length, done);
    const pct = lessons.length ? Math.round((n / lessons.length) * 100) : 0;
    await ensure('lmsCourseEnrollment', { tenantId, courseId: c.id, studentId: s.id }, { progressPct: pct, status: pct >= 100 ? 'COMPLETED' : 'IN_PROGRESS', completedAt: pct >= 100 ? d('2026-11-25') : null });
    for (const l of lessons.slice(0, n)) {
      await ensure('lmsLessonProgress', { tenantId, studentId: s.id, lessonId: l.id }, { courseId: c.id, secondsWatched: l.durationSec || 300, lastPositionSeconds: l.durationSec || 300, lastHeartbeatAt: d('2026-11-25T10:00:00.000Z'), completedAt: d('2026-11-25T10:00:00.000Z') });
    }
  };
  for (const [i, s] of allStudents.entries()) {
    if (progOf(s) === 'CSE') {
      await enrol(s, dsCourse, i % 7);
      await enrol(s, javaCourse, (i * 3) % 7);
    } else {
      await enrol(s, ssCourse, i % 7);
    }
    await enrol(s, softSkills, i % 5);
  }

  // CBT: a published ECE quiz, and attempts for most students.
  const ecQuiz = await ensure('cbtQuiz', { tenantId, title: 'Signals and Systems - Weekly Quiz 1' }, { subjectId: subjects.EC301.id, cohortId: cohorts.ECE.id, description: 'Ten minute quiz on signal properties.', durationMinutes: 10, totalMarks: 10, passMarks: 4, isPublished: true });
  for (const [i, [text, opts, correct]] of ([
    ['A signal x(t) = x(-t) is called', ['Odd', 'Even', 'Periodic', 'Causal'], 1],
    ['The unit impulse response fully describes which systems?', ['All systems', 'Non-linear systems', 'LTI systems', 'Time-varying systems'], 2],
  ] as const).entries()) {
    await ensure('cbtQuizQuestion', { quizId: ecQuiz.id, order: i + 1 }, { questionText: text, optionsJson: JSON.stringify(opts), correctOption: correct, points: 5, explanation: `Correct answer: ${opts[correct]}.` });
  }
  for (const [i, s] of allStudents.entries()) {
    const ece = progOf(s) === 'ECE';
    const q = ece ? ecQuiz : quiz;
    if (i % 6 === 5) continue; // a few students still have the quiz pending
    const pct = [100, 75, 50, 25, 75, 100][i % 6];
    const max = ece ? 10 : 20;
    await ensure('cbtExamSession', { tenantId, studentId: s.id, quizId: q.id }, { title: q.title, examType: 'ONLINE_CBT', totalDurationMinutes: 10, remainingSeconds: 0, answersJson: '{}', status: 'SUBMITTED', score: pct, totalQuestions: ece ? 2 : 4, lastHeartbeat: d('2026-11-21T10:08:00.000Z'), submittedAt: d('2026-11-21T10:08:00.000Z'), marksObtained: (pct / 100) * max, maxMarks: max, passed: pct >= 40 });
  }

  // Exams: every student registered for the December exams; students with backlogs registered for supplementary.
  for (const [i, s] of allStudents.entries()) {
    await ensure('studentExamRegistration', { tenantId, studentId: s.id, examId: endSem3.id }, { examName: endSem3.title, examType: 'REGULAR', feeStatus: 'Pending', status: 'Pending' });
    void i;
  }
  const backlogStudents = await prisma.examBacklog.findMany({ where: { tenantId, examId: endSem2.id }, select: { studentId: true }, distinct: ['studentId'] });
  for (const b of backlogStudents) {
    if (b.studentId === mainStudent.id) continue;
    await ensure('studentExamRegistration', { tenantId, studentId: b.studentId, examId: supply.id }, { examName: supply.title, examType: 'SUPPLEMENTARY', feeStatus: 'Pending', status: 'Pending' });
  }

  // Placements and internships: everyone has at least one application.
  const tcsDrive = drives[2];
  const tiDrive = drives[1];
  const zohoSummer = await prisma.internshipPosting.findFirst({ where: { tenantId, companyName: 'Zoho', roleTitle: 'Summer Product Intern' } });
  const roundCycle = ['Applied', 'Shortlisted', 'Round 2', 'Rejected', 'Offer issued'];
  for (const [i, s] of allStudents.entries()) {
    if (s.id === mainStudent.id) continue;
    const status = roundCycle[i % roundCycle.length];
    const app = await ensure('placementApplication', { tenantId, driveId: tcsDrive.id, studentId: s.id }, { currentRound: status, roundNumber: roundCycle.indexOf(status), status, remarks: status === 'Rejected' ? 'Did not clear the aptitude round.' : null });
    if (status === 'Offer issued') {
      await ensure('placementOffer', { tenantId, studentId: s.id, companyId: companies[2].id, driveId: tcsDrive.id }, { applicationId: app.id, jobRole: 'Assistant System Engineer', ctc: 3.6, offerDate: d('2026-11-28'), offerLetterRef: `TCS/2026/${1000 + i}`, status: 'Offer issued', department: progOf(s) });
    }
    if (progOf(s) === 'ECE') await ensure('placementApplication', { tenantId, driveId: tiDrive.id, studentId: s.id }, { currentRound: 'Applied', roundNumber: 0, status: i % 2 ? 'Applied' : 'Rejected' });
    const iStatus = ['Applied', 'Selected', 'Accepted', 'Rejected'][i % 4];
    const target = i % 3 === 0 && zohoSummer ? zohoSummer : progOf(s) === 'ECE' ? tiPosting : posting;
    const ia = await ensure('internshipApplication', { tenantId, postingId: target.id, studentId: s.id }, { status: iStatus, mentorStaffId: iStatus === 'Accepted' ? staff[progOf(s) === 'ECE' ? `${CODE}-T006` : `${CODE}-T003`].id : null });
    if (iStatus === 'Accepted' && target.id === posting.id) {
      await ensure('internshipMilestoneSubmission', { tenantId, applicationId: ia.id, milestoneId: milestones[0].id }, { studentId: s.id, note: 'Project plan and timeline.', status: 'Reviewed', score: 16, feedback: 'Good plan.', reviewedByStaffId: staff[`${CODE}-T003`].id, reviewedAt: d('2026-11-18') });
    }
  }

  // An off-campus offer for the main test student (answered from the Offers list, not a drive).
  await ensure('placementOffer', { tenantId, studentId: mainStudent.id, companyId: companies[1].id, driveId: null }, { jobRole: 'Embedded Software Engineer (off-campus)', ctc: 12, offerDate: d('2026-11-30'), offerLetterRef: 'TI/OFF/2026/0501', status: 'Offer issued', department: 'CSE' });

  // Career profile for every student.
  for (const [i, s] of allStudents.entries()) {
    const ece = progOf(s) === 'ECE';
    await ensure('studentCareerProfile', { tenantId, studentId: s.id }, {
      educationJson: [{ degree: `B.Tech ${progOf(s)}`, institution: tenant.name, year: '2025-2029', score: `${(7 + (i % 3) * 0.6).toFixed(1)} CGPA` }, { degree: 'Intermediate (MPC)', institution: pick(['Narayana Junior College', 'Sri Chaitanya Junior College', 'FIITJEE Junior College']), year: '2025', score: `${88 + (i % 10)}%` }],
      skillsJson: ece ? ['Verilog', 'MATLAB', 'Embedded C', 'Circuit Design'] : ['Java', 'Python', 'SQL', i % 2 ? 'React' : 'Data Structures'],
      projectsJson: [{ title: ece ? 'Smart Energy Meter' : 'Library Management App', description: ece ? 'IoT meter that reports usage to a dashboard.' : 'Issue/return tracker with fines.', link: 'https://github.com/example/project' }],
      experienceJson: [], certificationsJson: [{ name: ece ? 'NPTEL - Digital Circuits' : 'NPTEL - Programming in Java', issuer: 'NPTEL', year: '2026' }],
      portfolioJson: { headline: ece ? 'Aspiring hardware engineer' : 'Aspiring software engineer', about: 'Final-year goal: a strong project portfolio.' },
      isPortfolioPublic: false,
    });
  }

  // Requests and feedback for every student.
  const certTypes = ['Bonafide Certificate', 'Study Certificate', 'Conduct Certificate', 'Bonafide Certificate'];
  const certStatus = ['Approved', 'Pending', 'Approved', 'Rejected'];
  const leaveReasons = ['Fever', 'Family function', 'Sports meet', 'Personal work'];
  const leaveStatus = ['Approved', 'Pending', 'Approved', 'Rejected'];
  const complaintSet = [
    ['Infrastructure', 'Wi-Fi drops in the library', 'Internet disconnects every few minutes in the reading hall.'],
    ['Academic', 'Lab manual not available', 'Printed lab manuals ran out for our section.'],
    ['Transport', 'Bus stop timing', 'The bus leaves the stop two minutes early.'],
    ['Hostel', 'Mess food quality', 'Dinner is served cold on most days.'],
  ];
  for (const [i, s] of allStudents.entries()) {
    const key = sectionOf(s);
    const ct = staff[CLASS_TEACHER[key]];
    const cs = certStatus[i % 4];
    await ensure('studentCertificateRequest', { tenantId, studentId: s.id, certificateType: certTypes[i % 4] }, { reason: 'Required for a scholarship application.', paymentStatus: 'Free', status: cs, certificateNumber: cs === 'Approved' ? `CERT-${2001 + i}` : null, issuedByStaffId: cs === 'Approved' ? staff[`${CODE}-S005`].id : null, issuedAt: cs === 'Approved' ? d('2026-11-24') : null, issuedDate: cs === 'Approved' ? d('2026-11-24') : null, rejectReason: cs === 'Rejected' ? 'Please collect the fee clearance first.' : null });
    const ls = leaveStatus[(i + 1) % 4];
    const from = addDays(d('2026-11-02'), (i * 3) % 24);
    await ensure('studentLeaveRequest', { tenantId, studentId: s.id, reason: leaveReasons[i % 4] }, { sectionId: s.sectionId, fromDate: from, toDate: addDays(from, i % 2), sessions: 'FULL', status: ls, decidedByStaffId: ls === 'Pending' ? null : ct.id, decidedAt: ls === 'Pending' ? null : addDays(from, -1), decisionNote: ls === 'Rejected' ? 'Internal exam on that day.' : ls === 'Approved' ? 'Approved.' : null });
    const [cat4, subj, desc] = complaintSet[i % 4];
    const resolved = i % 3 === 0;
    await ensure('studentComplaint', { tenantId, studentId: s.id, subject: subj }, { category: cat4, description: desc, status: resolved ? 'Resolved' : i % 3 === 1 ? 'In Progress' : 'Open', resolutionRemarks: resolved ? 'Fixed by the maintenance team.' : null, resolvedAt: resolved ? d('2026-11-26') : null });
    for (const code of Object.keys(TEACHING[key]).slice(0, 2)) {
      await ensure('studentFeedback', { tenantId, studentId: s.id, subjectId: subjects[code].id }, { subjectName: subjects[code].name, facultyName: staffName(TEACHING[key][code]), rating: 3 + ((i + code.length) % 3), comments: pick(['Clear explanations.', 'More practice problems please.', 'Good pace.', 'Helpful in doubts.']), isAnonymous: i % 2 === 0 });
    }
  }

  // Hostel / transport: everyone who is not a hosteller and not waiting on a request gets a bus pass (except the request demo student).
  const hostelFeeTitle = `Hostel fee (${AY})`;
  const busFeeTitle = `Transport fee (${AY})`;
  const waiting = new Set([...hostelReqStudents, transportReq].filter(Boolean).map((s: any) => s.id));
  for (const [i, s] of allStudents.entries()) {
    if (hostellers.includes(s) || waiting.has(s.id) || s.id === requestDemo.id) continue;
    const active = await prisma.transportSubscription.findFirst({ where: { tenantId, studentId: s.id, status: 'Active' } });
    if (!active) {
      const stop = stops[i % stops.length];
      const pass = await nextSeq('transport_pass_number_seq');
      await prisma.transportSubscription.create({ data: { tenantId, studentId: s.id, routeId: stop.routeId, stopId: stop.id, academicYear: AY, rfidCardNo: `RFID-${6000 + i}`, feeStatus: i % 3 ? 'Paid' : 'Pending', annualFee: Number(stop.stopFee), validTill: d('2027-05-31'), status: 'Active', passNumber: `PASS-2026-${String(pass).padStart(6, '0')}` } });
      count('transportSubscription');
    }
  }
  // Hostel and bus fee invoices for the students who use them.
  for (const [i, s] of allStudents.entries()) {
    const isHosteller = hostellers.includes(s);
    const sub = isHosteller ? null : await prisma.transportSubscription.findFirst({ where: { tenantId, studentId: s.id, status: 'Active' } });
    if (!isHosteller && !sub) continue;
    const title = isHosteller ? hostelFeeTitle : busFeeTitle;
    if (await prisma.studentInvoice.findFirst({ where: { tenantId, studentId: s.id, title } })) continue;
    const total = isHosteller ? 54000 : Number(sub!.annualFee);
    const paid = i % 3 === 0 ? 0 : total;
    const seq = await nextSeq('invoice_number_seq');
    const inv = await prisma.studentInvoice.create({ data: { tenantId, studentId: s.id, invoiceNumber: `INV-2026-${String(seq).padStart(6, '0')}`, title, academicYear: AY, semester: '3', totalAmount: total, paidAmount: paid, balanceAmount: total - paid, dueDate: d('2026-08-31'), status: paid ? 'PAID' : 'PENDING' } });
    count('studentInvoice');
    if (paid) {
      await prisma.feePayment.create({ data: { tenantId, invoiceId: inv.id, receiptNumber: `RCP-FEE-2026-${inv.invoiceNumber.slice(-6)}`, amountPaid: paid, paymentMode: 'UPI', transactionRef: `UTR${between(100000000, 999999999)}`, paidAt: d('2026-08-20') } });
      count('feePayment');
    }
  }

  // Library: every student is a member; most have a book.
  for (const [i, s] of allStudents.entries()) {
    await ensure('libraryMember', { tenantId, studentId: s.id }, { cardNo: `LIB-S-${String(100 + i).padStart(4, '0')}`, memberType: 'student', maxBooksAllowed: 3, validTill: d('2029-05-31') });
    if (i % 4 === 3 || i < 10) continue;
    const book = bookRows[i % bookRows.length];
    const exists = await prisma.libraryIssue.findFirst({ where: { tenantId, studentId: s.id } });
    if (!exists) {
      const returned = i % 3 === 0;
      await prisma.libraryIssue.create({ data: { tenantId, bookId: book.id, studentId: s.id, issueDate: d('2026-11-16'), dueDate: d('2026-11-30'), returnDate: returned ? d('2026-11-27') : null, fineAmount: 0, status: returned ? 'RETURNED' : 'ISSUED' } });
      if (!returned) await prisma.libraryBook.update({ where: { id: book.id }, data: { availableCopies: { decrement: 1 } } });
      count('libraryIssue');
    }
  }

  // Remarks to parents for every student, from their class teacher.
  for (const [i, s] of allStudents.entries()) {
    const key = sectionOf(s);
    const [c5, text] = absentProne.has(s.id)
      ? ['ATTENDANCE', 'Attendance is below 75% in two subjects. Please ensure regular attendance.']
      : (i % 2 ? ['ACADEMIC', 'Good progress in internal assessments this semester.'] : ['COMMENDATION', 'Actively participates in class and lab sessions.']);
    await ensure('parentRemark', { tenantId, studentId: s.id, staffId: staff[CLASS_TEACHER[key]].id, category: c5 }, { remark: text, isRead: i % 3 === 0 });
  }

  // ---------------- notifications, broadcasts, logs
  const broadcast = await ensure('notificationBroadcast', { tenantId, title: 'Fee payment reminder' }, { message: 'Semester 3 fee is due. Please clear pending dues before 10 December to avoid a late fee.', audience: 'STUDENTS', targetLabel: 'All students', senderUserId: admin.id, senderName: admin.name, sentCount: allStudents.length });
  const notify = async (userId: string, title: string, message: string, type = 'info', extra: any = {}) => {
    const exists = await prisma.notification.findFirst({ where: { tenantId, userId, title } });
    if (!exists) {
      await prisma.notification.create({ data: { tenantId, userId, title, message, type, ...extra } });
      count('notification');
    }
  };
  for (const s of allStudents) if (s.userId) await notify(s.userId, 'Fee payment reminder', broadcast.message, 'warning', { broadcastId: broadcast.id });
  for (const s of allStudents) {
    if (!s.userId) continue;
    await notify(s.userId, 'Hall tickets on 8 December', 'Hall tickets for the December end semester exams will be available in the portal from 8 December.', 'academic');
    await notify(s.userId, 'Assignment due soon', 'Assignment 2 is due on 10 December. Submit it from Assessments & Assignments.', 'warning');
    if (absentProne.has(s.id)) await notify(s.userId, 'Attendance warning', 'Your attendance is below the required 75% in some subjects.', 'danger');
  }
  const parentUsersAll = await prisma.parentProfile.findMany({ where: { tenantId, userId: { not: null } }, select: { userId: true, studentId: true } });
  for (const pp of parentUsersAll) {
    await notify(pp.userId!, 'Fee payment reminder', 'Semester 3 fee is due. Please clear pending dues before 10 December.', 'warning');
    if (absentProne.has(pp.studentId)) await notify(pp.userId!, 'Attendance warning for your ward', 'Your ward\'s attendance is below 75% in some subjects.', 'danger');
  }
  const firstStu = students['CSE-A'][0];
  await notify(firstStu.userId, 'Leave Request Approved', 'Your leave from 12 Nov to 13 Nov was approved by your class teacher.', 'success');
  await notify(firstStu.userId, 'Placement Update: Zoho', 'Your application for Member Technical Staff moved to: Offer issued.', 'info');
  await notify(firstStu.userId, 'Assignment graded', 'Data Structures - Assignment 1 has been graded.', 'academic', { isRead: true });
  for (const pu of parentUsers.slice(0, 2)) await notify(pu.user.id, 'Remark from class teacher', 'A new remark has been added for your ward. Open the parent portal to read it.', 'academic');
  await notify(staffUserId(`${CODE}-T002`), 'Leave request pending', '1 student leave request is waiting for your decision.', 'warning');
  await notify(staffUserId(`${CODE}-T001`), 'Course awaiting review', '"SQL Practice Lab" was submitted for review in the course studio.', 'lms');
  for (const s of STAFF) {
    const uid = staff[s.code].userId;
    if (uid) await notify(uid, 'Welcome to UniLMS', `Your ${s.type === 'Teaching' ? 'faculty' : 'staff'} account is ready. Check your timetable and pending tasks from the dashboard.`, 'info');
  }
  await notify(staffUserId(`${CODE}-T003`), 'Hackathon coordination', 'You are coordinating Hackathon 2026 registrations. Deadline 5 December.', 'academic');
  await notify(admin.id, 'Subscription active', 'Your UniLMS subscription is active until 31 Dec 2027.', 'info');
  await ensure('activityLog', { tenantId, action: 'Seed data loaded' }, { user: 'Seed script', details: 'Developer test data was added for this institution.', type: 'info' });
  for (const [module, sub, action, label] of [['Students', 'Student Directory', 'CREATE', 'Seed: student roster'], ['Academics', 'Subject Allocation', 'CREATE', 'Seed: faculty allocations'], ['Fees', 'Invoices', 'CREATE', 'Seed: semester 3 invoices']] as const) {
    await ensure('auditLog', { tenantId, module, recordLabel: label }, { subModule: sub, action, performedBy: 'Seed script', ipAddress: '127.0.0.1', userAgent: 'seed-demo-college' });
  }

  // ---------------- college settings (Settings screens)
  const setting = async (key: string, value: any) => {
    const full = `${tenantId}:${key}`;
    if (!(await prisma.platformSetting.findUnique({ where: { key: full } }))) {
      await prisma.platformSetting.create({ data: { key: full, value } });
      count('platformSetting');
    }
  };
  // Repair: an earlier version of this script saved three settings in the wrong shape. Replace only those exact seeded values.
  const repair = async (key: string, isOldSeed: (v: any) => boolean, value: any) => {
    const full = `${tenantId}:${key}`;
    const row = await prisma.platformSetting.findUnique({ where: { key: full } });
    if (row && isOldSeed(row.value)) {
      await prisma.platformSetting.update({ where: { key: full }, data: { value } });
      count('platformSetting (repaired)');
    }
  };
  const ACAD_RULES = { attendanceThresholdPct: 75, attendanceBasis: 'SUBJECT', condonationMinPct: 65, onDutyCapPct: 10, hallTicketOnShortage: 'BLOCK', internalAssessment: { maxMarks: 30, weightage: 40 }, assignment: { maxMarks: 20, weightage: 20, maxFileSizeMb: 10 } };
  const HOLIDAYS = [
    { id: 1001, title: "Children's Day (district celebrations)", start_date: '2026-11-14', end_date: '2026-11-14', type: 'Institutional' },
    { id: 1002, title: 'Christmas', start_date: '2026-12-25', end_date: '2026-12-25', type: 'Public' },
    { id: 1003, title: 'Winter vacation', start_date: '2026-12-26', end_date: '2027-01-01', type: 'Institutional' },
    { id: 1004, title: 'Sankranti', start_date: '2027-01-13', end_date: '2027-01-15', type: 'Public' },
    { id: 1005, title: 'Republic Day', start_date: '2027-01-26', end_date: '2027-01-26', type: 'Public' },
  ];
  const HALLS = [
    { id: 2001, name: 'CSE-200', hall_type: 'Lecture Hall', capacity: 66 },
    { id: 2002, name: 'CSE-201', hall_type: 'Lecture Hall', capacity: 66 },
    { id: 2003, name: 'ECE-202', hall_type: 'Lecture Hall', capacity: 66 },
    { id: 2004, name: 'CSE Lab 1', hall_type: 'Laboratory', capacity: 36 },
    { id: 2005, name: 'ECE Lab 1', hall_type: 'Laboratory', capacity: 36 },
    { id: 2006, name: 'Exam Hall 1', hall_type: 'Examination Hall', capacity: 120 },
    { id: 2007, name: 'Seminar Hall', hall_type: 'Seminar Hall', capacity: 200 },
  ];
  await repair('acad_rules', (v) => v && typeof v === 'object' && 'minAttendancePct' in v, ACAD_RULES);
  await repair('org_holidays', (v) => Array.isArray(v) && v.some((h: any) => h?.id === 'h1' && !h.title), HOLIDAYS);
  await repair('org_lecture_halls', (v) => Array.isArray(v) && v.some((h: any) => h?.id === 'lh1' && !h.hall_type), HALLS);
  await setting('acad_rules', ACAD_RULES);
  await setting('org_holidays', HOLIDAYS);
  await setting('org_lecture_halls', HALLS);

  // Administration > College details / Systems > Contact details
  const college = { name: tenant.name, affiliation: 'Jawaharlal Nehru Technological University Hyderabad (Autonomous)', naac_grade: 'A+', contact_email: `principal@${DOMAIN}`, contact_phone: '9100009999', address: 'Survey No. 42, Gandipet Road, Hyderabad, Telangana 500075', logo_url: tenant.logoUrl || '' };
  await setting('org_college_details', college);
  await setting('org_contact_details', { ...college, admin_email: college.contact_email, org_phone: college.contact_phone, org_address: college.address });
  // Administration > Settings (general)
  await setting('org_general_settings', { value: { default_academic_year: AY, timezone: 'Asia/Kolkata', sms_api_key: '', pg_api_key: '', attendance_grace_period_mins: '15', hall_ticket_auto_release: true } });
  // Administration > Locations and Agents
  await setting('org_locations', [
    { id: 3001, name: 'A Block (CSE)', type: 'Building', capacity: 1200 },
    { id: 3002, name: 'B Block (ECE)', type: 'Building', capacity: 900 },
    { id: 3003, name: 'Central Library', type: 'Library', capacity: 250 },
    { id: 3004, name: 'Main Auditorium', type: 'Auditorium', capacity: 600 },
    { id: 3005, name: 'Sports Ground', type: 'Ground', capacity: 1500 },
  ]);
  await setting('org_agents', [
    { id: 4001, name: 'Sri Chaitanya Admissions Desk', phone: '9100000501', email: 'desk@srichaitanya-consult.in', commission_rate: 5, status: 'Active' },
    { id: 4002, name: 'EduPath Counselling', phone: '9100000502', email: 'hello@edupath.in', commission_rate: 4, status: 'Active' },
    { id: 4003, name: 'Career Bridge Consultants', phone: '9100000503', email: 'info@careerbridge.in', commission_rate: 3, status: 'Inactive' },
  ]);
  // HR > Settings
  await setting('org_hr_settings', {
    designations: [
      { id: 1, name: 'Professor & Head of Department' }, { id: 2, name: 'Professor' }, { id: 3, name: 'Associate Professor' },
      { id: 4, name: 'Assistant Professor' }, { id: 5, name: 'Librarian' }, { id: 6, name: 'Accounts Officer' }, { id: 7, name: 'Lab Assistant' },
    ],
    employmentTypes: [{ id: 1, name: 'Full-Time Regular' }, { id: 2, name: 'Contractual Faculty' }, { id: 3, name: 'Adjunct / Visiting Professor' }],
    leavePolicies: [
      { id: 1, empType: 'Full-Time Regular', leaveType: 'Casual Leave (CL)', annualQuota: 12 },
      { id: 2, empType: 'Full-Time Regular', leaveType: 'Earned Leave (EL)', annualQuota: 30 },
      { id: 3, empType: 'Full-Time Regular', leaveType: 'Medical Leave (ML)', annualQuota: 10 },
      { id: 4, empType: 'Contractual Faculty', leaveType: 'Casual Leave (CL)', annualQuota: 8 },
      { id: 5, empType: 'Contractual Faculty', leaveType: 'Medical Leave (ML)', annualQuota: 6 },
    ],
  });
  // Certificates > Templates
  await setting('certificate_templates', { value: [
    { id: 'tc-bonafide', name: 'Bonafide Student Certificate', category: 'Student', page_size: 'A4', orientation: 'Portrait', html_content: '<p>This is to certify that <strong>{{student_name}}</strong> (Roll No: <strong>{{roll_number}}</strong>) is a bona fide student of our institution enrolled in <strong>{{program_name}}</strong> for the academic year <strong>{{academic_year}}</strong>.</p>' },
    { id: 'tc-study', name: 'Study Certificate', category: 'Student', page_size: 'A4', orientation: 'Portrait', html_content: '<p>Certified that <strong>{{student_name}}</strong> (Roll No: <strong>{{roll_number}}</strong>) is studying <strong>{{program_name}}</strong> at <strong>{{organization_name}}</strong> during <strong>{{academic_year}}</strong>.</p>' },
    { id: 'tc-transfer', name: 'Transfer Certificate (TC)', category: 'Student', page_size: 'A4', orientation: 'Portrait', html_content: '<p>Transfer Certificate certifying that <strong>{{student_name}}</strong> has cleared all dues and is relieved from <strong>{{organization_name}}</strong> with good conduct.</p>' },
    { id: 'tc-experience', name: 'Staff Experience Certificate', category: 'Staff', page_size: 'A4', orientation: 'Portrait', html_content: '<p>This is to certify that <strong>{{staff_name}}</strong> worked as <strong>{{designation}}</strong> at <strong>{{organization_name}}</strong>.</p>' },
  ] });
  // Correspondence > Templates and Festival campaigns
  await setting('unilms_correspondence_templates', { value: [
    { id: 5001, name: 'Diwali Greetings', type: 'Festival', body_text: 'Dear {name}, wishing you and your family a bright and joyful Diwali. - ' + COLLEGE_NAME, created_at: '2026-10-25 10:00:00' },
    { id: 5002, name: 'Fee Reminder', type: 'Reminder', body_text: 'Dear {name}, your semester fee is due on 10 December. Please pay through the student portal.', created_at: '2026-11-20 09:30:00' },
    { id: 5003, name: 'Christmas Greetings', type: 'Festival', body_text: 'Dear {name}, Merry Christmas and a happy new year from all of us.', created_at: '2026-11-28 11:00:00' },
  ] });
  await setting('unilms_correspondence_festivals', { value: [
    { id: 6001, festival_name: 'Diwali', audience: 'All', template_id: 5001, template_name: 'Diwali Greetings', send_date: '2026-11-08', status: 'Sent', created_at: '2026-11-08 08:00:00' },
    { id: 6002, festival_name: 'Christmas', audience: 'Students', template_id: 5003, template_name: 'Christmas Greetings', send_date: '2026-12-25', status: 'Scheduled', created_at: '2026-11-28 11:05:00' },
  ] });
  // OBE > Attainment targets, Assessment configuration, Gap analysis
  await setting('obe_attainment_targets', { value: { cie: { target_percentage: 60, level_1: 50, level_2: 65, level_3: 80 }, see: { target_percentage: 50, level_1: 50, level_2: 60, level_3: 75 }, weights: { direct_weight: 80, indirect_weight: 20 } } });
  await setting('obe_assessment_config', { value: {
    sessions: [{ id: 's-mid1', session_name: 'Mid Term 1', type: 'Internal' }, { id: 's-mid2', session_name: 'Mid Term 2', type: 'Internal' }, { id: 's-see', session_name: 'Semester End Exam', type: 'External' }],
    configs: [
      { id: 'c-1', sessionId: 's-mid1', short_name: 'MT1', max_marks: 30, passing_marks: 12, average_logic: 'Standard', n_value: 1 },
      { id: 'c-2', sessionId: 's-mid2', short_name: 'MT2', max_marks: 30, passing_marks: 12, average_logic: 'Best of N', n_value: 1 },
      { id: 'c-3', sessionId: 's-see', short_name: 'SEE', max_marks: 70, passing_marks: 28, average_logic: 'Standard', n_value: 1 },
    ],
  } });
  await setting('obe_gap_analysis', { value: [
    { id: 7001, subject_code: 'CS301', subject_name: 'Data Structures', co_code: 'CO3', attained_value: 54, target_value: 60, gap_identified: 'Students struggle with analysing tree algorithms.', action_plan: 'Two extra problem-solving sessions and a tree-traversal lab exercise.', status: 'IN PROGRESS' },
    { id: 7002, subject_code: 'EC301', subject_name: 'Signals and Systems', co_code: 'CO2', attained_value: 57, target_value: 60, gap_identified: 'Weak application of Fourier transforms.', action_plan: 'Tutorial sheets every week until the end exam.', status: 'PENDING' },
    { id: 7003, subject_code: 'MA301', subject_name: 'Discrete Mathematics', co_code: 'CO1', attained_value: 72, target_value: 60, gap_identified: 'Target met after remedial classes.', action_plan: 'Continue current approach.', status: 'COMPLETED' },
  ] });

  // ---------------- S3/S4/S5 + Content Creator + New Standard Role Logins
  // 1. Content Creator login (for LMS Studio /auth/creator/login)
  const ccEmail = `creator@${DOMAIN}`;
  let creatorProfile = await prisma.contentCreator.findUnique({ where: { email: ccEmail } });
  if (!creatorProfile) {
    creatorProfile = await prisma.contentCreator.create({
      data: {
        tenantId,
        name: 'LMS Content Creator',
        email: ccEmail,
        passwordHash,
        phone: '9100009998',
        bio: 'Instructional Designer & Course Author',
        status: 'active',
      },
    });
    count('contentCreator');
    logins.push({ role: 'Content Creator (LMS Studio)', name: creatorProfile.name, login: ccEmail });
  }
  let creatorUser = await prisma.user.findFirst({ where: { tenantId, email: ccEmail } });
  if (!creatorUser) {
    creatorUser = await prisma.user.create({
      data: { tenantId, role: 'CREATOR', name: 'LMS Content Creator', email: ccEmail, passwordHash, phone: '9100009998', status: 'active', designation: 'Instructional Designer' },
    });
    count('user');
  }

  // 2. Principal, IQAC Coordinator & Stores & Purchase logins
  for (const extraRole of [
    { label: 'Principal', email: `principal@${DOMAIN}`, name: 'Dr. R. Venkataraman', group: 'Principal', desig: 'Principal' },
    { label: 'IQAC Coordinator', email: `iqac@${DOMAIN}`, name: 'Dr. S. Padmavathi', group: 'IQAC Coordinator', desig: 'IQAC Coordinator' },
    { label: 'Stores & Purchase', email: `stores@${DOMAIN}`, name: 'K. Ramesh Babu', group: 'Stores & Purchase', desig: 'Stores Officer' },
  ]) {
    let u = await prisma.user.findFirst({ where: { tenantId, email: extraRole.email } });
    if (!u) {
      u = await prisma.user.create({
        data: { tenantId, role: 'STAFF', name: extraRole.name, email: extraRole.email, passwordHash, phone: '9100009990', status: 'active', designation: extraRole.desig },
      });
      count('user');
      logins.push({ role: extraRole.label, name: u.name, login: extraRole.email });
    }
    await addGroup(u.id, extraRole.group);
  }

  // 3. S3 Fees: Accounting Settings, Concession, Late Fee Rule, Refund
  const [firstIncomeHead, firstExpenseHead, firstBank, sampleStudent, sampleCohort, sampleProg] = await Promise.all([
    prisma.accountHead.findFirst({ where: { tenantId, type: 'Income' } }),
    prisma.accountHead.findFirst({ where: { tenantId, type: 'Expense' } }),
    prisma.bankAccount.findFirst({ where: { tenantId } }),
    prisma.studentProfile.findFirst({ where: { tenantId }, orderBy: { rollNumber: 'asc' } }),
    prisma.cohort.findFirst({ where: { tenantId } }),
    prisma.program.findFirst({ where: { tenantId } }),
  ]);

  if (!(await (prisma as any).feeAccountingSetting.findUnique({ where: { tenantId } }))) {
    await (prisma as any).feeAccountingSetting.create({
      data: {
        tenantId,
        feeIncomeHeadId: firstIncomeHead?.id || null,
        concessionHeadId: firstExpenseHead?.id || null,
        lateFeeHeadId: firstIncomeHead?.id || null,
        refundHeadId: firstExpenseHead?.id || null,
        bankByModeJson: firstBank ? { CASH: firstBank.id, UPI: firstBank.id, NEFT: firstBank.id } : {},
        receiptCancelSameDayRole: 'cashier',
      },
    });
    count('feeAccountingSetting');
  }

  if (sampleStudent && !(await (prisma as any).feeConcession.findFirst({ where: { tenantId, studentId: sampleStudent.id } }))) {
    await (prisma as any).feeConcession.create({
      data: {
        tenantId,
        studentId: sampleStudent.id,
        academicYearId: year.id,
        kind: 'MERIT',
        payer: 'COLLEGE',
        mode: 'PERCENT',
        value: 25,
        status: 'APPROVED',
        reason: 'Merit Scholarship (Top 5% Rank)',
      },
    });
    count('feeConcession');
  }

  if (!(await (prisma as any).lateFeeRule.findFirst({ where: { tenantId } }))) {
    await (prisma as any).lateFeeRule.create({
      data: { tenantId, graceDays: 5, mode: 'PER_DAY', amount: 10, maxAmount: 500, active: true },
    });
    count('lateFeeRule');
  }

  // 4. S4 Electives & Specializations
  if (sampleProg && regulation) {
    const peGroup = await ensure('electiveGroup', { tenantId, programId: sampleProg.id, regulationId: regulation.id, code: 'PE-1' }, {
      semester: 3,
      name: 'Professional Elective I',
      category: 'PROFESSIONAL_ELECTIVE',
      minChoose: 1,
      maxChoose: 1,
    });
    await ensure('specializationTrack', { tenantId, programId: sampleProg.id, regulationId: regulation.id, code: 'AI-ML' }, {
      name: 'Artificial Intelligence & ML',
      minCredits: 12,
      chooseInSemester: 3,
      maxStudents: 60,
      status: 'ACTIVE',
    });
    if (sampleCohort && !(await prisma.subjectRegistrationWindow.findFirst({ where: { tenantId, cohortId: sampleCohort.id } }))) {
      await prisma.subjectRegistrationWindow.create({
        data: {
          tenantId,
          cohortId: sampleCohort.id,
          academicYearId: year.id,
          semester: 3,
          opensAt: addDays(today, -2),
          closesAt: addDays(today, 30),
          approvalMode: 'AUTO',
          status: 'OPEN',
        },
      });
      count('subjectRegistrationWindow');
    }
    const elecSubject = await prisma.subject.findFirst({ where: { tenantId, programId: sampleProg.id, semester: 3 } });
    if (elecSubject && sampleStudent && !(await prisma.studentSubjectRegistration.findFirst({ where: { tenantId, studentId: sampleStudent.id, subjectId: elecSubject.id } }))) {
      await prisma.studentSubjectRegistration.create({
        data: {
          tenantId,
          studentId: sampleStudent.id,
          subjectId: elecSubject.id,
          electiveGroupId: peGroup.id,
          academicYearId: year.id,
          semester: 3,
          status: 'APPROVED',
          source: 'ADMIN',
        },
      });
      count('studentSubjectRegistration');
    }
  }

  // 5. S5 Exams, OBE Action Plan, ID Card Template & Library Settings
  if (sampleStudent && !(await prisma.transcriptIssue.findFirst({ where: { tenantId, studentId: sampleStudent.id } }))) {
    await prisma.transcriptIssue.create({
      data: {
        tenantId,
        studentId: sampleStudent.id,
        kind: 'CONSOLIDATED',
        documentNo: `CMM/${new Date().getFullYear()}/000001`,
        verificationToken: crypto.randomBytes(16).toString('hex'),
        snapshotJson: {
          collegeName: COLLEGE_NAME,
          studentName: `${sampleStudent.firstName} ${sampleStudent.lastName || ''}`.trim(),
          rollNumber: sampleStudent.rollNumber,
          programName: sampleProg?.name || 'B.Tech',
          cgpa: 8.45,
          classAwarded: 'First Class with Distinction',
          semesters: [],
        },
        status: 'ACTIVE',
      },
    });
    count('transcriptIssue');
  }

  if (!(await prisma.idCardTemplate.findFirst({ where: { tenantId, audience: 'STUDENT' } }))) {
    await prisma.idCardTemplate.create({
      data: { tenantId, audience: 'STUDENT', orientation: 'PORTRAIT', colour: '#1E3A8A', validityText: 'Valid 2024–2028', active: true },
    });
    count('idCardTemplate');
  }

  if (!(await prisma.librarySetting.findUnique({ where: { tenantId } }))) {
    await prisma.librarySetting.create({
      data: { tenantId, finePerDay: 2, graceDays: 0, studentMaxBooks: 3, staffMaxBooks: 10, studentLoanDays: 14, staffLoanDays: 30, processingFee: 100, maxUnpaidFineLimit: 500 },
    });
    count('librarySetting');
  }

  // ---------------- summary
  console.log('\nRows added this run:');
  for (const [k, v] of Object.entries(created).sort()) console.log(`  ${k.padEnd(32)} ${v}`);
  if (!Object.keys(created).length) console.log('  none (everything already existed)');
  console.log(`\nLogins (institution code ${tenantCode}, password ${PASSWORD} unless marked existing):`);
  for (const l of logins) console.log(`  ${l.role.padEnd(36)} ${l.login.padEnd(44)} ${l.name}${l.note ? `  [${l.note}]` : ''}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
