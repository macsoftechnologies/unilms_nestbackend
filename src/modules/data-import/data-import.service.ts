import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import * as XLSX from 'xlsx';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { StaffService } from '../staff/staff.service';
import { normaliseRollNumber } from '../../common/helpers/roll-number.helper';
import { parseImportDateDDMMYYYY } from '../../common/helpers/export.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';

export type ImportType = 'students' | 'results' | 'fee_balances' | 'staff' | 'subjects' | 'programs' | 'batches' | 'allocations' | 'library_books';

export interface ImportValidationError {
  row: number;
  column: string;
  message: string;
}

const MAX_IMPORT_ROWS = 5000;
const SESSION_TTL_MS = 30 * 60 * 1000;

const TEMPLATES: Record<ImportType, { headers: string[]; sample: string[] }> = {
  students: {
    headers: [
      'roll_number', 'university_reg_no', 'first_name', 'last_name', 'gender',
      'dob', 'email', 'phone', 'program_code', 'batch_name', 'section',
      'current_semester', 'regulation_code', 'admission_type', 'entry_semester',
      'apaar_id', 'category', 'parent_name', 'parent_phone', 'parent_email',
    ],
    sample: [
      '25CSE001', '25U00123', 'Aarav', 'Sharma', 'Male',
      '15/08/2007', 'aarav.sharma@college.edu', '9876543210', 'BTECH-CSE',
      'BTECH-CSE (2025 - 2029 Batch)', 'Section A', '3', 'R25', 'REGULAR', '1',
      '123456789012', 'General', 'Rajesh Sharma', '9876543211', 'rajesh.sharma@mail.com',
    ],
  },
  results: {
    headers: [
      'roll_number', 'semester', 'exam_month_year', 'subject_code',
      'internal', 'external', 'grade', 'result',
    ],
    sample: [
      '25CSE001', '1', 'Nov-2025', 'CS101', '24', '58', 'A', 'PASS',
    ],
  },
  fee_balances: {
    headers: [
      'roll_number', 'semester', 'total_due', 'paid_so_far',
      'last_receipt_no', 'last_paid_date',
    ],
    sample: [
      '25CSE001', '3', '65000', '40000', 'REC-2026-001', '10/08/2026',
    ],
  },
  staff: {
    headers: [
      'employee_code', 'first_name', 'last_name', 'email', 'phone',
      'department_code', 'designation', 'staff_type', 'joining_date',
      'basic', 'salary_structure_name', 'bank_account', 'ifsc', 'pan', 'uan (Phase 5)', 'esi_no (Phase 5)',
    ],
    sample: [
      'FAC-101', 'Priya', 'Menon', 'priya.menon@college.edu', '9876500001',
      'CSE', 'Assistant Professor', 'Teaching', '01/07/2024',
      '60000', 'Assistant Professor', '123456789012', 'SBIN0001234', 'ABCDE1234F', '100200300400', '',
    ],
  },
  subjects: {
    headers: [
      'program_code', 'regulation_code', 'semester', 'code', 'name',
      'type', 'credits', 'int_max', 'int_pass', 'ext_max', 'ext_pass',
    ],
    sample: [
      'BTECH-CSE', 'R25', '3', 'CS301', 'Data Structures & Algorithms',
      'Theory', '4', '40', '14', '60', '21',
    ],
  },
  programs: {
    headers: ['department_code', 'department_name', 'program_code', 'program_name', 'degree_code', 'branch_name', 'level', 'duration_years', 'term_type'],
    sample: ['CSE', 'Computer Science and Engineering', 'BTECH-CSE', 'B.Tech Computer Science and Engineering', 'BTECH', 'Computer Science and Engineering', 'UG', '4', 'SEMESTER'],
  },
  batches: {
    headers: ['program_code', 'batch_name', 'academic_year', 'regulation_code', 'current_term', 'sections', 'max_students_per_section'],
    sample: ['BTECH-CSE', 'CSE 2026-2030', '2026-2027', 'R24', 'Semester 1', 'A,B,C', '60'],
  },
  allocations: {
    headers: ['employee_code', 'subject_code', 'batch_name', 'section', 'academic_year'],
    sample: ['FAC-101', 'CS301', 'CSE 2025-2029', 'A', '2026-2027'],
  },
  library_books: {
    headers: ['accession_no', 'title', 'author', 'isbn', 'category', 'publisher', 'edition', 'rack_no', 'copies'],
    sample: ['ACC-0001', 'Introduction to Algorithms', 'Cormen, Leiserson, Rivest, Stein', '9780262046305', 'Computer Science', 'MIT Press', '4th', 'R-12', '3'],
  },
};

@Injectable()
export class DataImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly staffService: StaffService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  assertValidType(type: string): ImportType {
    const clean = String(type || '').trim().toLowerCase() as ImportType;
    if (!TEMPLATES[clean]) {
      throw new BadRequestException(`Unsupported import type "${type}". Allowed: ${Object.keys(TEMPLATES).join(', ')}`);
    }
    return clean;
  }

  getTemplateCsv(type: string): { filename: string; csv: string } {
    const t = this.assertValidType(type);
    const tpl = TEMPLATES[t];
    const esc = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = '\uFEFF' + [tpl.headers.map(esc).join(','), tpl.sample.map(esc).join(',')].join('\r\n');
    return { filename: `unilms-${t}-template.csv`, csv };
  }

  private parseBufferRows(buffer: Buffer): Record<string, any>[] {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const firstSheet = wb.SheetNames[0];
    if (!firstSheet) return [];
    const ws = wb.Sheets[firstSheet];
    const raw = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: '' });
    return raw.map((r) => {
      const norm: Record<string, any> = {};
      for (const k of Object.keys(r)) {
        norm[k.trim().toLowerCase().replace(/\s+/g, '_')] = r[k];
      }
      return norm;
    });
  }

  private cleanupExpiredSessions() {
    try {
      const dir = os.tmpdir();
      const now = Date.now();
      for (const file of fs.readdirSync(dir)) {
        if (!file.startsWith('unilms-import-') || !file.endsWith('.json')) continue;
        const full = path.join(dir, file);
        try {
          const stat = fs.statSync(full);
          if (now - stat.mtimeMs > 30 * 60 * 1000) fs.unlinkSync(full);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }

  private sessionFile(token: string) {
    const safe = String(token || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(os.tmpdir(), `unilms-import-${safe}.json`);
  }

  private generateOneTimePassword(): string {
    return crypto.randomBytes(6).toString('base64url').slice(0, 10) + '@1A';
  }

  async validateImport(tenantId: string, userId: string, rawType: string, file?: { buffer: Buffer; originalname?: string; mimetype?: string }) {
    this.cleanupExpiredSessions();
    const type = this.assertValidType(rawType);
    if (!file || !file.buffer) {
      throw new BadRequestException('Please upload a CSV or Excel (.xlsx) file.');
    }

    const rows = this.parseBufferRows(file.buffer);
    if (rows.length === 0) {
      throw new BadRequestException('The uploaded file has no data rows.');
    }
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException(`File has ${rows.length} rows; maximum allowed per file is ${MAX_IMPORT_ROWS}.`);
    }

    const errors: ImportValidationError[] = [];
    const validRows: any[] = [];

    if (type === 'students') {
      const [programs, cohorts, sections, regulations, existingStudents] = await Promise.all([
        this.prisma.program.findMany({ where: { tenantId }, select: { id: true, code: true, name: true } }),
        this.prisma.cohort.findMany({ where: { tenantId }, select: { id: true, name: true, programId: true, semesterName: true, regulationId: true } }),
        this.prisma.section.findMany({ where: { tenantId }, select: { id: true, name: true, cohortId: true } }),
        this.prisma.regulation.findMany({ where: { tenantId }, select: { id: true, code: true } }),
        this.prisma.studentProfile.findMany({
          where: { tenantId },
          select: { rollNumber: true, apaarId: true, universityRegNo: true },
        }),
      ]);
      const existingRolls = new Set(existingStudents.map((s) => s.rollNumber.toUpperCase()));
      const existingApaars = new Set(existingStudents.map((s) => s.apaarId).filter(Boolean) as string[]);
      const existingRegNos = new Set(
        existingStudents.map((s) => (s.universityRegNo ? s.universityRegNo.toUpperCase() : '')).filter(Boolean),
      );
      const seenRolls = new Set<string>();
      const seenApaars = new Set<string>();
      const seenRegNos = new Set<string>();

      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2; // 1-indexed with header at row 1
        const r = rows[i];
        const rowErrorsStart = errors.length;

        const roll = normaliseRollNumber(String(r.roll_number || ''));
        const firstName = String(r.first_name || '').trim();
        if (!roll) errors.push({ row: rowNum, column: 'roll_number', message: 'roll_number is required.' });
        else if (!/^[A-Z0-9\-\/]{3,30}$/.test(roll)) {
          errors.push({ row: rowNum, column: 'roll_number', message: `Invalid roll_number "${roll}" (3–30 letters, digits, - or /).` });
        } else if (existingRolls.has(roll)) {
          errors.push({ row: rowNum, column: 'roll_number', message: `Roll number "${roll}" already exists in this college.` });
        } else if (seenRolls.has(roll)) {
          errors.push({ row: rowNum, column: 'roll_number', message: `Duplicate roll_number "${roll}" in this file.` });
        }
        if (roll) seenRolls.add(roll);

        if (!firstName) errors.push({ row: rowNum, column: 'first_name', message: 'first_name is required.' });

        let dobIso: string | undefined;
        try {
          dobIso = parseImportDateDDMMYYYY(r.dob, rowNum, 'dob');
        } catch (e: any) {
          errors.push({ row: rowNum, column: 'dob', message: e.message });
        }

        const progCode = String(r.program_code || '').trim();
        const program = programs.find((p) => p.code.toLowerCase() === progCode.toLowerCase() || p.name.toLowerCase() === progCode.toLowerCase());
        if (!program) {
          errors.push({ row: rowNum, column: 'program_code', message: `Program "${progCode}" not found.` });
        }

        const batchName = String(r.batch_name || '').trim();
        const cohort = cohorts.find(
          (c) => (!program || c.programId === program.id) && c.name.toLowerCase() === batchName.toLowerCase(),
        );
        if (!cohort) {
          errors.push({ row: rowNum, column: 'batch_name', message: `Batch "${batchName}" not found${program ? ` for ${program.code}` : ''}.` });
        }

        const secName = String(r.section || '').trim();
        const section = cohort
          ? sections.find((s) => s.cohortId === cohort.id && s.name.toLowerCase() === secName.toLowerCase())
          : undefined;
        if (secName && !section) {
          errors.push({ row: rowNum, column: 'section', message: `Section "${secName}" not found in batch "${batchName}".` });
        }

        const apaar = String(r.apaar_id || '').trim();
        if (apaar && !/^\d{12}$/.test(apaar)) {
          errors.push({ row: rowNum, column: 'apaar_id', message: `apaar_id "${apaar}" must be exactly 12 digits.` });
        } else if (apaar && existingApaars.has(apaar)) {
          errors.push({ row: rowNum, column: 'apaar_id', message: `apaar_id "${apaar}" already exists in this college.` });
        } else if (apaar && seenApaars.has(apaar)) {
          errors.push({ row: rowNum, column: 'apaar_id', message: `Duplicate apaar_id "${apaar}" in this file.` });
        }
        if (apaar) seenApaars.add(apaar);

        const uniRegNo = String(r.university_reg_no || '').trim();
        if (uniRegNo && existingRegNos.has(uniRegNo.toUpperCase())) {
          errors.push({ row: rowNum, column: 'university_reg_no', message: `university_reg_no "${uniRegNo}" already exists in this college.` });
        } else if (uniRegNo && seenRegNos.has(uniRegNo.toUpperCase())) {
          errors.push({ row: rowNum, column: 'university_reg_no', message: `Duplicate university_reg_no "${uniRegNo}" in this file.` });
        }
        if (uniRegNo) seenRegNos.add(uniRegNo.toUpperCase());

        const regCode = String(r.regulation_code || '').trim();
        const regulation = regCode
          ? regulations.find((rg) => rg.code.toLowerCase() === regCode.toLowerCase())
          : undefined;
        if (regCode && !regulation) {
          errors.push({ row: rowNum, column: 'regulation_code', message: `Regulation "${regCode}" not found.` });
        }

        const cohortSem = cohort ? parseInt(String(cohort.semesterName || '').replace(/\D/g, ''), 10) || 1 : 1;
        const currentSemester = Number(r.current_semester) || cohortSem;

        if (errors.length === rowErrorsStart) {
          validRows.push({
            rowNum,
            rollNumber: roll,
            universityRegNo: String(r.university_reg_no || '').trim() || null,
            firstName,
            lastName: String(r.last_name || '').trim() || null,
            gender: String(r.gender || '').trim() || null,
            dob: dobIso || null,
            email: String(r.email || '').trim().toLowerCase() || null,
            phone: String(r.phone || '').trim() || null,
            programId: program!.id,
            cohortId: cohort!.id,
            cohortName: cohort!.name,
            sectionId: section?.id || null,
            currentSemester,
            admissionType: String(r.admission_type || 'REGULAR').trim().toUpperCase() || 'REGULAR',
            admissionCategory: String(r.category || r.admission_category || '').trim() || null,
            entrySemester: Number(r.entry_semester) || 1,
            apaarId: apaar || null,
            parentName: String(r.parent_name || '').trim() || null,
            parentPhone: String(r.parent_phone || '').trim() || null,
            parentEmail: String(r.parent_email || '').trim().toLowerCase() || null,
          });
        }
      }
    } else if (type === 'results') {
      const [students, subjects] = await Promise.all([
        this.prisma.studentProfile.findMany({
          where: { tenantId },
          select: { id: true, rollNumber: true, programId: true, cohort: { select: { regulationId: true } } },
        }),
        this.prisma.subject.findMany({
          where: { tenantId },
          select: { id: true, code: true, programId: true, regulationId: true, semester: true },
        }),
      ]);
      const studentByRoll = new Map(students.map((s) => [s.rollNumber.toUpperCase(), s]));

      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        const rowErrorsStart = errors.length;

        const roll = normaliseRollNumber(String(r.roll_number || ''));
        const student = studentByRoll.get(roll);
        if (!student) errors.push({ row: rowNum, column: 'roll_number', message: `Student roll_number "${roll}" not found.` });

        const semester = Number(r.semester);
        if (!semester || semester < 1) errors.push({ row: rowNum, column: 'semester', message: 'Valid semester number is required.' });

        const subCode = String(r.subject_code || '').trim();
        const regId = student?.cohort?.regulationId;
        const subject = subjects.find(
          (sub) =>
            sub.code.toLowerCase() === subCode.toLowerCase() &&
            (!regId || !sub.regulationId || sub.regulationId === regId),
        );
        if (!subject) errors.push({ row: rowNum, column: 'subject_code', message: `Subject "${subCode}" not found for student's regulation.` });

        const internal = Number(r.internal || 0);
        const external = Number(r.external || 0);
        if (Number.isNaN(internal) || Number.isNaN(external)) {
          errors.push({ row: rowNum, column: 'internal', message: 'internal and external marks must be numbers.' });
        }

        const result = String(r.result || '').trim().toUpperCase();
        if (!['PASS', 'FAIL', 'ABSENT'].includes(result)) {
          errors.push({ row: rowNum, column: 'result', message: `result "${r.result}" must be PASS, FAIL, or ABSENT.` });
        }

        if (errors.length === rowErrorsStart) {
          validRows.push({
            rowNum,
            studentId: student!.id,
            rollNumber: student!.rollNumber,
            semester,
            examMonthYear: String(r.exam_month_year || `Sem-${semester}`).trim(),
            subjectId: subject!.id,
            subjectCode: subject!.code,
            internal,
            external,
            totalMarks: internal + external,
            grade: String(r.grade || '').trim() || null,
            result,
          });
        }
      }
    } else if (type === 'fee_balances') {
      const students = await this.prisma.studentProfile.findMany({
        where: { tenantId },
        select: { id: true, rollNumber: true },
      });
      const studentByRoll = new Map(students.map((s) => [s.rollNumber.toUpperCase(), s]));

      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        const rowErrorsStart = errors.length;

        const roll = normaliseRollNumber(String(r.roll_number || ''));
        const student = studentByRoll.get(roll);
        if (!student) errors.push({ row: rowNum, column: 'roll_number', message: `Student "${roll}" not found.` });

        const semester = Number(r.semester);
        if (!semester || semester < 1) errors.push({ row: rowNum, column: 'semester', message: 'Valid semester number is required.' });

        const totalDue = Number(r.total_due);
        const paidSoFar = Number(r.paid_so_far || 0);
        if (Number.isNaN(totalDue) || totalDue < 0) errors.push({ row: rowNum, column: 'total_due', message: 'total_due must be >= 0.' });
        if (Number.isNaN(paidSoFar) || paidSoFar < 0 || paidSoFar > totalDue) {
          errors.push({ row: rowNum, column: 'paid_so_far', message: 'paid_so_far must be between 0 and total_due.' });
        }

        let paidDateIso: string | undefined;
        try {
          paidDateIso = parseImportDateDDMMYYYY(r.last_paid_date, rowNum, 'last_paid_date');
        } catch (e: any) {
          errors.push({ row: rowNum, column: 'last_paid_date', message: e.message });
        }

        if (errors.length === rowErrorsStart) {
          validRows.push({
            rowNum,
            studentId: student!.id,
            rollNumber: student!.rollNumber,
            semester,
            totalDue,
            paidSoFar,
            lastReceiptNo: String(r.last_receipt_no || '').trim() || null,
            lastPaidDate: paidDateIso || null,
          });
        }
      }
    } else if (type === 'staff') {
      const departments = await this.prisma.department.findMany({ where: { tenantId }, select: { id: true, code: true, name: true } });
      const existingStaff = await this.prisma.staffProfile.findMany({ where: { tenantId }, select: { employeeCode: true, email: true } });
      const existingCodes = new Set(existingStaff.map((s) => s.employeeCode.toUpperCase()));
      const existingEmails = new Set(existingStaff.map((s) => s.email.toLowerCase()));
      const seenCodes = new Set<string>();
      const seenEmails = new Set<string>();

      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        const rowErrorsStart = errors.length;

        const code = String(r.employee_code || '').trim();
        const firstName = String(r.first_name || '').trim();
        const email = String(r.email || '').trim().toLowerCase();
        if (!code) errors.push({ row: rowNum, column: 'employee_code', message: 'employee_code is required.' });
        else if (existingCodes.has(code.toUpperCase()) || seenCodes.has(code.toUpperCase())) {
          errors.push({ row: rowNum, column: 'employee_code', message: `Employee code "${code}" already exists or is duplicated.` });
        }
        if (code) seenCodes.add(code.toUpperCase());

        if (!firstName) errors.push({ row: rowNum, column: 'first_name', message: 'first_name is required.' });
        if (!email) errors.push({ row: rowNum, column: 'email', message: 'email is required.' });
        else if (existingEmails.has(email) || seenEmails.has(email)) {
          errors.push({ row: rowNum, column: 'email', message: `Email "${email}" already exists or is duplicated.` });
        }
        if (email) seenEmails.add(email);

        let joiningDateIso: string | undefined;
        try {
          joiningDateIso = parseImportDateDDMMYYYY(r.joining_date, rowNum, 'joining_date');
        } catch (e: any) {
          errors.push({ row: rowNum, column: 'joining_date', message: e.message });
        }

        const deptCode = String(r.department_code || '').trim();
        const dept = deptCode
          ? departments.find((d) => d.code.toLowerCase() === deptCode.toLowerCase() || d.name.toLowerCase() === deptCode.toLowerCase())
          : undefined;
        if (deptCode && !dept) {
          errors.push({ row: rowNum, column: 'department_code', message: `Department "${deptCode}" not found.` });
        }

        if (errors.length === rowErrorsStart) {
          validRows.push({
            rowNum,
            employeeCode: code,
            firstName,
            lastName: String(r.last_name || '').trim() || null,
            email,
            phone: String(r.phone || '').trim() || null,
            department: dept?.name || 'Central Administration',
            designation: String(r.designation || 'Staff').trim(),
            staffType: String(r.staff_type || 'Non-Teaching').trim(),
            joiningDate: joiningDateIso || null,
            basicSalary: r.basic !== undefined && String(r.basic).trim() !== '' ? (Number(r.basic) || 0) : 0,
            bankAccount: String(r.bank_account || '').trim() || null,
            bankIfsc: String(r.ifsc || '').trim() || null,
            panNumber: String(r.pan || '').trim() || null,
            uan: String(r.uan || r['uan (phase 5)'] || r['uan (Phase 5)'] || '').trim() || null,
            esiNumber: String(r.esi_no || r.esiNumber || r['esi_no (phase 5)'] || r['esi_no (Phase 5)'] || '').trim() || null,
            salaryStructureName: String(r.salary_structure_name || '').trim() || null,
          });
        }
      }
    } else if (type === 'subjects') {
      const [programs, regulations, existingSubjects] = await Promise.all([
        this.prisma.program.findMany({ where: { tenantId }, select: { id: true, code: true, name: true, departmentId: true } }),
        this.prisma.regulation.findMany({ where: { tenantId }, select: { id: true, code: true } }),
        this.prisma.subject.findMany({ where: { tenantId }, select: { code: true, regulationId: true } }),
      ]);
      const existingKeys = new Set(existingSubjects.map((s) => `${s.code.toUpperCase()}::${s.regulationId || ''}`));

      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        const rowErrorsStart = errors.length;

        const progCode = String(r.program_code || '').trim();
        const program = programs.find((p) => p.code.toLowerCase() === progCode.toLowerCase() || p.name.toLowerCase() === progCode.toLowerCase());
        if (!program) errors.push({ row: rowNum, column: 'program_code', message: `Program "${progCode}" not found.` });

        const regCode = String(r.regulation_code || '').trim();
        const reg = regCode ? regulations.find((rg) => rg.code.toLowerCase() === regCode.toLowerCase()) : undefined;
        if (regCode && !reg) errors.push({ row: rowNum, column: 'regulation_code', message: `Regulation "${regCode}" not found.` });

        const code = String(r.code || '').trim().toUpperCase();
        const name = String(r.name || '').trim();
        const semester = Number(r.semester) || 1;
        if (!code) errors.push({ row: rowNum, column: 'code', message: 'Subject code is required.' });
        if (!name) errors.push({ row: rowNum, column: 'name', message: 'Subject name is required.' });

        if (errors.length === rowErrorsStart) {
          const skip = existingKeys.has(`${code}::${reg?.id || ''}`);
          validRows.push({
            rowNum,
            skip,
            programId: program!.id,
            departmentId: program!.departmentId || null,
            regulationId: reg?.id || null,
            semester,
            code,
            name,
            type: String(r.type || 'Theory').trim(),
            credits: Number(r.credits || 3),
            internalMaxMarks: r.internal_marks !== undefined && String(r.internal_marks).trim() !== '' ? Number(r.internal_marks) : null,
            externalMaxMarks: r.external_marks !== undefined && String(r.external_marks).trim() !== '' ? Number(r.external_marks) : null,
          });
        }
      }
    }

    if (type === 'programs') {
      const [depts, programs] = await Promise.all([
        this.prisma.department.findMany({ where: { tenantId }, select: { id: true, code: true } }),
        this.prisma.program.findMany({ where: { tenantId }, select: { code: true } }),
      ]);
      const deptCodes = new Set(depts.map((d) => d.code.toUpperCase()));
      const progCodes = new Set(programs.map((p) => p.code.toUpperCase()));
      const seen = new Set<string>();
      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        const start = errors.length;
        const deptCode = String(r.department_code || '').trim().toUpperCase();
        const deptName = String(r.department_name || '').trim();
        const code = String(r.program_code || '').trim().toUpperCase();
        const name = String(r.program_name || '').trim();
        const years = Number(r.duration_years || 4);
        const termType = String(r.term_type || 'SEMESTER').trim().toUpperCase();
        if (!deptCode) errors.push({ row: rowNum, column: 'department_code', message: 'Department code is required.' });
        if (deptCode && !deptCodes.has(deptCode) && !deptName) errors.push({ row: rowNum, column: 'department_name', message: `Department "${deptCode}" is new: give its name.` });
        if (!code) errors.push({ row: rowNum, column: 'program_code', message: 'Program code is required.' });
        if (code && seen.has(code)) errors.push({ row: rowNum, column: 'program_code', message: `Program "${code}" appears twice in the file.` });
        if (!name) errors.push({ row: rowNum, column: 'program_name', message: 'Program name is required.' });
        if (!Number.isInteger(years) || years < 1 || years > 7) errors.push({ row: rowNum, column: 'duration_years', message: 'Duration must be 1 to 7 years.' });
        if (!['SEMESTER', 'ANNUAL'].includes(termType)) errors.push({ row: rowNum, column: 'term_type', message: 'term_type must be SEMESTER or ANNUAL.' });
        if (errors.length === start) {
          seen.add(code);
          validRows.push({
            rowNum,
            skip: progCodes.has(code),
            deptCode,
            deptName,
            code,
            name,
            degreeCode: String(r.degree_code || '').trim().toUpperCase() || null,
            branchName: String(r.branch_name || '').trim() || null,
            level: String(r.level || 'UG').trim() || 'UG',
            durationYears: years,
            termType,
          });
        }
      }
    } else if (type === 'batches') {
      const [programs, years, regulations, cohorts] = await Promise.all([
        this.prisma.program.findMany({ where: { tenantId }, select: { id: true, code: true, termType: true } }),
        this.prisma.academicYear.findMany({ where: { tenantId }, select: { id: true, name: true } }),
        this.prisma.regulation.findMany({ where: { tenantId }, select: { id: true, code: true } }),
        this.prisma.cohort.findMany({ where: { tenantId }, select: { name: true } }),
      ]);
      const cohortNames = new Set(cohorts.map((c) => c.name.toLowerCase()));
      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        const start = errors.length;
        const program = programs.find((p) => p.code.toLowerCase() === String(r.program_code || '').trim().toLowerCase());
        const ayName = String(r.academic_year || '').trim().replace(/[\u2012-\u2015\u2212]/g, '-');
        const ay = years.find((y) => y.name.replace(/[\u2012-\u2015\u2212]/g, '-') === ayName);
        const regCode = String(r.regulation_code || '').trim();
        const reg = regCode ? regulations.find((g) => g.code.toLowerCase() === regCode.toLowerCase()) : undefined;
        const name = String(r.batch_name || '').trim();
        const sections = String(r.sections || 'A').split(/[,;|]/).map((x) => x.trim()).filter(Boolean);
        const maxStudents = Number(r.max_students_per_section || 60);
        if (!program) errors.push({ row: rowNum, column: 'program_code', message: `Program "${r.program_code}" not found.` });
        if (!ay) errors.push({ row: rowNum, column: 'academic_year', message: `Academic year "${r.academic_year}" not found. Create it first.` });
        if (regCode && !reg) errors.push({ row: rowNum, column: 'regulation_code', message: `Regulation "${regCode}" not found.` });
        if (!name) errors.push({ row: rowNum, column: 'batch_name', message: 'Batch name is required.' });
        if (sections.length === 0) errors.push({ row: rowNum, column: 'sections', message: 'Give at least one section, e.g. A or A,B.' });
        if (!Number.isFinite(maxStudents) || maxStudents < 1 || maxStudents > 500) errors.push({ row: rowNum, column: 'max_students_per_section', message: 'Must be 1 to 500.' });
        if (errors.length === start) {
          validRows.push({
            rowNum,
            skip: cohortNames.has(name.toLowerCase()),
            programId: program!.id,
            academicYearId: ay!.id,
            regulationId: reg?.id || null,
            name,
            semesterName: String(r.current_term || '').trim() || (String(program!.termType).toUpperCase() === 'ANNUAL' ? 'Year 1' : 'Semester 1'),
            sections,
            maxStudents,
          });
        }
      }
    } else if (type === 'allocations') {
      const [staff, subjects, cohorts, sections, existing] = await Promise.all([
        this.prisma.staffProfile.findMany({ where: { tenantId }, select: { id: true, employeeCode: true, email: true } }),
        this.prisma.subject.findMany({ where: { tenantId }, select: { id: true, code: true, programId: true, regulationId: true, semester: true } }),
        this.prisma.cohort.findMany({ where: { tenantId }, select: { id: true, name: true, programId: true, regulationId: true, semesterName: true } }),
        this.prisma.section.findMany({ where: { tenantId }, select: { id: true, name: true, cohortId: true } }),
        this.prisma.facultySubjectAllocation.findMany({ where: { tenantId }, select: { staffId: true, subjectId: true, sectionId: true, academicYear: true } }),
      ]);
      const have = new Set(existing.map((a) => `${a.staffId}:${a.subjectId}:${a.sectionId}:${a.academicYear}`));
      const secName = (x: string) => x.toLowerCase().replace(/^section\s+/, '').trim();
      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        const start = errors.length;
        const emp = String(r.employee_code || '').trim().toLowerCase();
        const st = staff.find((x) => (x.employeeCode || '').toLowerCase() === emp || (x.email || '').toLowerCase() === emp);
        const cohort = cohorts.find((c) => c.name.toLowerCase() === String(r.batch_name || '').trim().toLowerCase());
        const subjCode = String(r.subject_code || '').trim().toLowerCase();
        const subj = cohort
          ? subjects.find((x) => x.code.toLowerCase() === subjCode && x.programId === cohort.programId && (!cohort.regulationId || !x.regulationId || x.regulationId === cohort.regulationId))
          : subjects.find((x) => x.code.toLowerCase() === subjCode);
        const sec = cohort ? sections.find((x) => x.cohortId === cohort.id && secName(x.name) === secName(String(r.section || ''))) : undefined;
        const ay = String(r.academic_year || '').trim().replace(/[\u2012-\u2015\u2212]/g, '-');
        if (!st) errors.push({ row: rowNum, column: 'employee_code', message: `Staff "${r.employee_code}" not found.` });
        if (!cohort) errors.push({ row: rowNum, column: 'batch_name', message: `Batch "${r.batch_name}" not found.` });
        if (!subj) errors.push({ row: rowNum, column: 'subject_code', message: `Subject "${r.subject_code}" not found for this batch's program and regulation.` });
        if (cohort && !sec) errors.push({ row: rowNum, column: 'section', message: `Section "${r.section}" not found in ${cohort.name}.` });
        if (!/^\d{4}-\d{2,4}$/.test(ay)) errors.push({ row: rowNum, column: 'academic_year', message: 'Academic year must look like 2026-2027.' });
        if (errors.length === start) {
          validRows.push({
            rowNum,
            skip: have.has(`${st!.id}:${subj!.id}:${sec!.id}:${ay}`),
            staffId: st!.id,
            subjectId: subj!.id,
            cohortId: cohort!.id,
            sectionId: sec!.id,
            cohortName: `${cohort!.name} • ${sec!.name}`,
            semesterName: cohort!.semesterName || null,
            academicYear: ay,
          });
        }
      }
    } else if (type === 'library_books') {
      const existing = await this.prisma.libraryBook.findMany({ where: { tenantId }, select: { accessionNo: true } });
      const have = new Set(existing.map((b) => b.accessionNo.toUpperCase()));
      const seen = new Set<string>();
      for (let i = 0; i < rows.length; i++) {
        const rowNum = i + 2;
        const r = rows[i];
        const start = errors.length;
        const acc = String(r.accession_no || '').trim();
        const title = String(r.title || '').trim();
        const author = String(r.author || '').trim();
        const copies = Number(r.copies || 1);
        if (!acc) errors.push({ row: rowNum, column: 'accession_no', message: 'Accession number is required.' });
        if (acc && seen.has(acc.toUpperCase())) errors.push({ row: rowNum, column: 'accession_no', message: `"${acc}" appears twice in the file.` });
        if (!title) errors.push({ row: rowNum, column: 'title', message: 'Title is required.' });
        if (!author) errors.push({ row: rowNum, column: 'author', message: 'Author is required.' });
        if (!Number.isInteger(copies) || copies < 1 || copies > 1000) errors.push({ row: rowNum, column: 'copies', message: 'Copies must be a whole number from 1 to 1000.' });
        if (errors.length === start) {
          seen.add(acc.toUpperCase());
          validRows.push({
            rowNum,
            skip: have.has(acc.toUpperCase()),
            accessionNo: acc,
            title,
            author,
            isbn: String(r.isbn || '').trim() || null,
            category: String(r.category || '').trim() || null,
            publisher: String(r.publisher || '').trim() || null,
            edition: String(r.edition || '').trim() || null,
            rackNo: String(r.rack_no || '').trim() || null,
            copies,
          });
        }
      }
    }

    const token = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(
      this.sessionFile(token),
      JSON.stringify({
        tenantId,
        userId,
        type,
        rows: validRows,
        errorCount: errors.length,
        expiresAt: Date.now() + SESSION_TTL_MS,
      }),
    );

    return {
      token,
      type,
      totalRows: rows.length,
      validCount: validRows.length,
      errorCount: errors.length,
      validRows: validRows.slice(0, 50),
      errors,
    };
  }

  async commitImport(tenantId: string, userId: string, rawType: string, token: string) {
    const type = this.assertValidType(rawType);
    if (!token) throw new BadRequestException('Validation token is required.');
    const fpath = this.sessionFile(token);
    if (!fs.existsSync(fpath)) {
      throw new NotFoundException('Import session expired or not found. Please re-validate your file.');
    }

    const session = JSON.parse(fs.readFileSync(fpath, 'utf8'));
    if (session.tenantId !== tenantId || session.type !== type || Date.now() > session.expiresAt) {
      throw new BadRequestException('Import validation token is invalid or expired.');
    }
    if (session.errorCount > 0) {
      throw new BadRequestException('Cannot commit while validation errors exist. Fix the file and re-validate.');
    }

    const rows: any[] = session.rows || [];
    const createdLogins: { role: string; identifier: string; name: string; password: string }[] = [];
    let imported = 0;
    let skipped = 0;

    if (type === 'staff') {
      const structures = await this.prisma.salaryStructure.findMany({
        where: { tenantId, status: { in: ['Active', 'active', 'ACTIVE'] } },
      });
      const structByName = new Map(structures.map((st) => [st.name.trim().toLowerCase(), st]));

      const res = await this.staffService.bulkImport(
        tenantId,
        rows.map((r) => {
          const matchedStruct = r.salaryStructureName
            ? structByName.get(String(r.salaryStructureName).trim().toLowerCase())
            : undefined;
          const resolvedBasic = r.basicSalary > 0 ? r.basicSalary : (matchedStruct ? Number(matchedStruct.basicSalary) || 0 : 0);
          return {
            employeeCode: r.employeeCode,
            firstName: r.firstName,
            lastName: r.lastName,
            email: r.email,
            phone: r.phone,
            department: r.department,
            designation: r.designation || matchedStruct?.designationName || 'Staff',
            staffType: r.staffType,
            joiningDate: r.joiningDate,
            basicSalary: resolvedBasic,
            bankAccount: r.bankAccount,
            bankIfsc: r.bankIfsc,
            panNumber: r.panNumber,
            uan: r.uan,
            esiNumber: r.esiNumber,
          };
        }),
      );
      imported = res.imported || 0;
      if (Array.isArray(res.errors) && res.errors.length > 0) {
        throw new BadRequestException(`Staff import failed: ${res.errors[0].reason}`);
      }
      for (const s of res.results || []) {
        if (s?.temporaryPassword) {
          createdLogins.push({
            role: 'STAFF',
            identifier: s.email || s.employeeCode,
            name: `${s.firstName || ''} ${s.lastName || ''}`.trim(),
            password: s.temporaryPassword,
          });
        }
      }
    } else {
      const ay = await this.prisma.academicYear.findFirst({
        where: { tenantId },
        orderBy: { startDate: 'desc' },
      });
      const activeAyName = ay?.name || `${new Date().getFullYear()}-${new Date().getFullYear() + 1}`;

      // Pre-hash all passwords BEFORE opening the database transaction so large imports do not time out.
      const prehashedStudents: Map<number, { stuPwd: string; stuHash: string; parPwd?: string; parHash?: string }> = new Map();
      if (type === 'students') {
        for (let idx = 0; idx < rows.length; idx++) {
          const r = rows[idx];
          const stuPwd = this.generateOneTimePassword();
          const stuHash = await bcrypt.hash(stuPwd, 10);
          let parPwd: string | undefined;
          let parHash: string | undefined;
          if (r.parentEmail && r.parentName) {
            parPwd = this.generateOneTimePassword();
            parHash = await bcrypt.hash(parPwd, 10);
          }
          prehashedStudents.set(idx, { stuPwd, stuHash, parPwd, parHash });
        }
      }

      await this.prisma.$transaction(
        async (tx) => {
          if (type === 'students') {
            for (let idx = 0; idx < rows.length; idx++) {
              const r = rows[idx];
              const creds = prehashedStudents.get(idx)!;
              const stuEmail = r.email || `${r.rollNumber.toLowerCase()}@student.local`;
              const stuPwd = creds.stuPwd;
              const stuHash = creds.stuHash;
              const stuUser = await tx.user.create({
                data: {
                  tenantId,
                  name: `${r.firstName} ${r.lastName || ''}`.trim(),
                  email: stuEmail,
                  passwordHash: stuHash,
                  role: 'STUDENT',
                  rollNumber: r.rollNumber,
                  status: 'active',
                  mustChangePassword: true,
                },
              });
              createdLogins.push({ role: 'STUDENT', identifier: stuEmail, name: stuUser.name, password: stuPwd });

              const student = await tx.studentProfile.create({
                data: {
                  tenantId,
                  userId: stuUser.id,
                  rollNumber: r.rollNumber,
                  universityRegNo: r.universityRegNo,
                  apaarId: r.apaarId || null,
                  firstName: r.firstName,
                  lastName: r.lastName,
                  gender: r.gender,
                  dob: r.dob ? new Date(r.dob) : null,
                  email: stuEmail,
                  phone: r.phone,
                  programId: r.programId,
                  cohortId: r.cohortId,
                  sectionId: r.sectionId,
                  currentSemester: r.currentSemester,
                  admissionType: r.admissionType,
                  admissionCategory: r.admissionCategory || null,
                  entrySemester: r.entrySemester,
                  parentName: r.parentName,
                  parentPhone: r.parentPhone,
                  parentEmail: r.parentEmail,
                  status: 'Active',
                },
              });

              await tx.studentSemesterHistory.create({
                data: {
                  tenantId,
                  studentId: student.id,
                  cohortId: r.cohortId,
                  cohortName: r.cohortName,
                  semester: r.currentSemester,
                  academicYear: activeAyName,
                  result: 'Imported',
                  reason: 'Go-live data import',
                  doneBy: userId,
                },
              });

              if (r.parentEmail && r.parentName) {
                const parPwd = creds.parPwd!;
                const parHash = creds.parHash!;
                let parUser = await tx.user.findFirst({ where: { tenantId, email: r.parentEmail } });
                if (!parUser) {
                  parUser = await tx.user.create({
                    data: {
                      tenantId,
                      name: r.parentName,
                      email: r.parentEmail,
                      passwordHash: parHash,
                      role: 'PARENT',
                      status: 'active',
                      mustChangePassword: true,
                    },
                  });
                  createdLogins.push({ role: 'PARENT', identifier: r.parentEmail, name: r.parentName, password: parPwd });
                }
                await tx.parentProfile.create({
                  data: {
                    tenantId,
                    userId: parUser.id,
                    studentId: student.id,
                    fatherName: r.parentName,
                    email: r.parentEmail,
                    phone: r.parentPhone || '',
                  },
                });
              }
              imported++;
            }
          } else if (type === 'results') {
            const examCache = new Map<string, string>();
            const scheduleCache = new Map<string, string>();

            for (const r of rows) {
              const examKey = `${r.semester}::${r.examMonthYear}`;
              let examId = examCache.get(examKey);
              if (!examId) {
                const existingExam = await tx.exam.findFirst({
                  where: { tenantId, semester: r.semester, title: `Imported Results (${r.examMonthYear})` },
                });
                const exam =
                  existingExam ||
                  (await tx.exam.create({
                    data: {
                      tenantId,
                      title: `Imported Results (${r.examMonthYear})`,
                      examType: 'REGULAR',
                      academicYear: activeAyName,
                      semester: r.semester,
                      status: 'PUBLISHED',
                      resultsPublished: true,
                      resultsPublishedAt: new Date(),
                    },
                  }));
                examId = exam.id;
                examCache.set(examKey, examId);
              }

              const schKey = `${examId}::${r.subjectId}`;
              let scheduleId = scheduleCache.get(schKey);
              if (!scheduleId) {
                const existingSch = await tx.examSchedule.findFirst({
                  where: { tenantId, examId, subjectId: r.subjectId },
                });
                const sch =
                  existingSch ||
                  (await tx.examSchedule.create({
                    data: {
                      tenantId,
                      examId,
                      subjectId: r.subjectId,
                      date: new Date(),
                      startTime: '10:00',
                      endTime: '13:00',
                      maxMarks: 100,
                      passMarks: 40,
                    },
                  }));
                scheduleId = sch.id;
                scheduleCache.set(schKey, scheduleId);
              }

              await tx.examMark.upsert({
                where: { scheduleId_studentId: { scheduleId, studentId: r.studentId } },
                create: {
                  tenantId,
                  scheduleId,
                  studentId: r.studentId,
                  marksObtained: r.totalMarks,
                  maxMarks: 100,
                  isAbsent: r.result === 'ABSENT',
                  grade: r.grade,
                  remarks: `Imported (${r.examMonthYear})`,
                },
                update: {
                  marksObtained: r.totalMarks,
                  isAbsent: r.result === 'ABSENT',
                  grade: r.grade,
                },
              });

              if (r.result === 'FAIL' || r.result === 'ABSENT') {
                const existsBacklog = await tx.examBacklog.findFirst({
                  where: { tenantId, studentId: r.studentId, subjectId: r.subjectId, status: 'Pending' },
                });
                if (!existsBacklog) {
                  await tx.examBacklog.create({
                    data: {
                      tenantId,
                      studentId: r.studentId,
                      subjectId: r.subjectId,
                      examId,
                      semester: r.semester,
                      status: 'Pending',
                      remarks: `Imported backlog (${r.examMonthYear})`,
                    },
                  });
                }
              }
              imported++;
            }
          } else if (type === 'fee_balances') {
            for (const r of rows) {
              const invoiceNumber = await generateTenantInvoiceNumber(tx as any, tenantId);
              const balance = Math.max(0, r.totalDue - r.paidSoFar);
              const status = balance === 0 ? 'PAID' : r.paidSoFar > 0 ? 'PARTIAL' : 'PENDING';
              const inv = await tx.studentInvoice.create({
                data: {
                  tenantId,
                  studentId: r.studentId,
                  invoiceNumber,
                  title: `Semester ${r.semester} Opening Fee Balance`,
                  academicYear: activeAyName,
                  semester: `Semester ${r.semester}`,
                  totalAmount: r.totalDue,
                  paidAmount: r.paidSoFar,
                  balanceAmount: balance,
                  dueDate: new Date(),
                  status,
                },
              });

              if (r.paidSoFar > 0) {
                const receiptNo = r.lastReceiptNo || `IMP-REC-${Date.now()}-${imported + 1}`;
                await tx.feePayment.create({
                  data: {
                    tenantId,
                    invoiceId: inv.id,
                    receiptNumber: receiptNo,
                    amountPaid: r.paidSoFar,
                    paymentMode: 'IMPORTED',
                    transactionRef: r.lastReceiptNo || null,
                    paidAt: r.lastPaidDate ? new Date(r.lastPaidDate) : new Date(),
                  },
                });
              }
              imported++;
            }
          } else if (type === 'programs') {
            const deptIds = new Map<string, string>();
            for (const d of await tx.department.findMany({ where: { tenantId }, select: { id: true, code: true } })) deptIds.set(d.code.toUpperCase(), d.id);
            for (const r of rows) {
              if (r.skip) {
                skipped++;
                continue;
              }
              let deptId = deptIds.get(r.deptCode);
              if (!deptId) {
                const d = await tx.department.create({ data: { tenantId, code: r.deptCode, name: r.deptName || r.deptCode } });
                deptId = d.id;
                deptIds.set(r.deptCode, d.id);
              }
              await tx.program.create({
                data: {
                  tenantId,
                  departmentId: deptId,
                  code: r.code,
                  name: r.name,
                  type: r.level,
                  durationYears: r.durationYears,
                  termType: r.termType,
                  degreeCode: r.degreeCode,
                  branchName: r.branchName,
                },
              });
              imported++;
            }
          } else if (type === 'batches') {
            for (const r of rows) {
              if (r.skip) {
                skipped++;
                continue;
              }
              await tx.cohort.create({
                data: {
                  tenantId,
                  programId: r.programId,
                  academicYearId: r.academicYearId,
                  regulationId: r.regulationId,
                  name: r.name,
                  semesterName: r.semesterName,
                  status: 'active',
                  sections: { create: r.sections.map((n: string) => ({ tenantId, name: n, maxStudents: r.maxStudents })) },
                },
              });
              imported++;
            }
          } else if (type === 'allocations') {
            for (const r of rows) {
              if (r.skip) {
                skipped++;
                continue;
              }
              await tx.facultySubjectAllocation.create({
                data: {
                  tenantId,
                  staffId: r.staffId,
                  subjectId: r.subjectId,
                  cohortId: r.cohortId,
                  sectionId: r.sectionId,
                  cohortName: r.cohortName,
                  semesterName: r.semesterName,
                  academicYear: r.academicYear,
                  status: 'ACTIVE',
                },
              });
              imported++;
            }
          } else if (type === 'library_books') {
            const catIds = new Map<string, string>();
            for (const c of await tx.libraryCategory.findMany({ where: { tenantId }, select: { id: true, name: true } })) catIds.set(c.name.toLowerCase(), c.id);
            for (const r of rows) {
              if (r.skip) {
                skipped++;
                continue;
              }
              let categoryId: string | null = null;
              if (r.category) {
                categoryId = catIds.get(r.category.toLowerCase()) || null;
                if (!categoryId) {
                  const c = await tx.libraryCategory.create({ data: { tenantId, name: r.category } });
                  categoryId = c.id;
                  catIds.set(r.category.toLowerCase(), c.id);
                }
              }
              await tx.libraryBook.create({
                data: {
                  tenantId,
                  categoryId,
                  accessionNo: r.accessionNo,
                  title: r.title,
                  author: r.author,
                  isbn: r.isbn,
                  publisher: r.publisher,
                  edition: r.edition,
                  rackNo: r.rackNo,
                  totalCopies: r.copies,
                  availableCopies: r.copies,
                },
              });
              imported++;
            }
          } else if (type === 'subjects') {
            for (const r of rows) {
              if (r.skip) {
                skipped++;
                continue;
              }
              await tx.subject.create({
                data: {
                  tenantId,
                  programId: r.programId,
                  departmentId: r.departmentId,
                  regulationId: r.regulationId,
                  semester: r.semester,
                  code: r.code,
                  name: r.name,
                  type: r.type,
                  credits: r.credits,
                  internalMaxMarks: r.internalMaxMarks ?? null,
                  externalMaxMarks: r.externalMaxMarks ?? null,
                  status: 'active',
                },
              });
              imported++;
            }
          }
        },
        { timeout: 300000 },
      );
    }

    try { fs.unlinkSync(fpath); } catch { /* ignore */ }

    await this.auditService?.log({
      tenantId,
      module: 'Administration & Settings',
      subModule: 'Go-Live Data Import',
      action: 'CREATE',
      recordId: `import-${type}-${Date.now()}`,
      recordLabel: `Data import (${type}): ${imported} imported, ${skipped} skipped`,
    });

    const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const credentialsCsv =
      createdLogins.length > 0
        ? ['Role,Email / Login,Name,One-Time Password', ...createdLogins.map((l) => [l.role, l.identifier, l.name, l.password].map(esc).join(','))].join('\r\n')
        : null;

    return { type, total: rows.length, imported, skipped, createdLoginsCount: createdLogins.length, credentialsCsv };
  }
}
