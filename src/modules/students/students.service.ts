import { formatDmy } from '../../common/helpers/date-format.helper';
import { checkEmail, checkPhone, optionalText, requireText, requireTextIfPresent } from '../../common/helpers/input-validation.helper';
import { Injectable, NotFoundException, BadRequestException, ConflictException, InternalServerErrorException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { Role } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { assertStudentCapacity } from '../../common/subscription/subscription.policy';
import { getStudentCurrentSubjects, getTenantExemptionsMap } from '../../common/helpers/student-subjects.helper';
import { getActiveAcademicYear, getStudentAttendance, getAttendanceRules, eligibilityFromAttendance } from '../../common/helpers/attendance-calc.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';
import { assertRollNumberFree, normaliseRollNumber } from '../../common/helpers/roll-number.helper';
import { FilesService } from '../files/files.service';
import { generateCertificatePdfBuffer } from '../../common/helpers/simple-pdf.helper';
import {
  canStudentViewQuizResults,
  sanitizeQuizConfigForStudent,
  sanitizeStudentSubmission,
} from '../../common/helpers/assessment-quiz.helper';
import {
  ListQuery,
  parsePaging,
  isPagedRequest,
  pagedResult,
} from '../../common/helpers/paging.helper';
import { istDateRangeBounds, sendTabularExport, formatDateDDMMYYYY, parseImportDateDDMMYYYY, EXPORT_ROW_CAP } from '../../common/helpers/export.helper';

@Injectable()
export class StudentsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly filesService?: FilesService,
  ) {}

  private async buildStudentWhere(
    tenantId: string,
    query?: ListQuery,
    user?: any,
  ): Promise<{ where: any; empty?: boolean }> {
    const where: any = { tenantId };

    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    if (!isAdmin && role === 'FACULTY') {
      where.status = { notIn: ['Detained', 'Discontinued', 'Graduated', 'detained', 'discontinued', 'graduated'] };
      const userId = user?.id || user?.userId || user?.sub;
      const staff = userId
        ? await this.prisma.staffProfile.findFirst({
            where: { tenantId, userId },
            select: { id: true },
          })
        : null;
      if (!staff) return { where, empty: true };

      const hodDept = await this.prisma.department.findFirst({
        where: { tenantId, headStaffId: staff.id },
        select: { id: true },
      });
      if (hodDept) {
        where.program = { departmentId: hodDept.id };
      } else {
        const allocs = await this.prisma.facultySubjectAllocation.findMany({
          where: { tenantId, staffId: staff.id, sectionId: { not: null } },
          select: { sectionId: true },
        });
        const allowedSectionIds = Array.from(new Set(allocs.map((a) => a.sectionId).filter(Boolean) as string[]));
        if (allowedSectionIds.length === 0) return { where, empty: true };
        if (query?.sectionId && query.sectionId !== 'ALL') {
          if (!allowedSectionIds.includes(query.sectionId)) return { where, empty: true };
          where.sectionId = query.sectionId;
        } else {
          where.sectionId = { in: allowedSectionIds };
        }
      }
    }

    if (query?.departmentId && query.departmentId !== 'ALL' && !where.program?.departmentId) {
      where.program = { ...(where.program || {}), departmentId: query.departmentId };
    }
    if (query?.programId && query.programId !== 'ALL') {
      where.programId = query.programId;
    }
    if (query?.cohortId && query.cohortId !== 'ALL') {
      where.cohortId = query.cohortId;
    }
    if (query?.sectionId && query.sectionId !== 'ALL' && !where.sectionId) {
      where.sectionId = query.sectionId;
    }
    if (query?.semester && query.semester !== 'ALL' && !Number.isNaN(Number(query.semester))) {
      where.currentSemester = Number(query.semester);
    }
    if (query?.status && query.status !== 'ALL') {
      if (
        !isAdmin &&
        role === 'FACULTY' &&
        ['detained', 'discontinued', 'graduated'].includes(String(query.status).toLowerCase())
      ) {
        return { where, empty: true };
      }
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    const dateBounds = istDateRangeBounds(query?.from, query?.to);
    if (dateBounds) {
      where.createdAt = dateBounds;
    }
    if (String(query?.apaarMissing) === 'true' || String(query?.apaarMissing) === '1') {
      where.apaarId = null;
    }

    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { rollNumber: { contains: searchTerm, mode: 'insensitive' } },
        { universityRegNo: { contains: searchTerm, mode: 'insensitive' } },
        { apaarId: { contains: searchTerm, mode: 'insensitive' } },
        { firstName: { contains: searchTerm, mode: 'insensitive' } },
        { lastName: { contains: searchTerm, mode: 'insensitive' } },
        { email: { contains: searchTerm, mode: 'insensitive' } },
        { phone: { contains: searchTerm, mode: 'insensitive' } },
      ];
    }

    return { where };
  }

  async findAll(
    tenantId: string,
    query?: ListQuery,
    user?: any,
  ) {
    const { where, empty } = await this.buildStudentWhere(tenantId, query, user);
    if (empty) {
      return isPagedRequest(query)
        ? pagedResult([], 0, 1, 25, query?.withCounts === 'status' ? { counts: {} } : undefined)
        : [];
    }

    if (!isPagedRequest(query)) {
      const [students, exemptMap] = await Promise.all([
        this.prisma.studentProfile.findMany({
          where,
          orderBy: { rollNumber: 'asc' },
          include: {
            program: { select: { id: true, name: true, code: true, departmentId: true } },
            cohort: { select: { id: true, name: true } },
            section: { select: { id: true, name: true } },
          },
        }),
        getTenantExemptionsMap(this.prisma, tenantId),
      ]);
      return students.map((st) => ({
        ...st,
        exemptedSubjectIds: Array.from(exemptMap.get(st.id) || []),
      }));
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['rollNumber', 'firstName', 'createdAt', 'currentSemester', 'status'],
      'rollNumber:asc',
    );
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    if (typeof countsWhere.status === 'object' && !countsWhere.status?.notIn) {
      delete countsWhere.status;
    }

    const [students, total, exemptMap, statusGroups] = await Promise.all([
      this.prisma.studentProfile.findMany({
        where,
        skip,
        take,
        orderBy,
        include: {
          program: { select: { id: true, name: true, code: true, departmentId: true } },
          cohort: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } },
        },
      }),
      this.prisma.studentProfile.count({ where }),
      getTenantExemptionsMap(this.prisma, tenantId),
      wantCounts
        ? this.prisma.studentProfile.groupBy({
            by: ['status'],
            where: countsWhere,
            _count: { _all: true },
          })
        : Promise.resolve(null),
    ]);

    const items = students.map((st) => ({
      ...st,
      exemptedSubjectIds: Array.from(exemptMap.get(st.id) || []),
    }));

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'Unknown')] = row._count?._all ?? 0;
      }
    }

    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async lookup(tenantId: string, query?: ListQuery, user?: any, withParent = false) {
    const { where, empty } = await this.buildStudentWhere(tenantId, query, user);
    if (empty) return [];
    const limit = Math.min(100, Math.max(1, Number(query?.limit) || 20));
    return this.prisma.studentProfile.findMany({
      where,
      take: limit,
      orderBy: { rollNumber: 'asc' },
      select: {
        id: true,
        rollNumber: true,
        universityRegNo: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        currentSemester: true,
        status: true,
        programId: true,
        cohortId: true,
        sectionId: true,
        program: { select: { id: true, name: true, code: true } },
        cohort: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        ...(withParent ? { parentName: true, parentPhone: true, parentEmail: true, motherName: true } : {}),
      },
    });
  }

  async exportList(tenantId: string, query?: ListQuery, user?: any) {
    const { where, empty } = await this.buildStudentWhere(tenantId, query, user);
    if (empty) return [];
    const { orderBy } = parsePaging(
      query || {},
      ['rollNumber', 'firstName', 'createdAt', 'currentSemester', 'status'],
      'rollNumber:asc',
    );
    return this.prisma.studentProfile.findMany({
      where,
      take: 50_001,
      orderBy,
      include: {
        program: { select: { name: true, code: true } },
        cohort: { select: { name: true } },
        section: { select: { name: true } },
      },
    });
  }

  async findById(tenantId: string, id: string) {
    const student = await this.prisma.studentProfile.findFirst({
      where: { id, tenantId },
      include: {
        program: true,
        cohort: true,
        section: true,
        semesterHistory: { orderBy: { recordedAt: 'desc' } },
        user: { select: { id: true, email: true, status: true, createdAt: true } },
        invoices: {
          orderBy: { createdAt: 'desc' },
          include: {
            payments: { orderBy: { paidAt: 'desc' } },
          },
        },
        transportSubscriptions: {
          orderBy: { createdAt: 'desc' },
          include: {
            route: { select: { id: true, routeName: true, routeNumber: true } },
            stop: { select: { id: true, stopName: true, stopFee: true } },
          },
        },
        hostelAllocations: {
          orderBy: { createdAt: 'desc' },
          include: {
            room: {
              include: {
                hostel: { select: { id: true, name: true, type: true } },
              },
            },
          },
        },
        attendanceRecords: {
          include: {
            subject: { select: { id: true, code: true, name: true } },
          },
        },
        examMarks: {
          include: {
            schedule: {
              include: {
                subject: { select: { id: true, code: true, name: true, credits: true } },
                exam: true,
              },
            },
          },
        },
      },
    });

    if (!student) {
      throw new NotFoundException(`Student #${id} not found.`);
    }

    const [parentAccounts, programSubjects] = await Promise.all([
      this.prisma.parentProfile.findMany({
        where: { tenantId, studentId: id },
        select: {
          id: true,
          fatherName: true,
          email: true,
          phone: true,
          relationship: true,
          userId: true,
        },
      }),
      student.programId
        ? this.prisma.subject.findMany({
            where: { tenantId, programId: student.programId },
            orderBy: { code: 'asc' },
          })
        : Promise.resolve([]),
    ]);

    const attRecords = student.attendanceRecords || [];
    const totalSessions = attRecords.length;
    const presentSessions = attRecords.filter((r: any) =>
      ['PRESENT', 'LATE', 'OD'].includes(String(r.status || '').toUpperCase()),
    ).length;
    const attendancePct = totalSessions > 0 ? Number(((presentSessions / totalSessions) * 100).toFixed(1)) : null;

    const invoices = (student.invoices || []).map((inv: any) => {
      const amount = Number(inv.totalAmount || 0);
      const paidAmount = Number(inv.paidAmount || 0);
      const balance = Number(inv.balanceAmount ?? Math.max(0, amount - paidAmount));
      const latestPayment = (inv.payments || [])[0] || null;
      return {
        ...inv,
        amount,
        paidAmount,
        balance,
        description: inv.title || inv.semester || 'Academic / Term Fee',
        paymentDate: latestPayment?.paidAt || null,
        paymentMode: latestPayment?.paymentMode || null,
        transactionRef: latestPayment?.transactionRef || null,
      };
    });
    const feeBalance = invoices.reduce((sum: number, inv: any) => sum + inv.balance, 0);

    const courses = (programSubjects || []).map((subj: any) => {
      const subjAtt = attRecords.filter((r: any) => r.subjectId === subj.id);
      const subjPresent = subjAtt.filter((r: any) =>
        ['PRESENT', 'LATE', 'OD'].includes(String(r.status || '').toUpperCase()),
      ).length;
      const subjMarks = (student.examMarks || []).filter((m: any) => m.schedule?.subjectId === subj.id);
      const latestMark = subjMarks[0] || null;
      return {
        id: subj.id,
        code: subj.code,
        title: subj.name,
        credits: subj.credits ?? 3,
        semesterNumber: subj.semesterNumber || null,
        attendancePct: subjAtt.length > 0 ? Math.round((subjPresent / subjAtt.length) * 100) : null,
        internalMarks: latestMark ? `${latestMark.marksObtained ?? '—'}${latestMark.maxMarks ? ` / ${latestMark.maxMarks}` : ''}` : null,
        grade: latestMark?.grade || null,
      };
    });

    return {
      ...student,
      invoices,
      feeBalance,
      attendancePct,
      attendanceSummary: totalSessions > 0 ? `${presentSessions}/${totalSessions} Sessions Attended` : 'No Attendance Records',
      courses,
      parentAccounts,
    };
  }

  async getStudentAttendanceDetails(tenantId: string, studentId: string, user?: any) {
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: {
        id: true,
        currentSemester: true,
        sectionId: true,
        program: { select: { departmentId: true } },
      },
    });
    if (!student) throw new NotFoundException('Student profile not found.');

    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    if (!isAdmin && role === 'FACULTY') {
      const userId = user?.id || user?.userId || user?.sub;
      const staff = userId
        ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } })
        : null;
      if (!staff) throw new NotFoundException('Student profile not found.');
      const hodDept = await this.prisma.department.findFirst({
        where: { tenantId, headStaffId: staff.id },
        select: { id: true },
      });
      if (hodDept) {
        if (student.program?.departmentId !== hodDept.id) {
          throw new NotFoundException('Student is outside your department.');
        }
      } else {
        const allocs = await this.prisma.facultySubjectAllocation.findMany({
          where: { tenantId, staffId: staff.id, sectionId: { not: null } },
          select: { sectionId: true },
        });
        const allowed = new Set(allocs.map((a) => a.sectionId).filter(Boolean));
        if (!student.sectionId || !allowed.has(student.sectionId)) {
          throw new NotFoundException('Student is outside your allocated sections.');
        }
      }
    }

    const [att, recentRecords, condonations] = await Promise.all([
      getStudentAttendance(this.prisma, tenantId, studentId),
      this.prisma.periodAttendance.findMany({
        where: { tenantId, studentId },
        orderBy: [{ session: { sessionDate: 'desc' } }, { session: { periodNumber: 'desc' } }],
        take: 100,
        include: {
          session: {
            select: {
              id: true,
              sessionDate: true,
              periodNumber: true,
              topicTaught: true,
              subject: { select: { id: true, code: true, name: true } },
            },
          },
        },
      }),
      this.prisma.attendanceCondonation.findMany({
        where: { tenantId, studentId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, semester: true, reason: true, createdAt: true },
      }),
    ]);

    return {
      ...att,
      eligibility: eligibilityFromAttendance(att),
      recentRecords: recentRecords.map((r) => ({
        id: r.id,
        date: r.session?.sessionDate,
        periodNumber: r.session?.periodNumber,
        topic: r.session?.topicTaught || '',
        subjectCode: r.session?.subject?.code || '',
        subjectName: r.session?.subject?.name || '',
        status: r.status,
      })),
      condonations,
    };
  }

  async create(tenantId: string, dto: any) {
    const rawRoll = dto.rollNumber || dto.roll_number;
    const firstName = dto.firstName || dto.first_name;
    const lastName = dto.lastName || dto.last_name || null;
    const email = dto.email || null;
    const phone = dto.phone || null;

    if (!rawRoll || !firstName) {
      throw new BadRequestException('Roll Number and First Name are required.');
    }
    // M6: length, email and phone checks on the server.
    requireText(rawRoll, 'Roll number', 50);
    requireText(firstName, 'First name', 100);
    optionalText(lastName, 'Last name', 100);
    checkEmail(email, 'Email');
    checkPhone(phone, 'Phone number');
    checkPhone(dto.parentPhone ?? dto.parent_phone, 'Parent phone number');

    // Check roll number format and case-insensitive uniqueness within this tenant
    const rollNumber = await assertRollNumberFree(this.prisma, tenantId, rawRoll);
    const universityRegNo = dto.universityRegNo || dto.university_reg_no
      ? String(dto.universityRegNo || dto.university_reg_no).trim().toUpperCase()
      : null;
    const rawApaar = dto.apaarId ?? dto.apaar_id;
    const apaarId = rawApaar ? String(rawApaar).trim() : null;
    if (apaarId) {
      if (!/^\d{12}$/.test(apaarId)) {
        throw new BadRequestException('APAAR / ABC ID must be exactly 12 digits.');
      }
      const apaarClash = await this.prisma.studentProfile.findFirst({
        where: { tenantId, apaarId },
        select: { firstName: true, lastName: true, rollNumber: true },
      });
      if (apaarClash) {
        throw new ConflictException(`APAAR ID ${apaarId} is already assigned to ${apaarClash.firstName} ${apaarClash.lastName || ''} (${apaarClash.rollNumber}).`.trim());
      }
    }

    // Subscription plan limit: block new students beyond the plan's maxStudents
    await assertStudentCapacity(this.prisma, tenantId, 1);

    // Create User auth account + StudentProfile atomically so a student is never saved without a login
    let temporaryPassword: string | null = null;
    // Linked records must belong to this institution.
    let cohortIdForCreate = dto.cohortId || dto.cohort_id || null;
    if (!cohortIdForCreate && (dto.cohortName || dto.cohort_name || dto.cohort)) {
      const chName = String(dto.cohortName || dto.cohort_name || dto.cohort).trim();
      const matchedCh = await this.prisma.cohort.findFirst({
        where: { tenantId, name: { equals: chName, mode: 'insensitive' } },
        select: { id: true },
      });
      if (matchedCh) cohortIdForCreate = matchedCh.id;
    }
    let resolvedProgramId = dto.programId || dto.program_id || null;
    if (!resolvedProgramId && (dto.programCode || dto.program_code || dto.programName || dto.program_name || dto.program)) {
      const pKey = String(dto.programCode || dto.program_code || dto.programName || dto.program_name || dto.program).trim();
      const matchedProg = await this.prisma.program.findFirst({
        where: {
          tenantId,
          OR: [
            { code: { equals: pKey, mode: 'insensitive' } },
            { name: { equals: pKey, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
      });
      if (matchedProg) resolvedProgramId = matchedProg.id;
    }
    let resolvedSectionId = dto.sectionId || dto.section_id || null;
    if (!resolvedSectionId && cohortIdForCreate && (dto.sectionName || dto.section_name || dto.section)) {
      const sName = String(dto.sectionName || dto.section_name || dto.section).trim();
      const matchedSec = await this.prisma.section.findFirst({
        where: { tenantId, cohortId: cohortIdForCreate, name: { equals: sName, mode: 'insensitive' } },
        select: { id: true },
      });
      if (matchedSec) resolvedSectionId = matchedSec.id;
    }
    await assertSameTenant(this.prisma, tenantId, [['cohort', cohortIdForCreate, 'Batch'], ['section', resolvedSectionId, 'Section'], ['program', resolvedProgramId, 'Program']]);
    let resolvedSem = (dto.currentSemester || dto.current_semester || dto.semester)
      ? parseInt(String(dto.currentSemester || dto.current_semester || dto.semester), 10)
      : null;
    if (cohortIdForCreate && (!resolvedSem || !resolvedProgramId)) {
      const ch = await this.prisma.cohort.findFirst({
        where: { id: cohortIdForCreate, tenantId },
        select: { semesterName: true, programId: true },
      });
      if (ch) {
        if (!resolvedSem) resolvedSem = this.parseSemesterNum(ch.semesterName);
        if (!resolvedProgramId && ch.programId) resolvedProgramId = ch.programId;
      }
    }
    const effectiveSem = resolvedSem && resolvedSem >= 1 ? resolvedSem : 1;

    const created = await this.prisma.$transaction(async (tx) => {
      let userId: string | null = null;
      if (dto.createAuthAccount !== false) {
        if (email) {
          const existingEmailUser = await tx.user.findFirst({
            where: { tenantId, email: { equals: email, mode: 'insensitive' } },
            select: { id: true },
          });
          if (existingEmailUser) {
            throw new ConflictException(`Email '${email}' is already registered in this institution.`);
          }
        }
        const existingRollUser = await tx.user.findFirst({
          where: { tenantId, rollNumber: { equals: rollNumber, mode: 'insensitive' } },
          select: { id: true },
        });
        if (existingRollUser) {
          throw new ConflictException(`A login with roll number '${rollNumber}' already exists in this institution.`);
        }
        const plainPassword = dto.password ? String(dto.password) : crypto.randomBytes(6).toString('base64url');
        const passwordHash = await bcrypt.hash(plainPassword, 10);
        const user = await tx.user.create({
          data: {
            tenantId,
            role: Role.STUDENT,
            name: `${firstName} ${lastName || ''}`.trim(),
            email: email || null,
            passwordHash,
            mustChangePassword: true,
            phone,
            rollNumber,
            program: dto.programName || dto.program_name || null,
            semester: String(effectiveSem),
          },
        });
        userId = user.id;
        if (!dto.password) temporaryPassword = plainPassword;
      }

      return tx.studentProfile.create({
        data: {
          tenantId,
          userId,
          rollNumber,
          universityRegNo,
          apaarId,
          firstName,
          lastName,
          email,
          phone,
          programId: resolvedProgramId,
          cohortId: cohortIdForCreate,
          sectionId: resolvedSectionId,
          currentSemester: effectiveSem,
          parentName: dto.parentName || dto.parent_name || null,
          parentPhone: dto.parentPhone || dto.parent_phone || null,
          parentEmail: dto.parentEmail || dto.parent_email || null,
          motherName: dto.motherName || dto.mother_name || null,
          gender: dto.gender || null,
          dob: (dto.dob || dto.dateOfBirth || dto.date_of_birth) ? new Date(dto.dob || dto.dateOfBirth || dto.date_of_birth) : null,
          bloodGroup: dto.bloodGroup || dto.blood_group || null,
          admissionCategory: dto.admissionCategory || dto.admission_category || dto.category || null,
          intakeType: dto.intakeType || dto.intake_type || null,
          previousInstitute: dto.previousInstitute || dto.previous_institute || null,
          previousQualifyingExam: dto.previousQualifyingExam || dto.previous_qualifying_exam || null,
          previousMarksPercentage: dto.previousMarksPercentage || dto.previous_marks_percentage || null,
          transferOrderRef: dto.transferOrderRef || dto.transfer_order_ref || null,
          aadharNumber: dto.aadharNumber || dto.aadhar_number || null,
          emergencyContact: dto.emergencyContact || dto.emergency_contact || null,
          address: dto.address || null,
          city: dto.city || null,
          state: dto.state || null,
          pincode: dto.pincode || null,
          status: (!dto.status || String(dto.status).toLowerCase() === 'active') ? 'Active' : dto.status,
        },
        include: {
          program: true,
          cohort: true,
          section: true,
        },
      });
    });
    if (!dto._bulkImport) {
      await this.auditService?.log({
        tenantId,
        module: 'Student Self-Service',
        subModule: 'Student Directory',
        action: 'CREATE',
        recordId: created.id,
        recordLabel: `Student: ${created.firstName} ${created.lastName || ''} (${created.rollNumber})`.trim(),
      });
    }
    // D1: Add Student can also create the parent login (same as Admissions enrolment).
    // A problem with the parent login never undoes the student: it is reported back instead.
    let parentLogin: { email: string; temporaryPassword?: string; linkedExisting?: boolean } | null = null;
    let parentLoginError: string | null = null;
    const wantsParentLogin = dto.createParentLogin === true || dto.createParentLogin === 'true';
    if (wantsParentLogin && !dto._bulkImport) {
      const pEmail = String(dto.parentEmail || dto.parent_email || '').trim();
      const pName = String(dto.parentName || dto.parent_name || '').trim();
      const pPhone = String(dto.parentPhone || dto.parent_phone || '').trim();
      if (!pEmail || !pName || !pPhone) {
        parentLoginError = 'Parent login not created: parent name, phone and email are all needed.';
      } else {
        try {
          const res = await this.createParentForStudent(tenantId, created.id, {
            fatherName: pName,
            motherName: dto.motherName || dto.mother_name || undefined,
            email: pEmail,
            phone: pPhone,
            relationship: 'Parent',
          });
          parentLogin = res.temporaryPassword
            ? { email: pEmail.toLowerCase(), temporaryPassword: res.temporaryPassword }
            : { email: pEmail.toLowerCase(), linkedExisting: true };
        } catch (e: any) {
          parentLoginError = `Parent login not created: ${e?.response?.message || e?.message || 'unknown error'}`;
        }
      }
    }
    return {
      ...created,
      ...(temporaryPassword ? { temporaryPassword } : {}),
      ...(parentLogin ? { parentLogin } : {}),
      ...(parentLoginError ? { parentLoginError } : {}),
    };
  }

  async bulkImport(tenantId: string, students: any[]) {
    const results = [];
    for (let i = 0; i < students.length; i++) {
      const s = students[i];
      const rowNum = i + 1;
      try {
        const rollNumber = s.rollNumber || s.roll_number;
        const firstName = s.firstName || s.first_name;
        if (!rollNumber || !firstName) continue;

        const rawDob = s.dateOfBirth ?? s.date_of_birth ?? s.dob;
        const parsedDob = parseImportDateDDMMYYYY(rawDob, rowNum, 'Date of Birth');
        const rawAdm = s.admissionDate ?? s.admission_date;
        const parsedAdm = parseImportDateDDMMYYYY(rawAdm, rowNum, 'Admission Date');

        const existing = await this.prisma.studentProfile.findUnique({
          where: {
            tenantId_rollNumber: { tenantId, rollNumber }
          }
        });
        if (existing) {
          results.push({ rollNumber, row: rowNum, success: true, id: existing.id, status: 'existing' });
          continue;
        }

        const created = await this.create(tenantId, {
          ...s,
          ...(parsedDob ? { dob: parsedDob } : {}),
          ...(parsedAdm ? { admissionDate: parsedAdm } : {}),
          _bulkImport: true,
        });
        results.push({
          rollNumber,
          row: rowNum,
          success: true,
          id: created.id,
          status: 'created',
          ...(created.temporaryPassword ? { temporaryPassword: created.temporaryPassword } : {}),
        });
      } catch (err: any) {
        results.push({ rollNumber: s.rollNumber || s.roll_number, row: rowNum, success: false, error: err.message });
      }
    }
    const importedCount = results.filter(r => r.success && r.status === 'created').length;
    if (importedCount > 0) {
      await this.auditService?.log({
        tenantId,
        module: 'Student Self-Service',
        subModule: 'Bulk Student Import',
        action: 'CREATE',
        recordId: `bulk-stu-${Date.now()}`,
        recordLabel: `Bulk student import: ${importedCount} student(s) added`,
      });
    }
    return {
      total: students.length,
      imported: importedCount,
      existing: results.filter(r => r.success && r.status === 'existing').length,
      failed: results.filter(r => !r.success).length,
      details: results
    };
  }

  async checkRollNumberAvailable(tenantId: string, value: string, exceptId?: string) {
    const norm = normaliseRollNumber(value || '');
    if (!norm) return { available: false, error: 'Roll number is required.' };
    if (!/^[A-Z0-9\-\/]{3,30}$/.test(norm)) {
      return { available: false, error: '3–30 letters, digits, - or / only.' };
    }
    const clash = await this.prisma.studentProfile.findFirst({
      where: {
        tenantId,
        rollNumber: { equals: norm, mode: 'insensitive' },
        ...(exceptId ? { NOT: { id: exceptId } } : {}),
      },
      select: { firstName: true, lastName: true },
    });
    if (clash) {
      const usedBy = `${clash.firstName || ''} ${clash.lastName || ''}`.trim() || 'another student';
      return { available: false, usedBy };
    }
    return { available: true, normalized: norm };
  }

  async update(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.studentProfile.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      throw new NotFoundException(`Student #${id} not found.`);
    }
    // M6: same checks as create, for the fields being changed.
    requireTextIfPresent(dto.firstName ?? dto.first_name, 'First name', 100);
    if ((dto.lastName ?? dto.last_name) !== undefined) optionalText(dto.lastName ?? dto.last_name, 'Last name', 100);
    if (dto.email !== undefined) checkEmail(dto.email, 'Email');
    if (dto.phone !== undefined) checkPhone(dto.phone, 'Phone number');
    if ((dto.parentPhone ?? dto.parent_phone) !== undefined) checkPhone(dto.parentPhone ?? dto.parent_phone, 'Parent phone number');
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['cohort', dto.cohortId !== undefined ? dto.cohortId : existing.cohortId, 'Batch'], ['section', dto.sectionId !== undefined ? dto.sectionId : existing.sectionId, 'Section'], ['program', dto.programId !== undefined ? dto.programId : existing.programId, 'Program']]);

    let nextRoll = existing.rollNumber;
    const incomingRoll = dto.rollNumber ?? dto.roll_number;
    const rollChanged = incomingRoll !== undefined && normaliseRollNumber(incomingRoll) !== normaliseRollNumber(existing.rollNumber);
    if (rollChanged) {
      nextRoll = await assertRollNumberFree(this.prisma, tenantId, incomingRoll, id);
    }

    const incomingUnivReg = dto.universityRegNo !== undefined ? dto.universityRegNo : dto.university_reg_no;
    const nextUnivReg = incomingUnivReg !== undefined
      ? (incomingUnivReg ? String(incomingUnivReg).trim().toUpperCase() : null)
      : (existing as any).universityRegNo;
    if (nextUnivReg && nextUnivReg !== (existing as any).universityRegNo) {
      const regClash = await this.prisma.studentProfile.findFirst({
        where: { tenantId, universityRegNo: nextUnivReg, NOT: { id } } as any,
        select: { firstName: true, lastName: true },
      });
      if (regClash) {
        throw new ConflictException(`University Reg. No. ${nextUnivReg} is already used by ${regClash.firstName} ${regClash.lastName || ''}.`.trim());
      }
    }

    const incomingApaar = dto.apaarId !== undefined ? dto.apaarId : dto.apaar_id;
    const nextApaar = incomingApaar !== undefined
      ? (incomingApaar ? String(incomingApaar).trim() : null)
      : (existing as any).apaarId;
    if (nextApaar) {
      if (!/^\d{12}$/.test(nextApaar)) {
        throw new BadRequestException('APAAR / ABC ID must be exactly 12 digits.');
      }
      if (nextApaar !== (existing as any).apaarId) {
        const apaarClash = await this.prisma.studentProfile.findFirst({
          where: { tenantId, apaarId: nextApaar, NOT: { id } } as any,
          select: { firstName: true, lastName: true, rollNumber: true },
        });
        if (apaarClash) {
          throw new ConflictException(`APAAR ID ${nextApaar} is already assigned to ${apaarClash.firstName} ${apaarClash.lastName || ''} (${apaarClash.rollNumber}).`.trim());
        }
      }
    }

    const updated = await this.prisma.studentProfile.update({
      where: { id },
      data: {
        rollNumber: nextRoll,
        ...(incomingUnivReg !== undefined ? { universityRegNo: nextUnivReg } as any : {}),
        ...(incomingApaar !== undefined ? { apaarId: nextApaar } as any : {}),
        firstName: dto.firstName ?? dto.first_name ?? existing.firstName,
        lastName: dto.lastName ?? dto.last_name ?? existing.lastName,
        email: dto.email !== undefined ? dto.email : existing.email,
        phone: dto.phone !== undefined ? dto.phone : existing.phone,
        programId: dto.programId !== undefined ? dto.programId : existing.programId,
        cohortId: dto.cohortId !== undefined ? dto.cohortId : existing.cohortId,
        sectionId: dto.sectionId !== undefined ? dto.sectionId : existing.sectionId,
        currentSemester: dto.currentSemester !== undefined ? parseInt(dto.currentSemester, 10) : existing.currentSemester,
        parentName: dto.parentName ?? dto.parent_name ?? existing.parentName,
        parentPhone: dto.parentPhone ?? dto.parent_phone ?? existing.parentPhone,
        parentEmail: dto.parentEmail ?? dto.parent_email ?? existing.parentEmail,
        motherName: dto.motherName ?? dto.mother_name ?? (existing as any).motherName,
        gender: dto.gender ?? existing.gender,
        dob: dto.dob !== undefined ? (dto.dob ? new Date(dto.dob) : null) : existing.dob,
        bloodGroup: dto.bloodGroup ?? dto.blood_group ?? existing.bloodGroup,
        admissionCategory: dto.admissionCategory ?? dto.admission_category ?? (existing as any).admissionCategory,
        intakeType: dto.intakeType ?? dto.intake_type ?? (existing as any).intakeType,
        previousInstitute: dto.previousInstitute ?? dto.previous_institute ?? (existing as any).previousInstitute,
        previousQualifyingExam: dto.previousQualifyingExam ?? dto.previous_qualifying_exam ?? (existing as any).previousQualifyingExam,
        previousMarksPercentage: dto.previousMarksPercentage ?? dto.previous_marks_percentage ?? (existing as any).previousMarksPercentage,
        transferOrderRef: dto.transferOrderRef ?? dto.transfer_order_ref ?? (existing as any).transferOrderRef,
        aadharNumber: dto.aadharNumber ?? dto.aadhar_number ?? (existing as any).aadharNumber,
        emergencyContact: dto.emergencyContact ?? dto.emergency_contact ?? (existing as any).emergencyContact,
        address: dto.address !== undefined ? dto.address : existing.address,
        city: dto.city !== undefined ? dto.city : (existing as any).city,
        state: dto.state !== undefined ? dto.state : (existing as any).state,
        pincode: dto.pincode !== undefined ? dto.pincode : (existing as any).pincode,
        status: dto.status ?? existing.status,
      },
      include: {
        program: true,
        cohort: true,
        section: true,
      },
    });
    if (rollChanged && existing.userId) {
      await this.prisma.user.update({ where: { id: existing.userId }, data: { rollNumber: nextRoll } }).catch(() => null);
    }
    if (rollChanged) {
      await this.auditService?.log({
        tenantId,
        module: 'Student Self-Service',
        subModule: 'Student Directory',
        action: 'ROLL_NUMBER_CHANGED',
        recordId: id,
        recordLabel: `${updated.firstName} ${updated.lastName || ''}`.trim(),
        fieldChanged: 'rollNumber',
        oldValue: existing.rollNumber,
        newValue: nextRoll,
      });
    }
    await this.auditService?.logDiff({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Student Directory',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Student: ${updated.firstName} ${updated.lastName || ''} (${updated.rollNumber})`.trim(),
      before: existing,
      after: updated,
      fields: ['firstName', 'lastName', 'email', 'phone', 'programId', 'cohortId', 'sectionId', 'currentSemester', 'status'],
    });
    return updated;
  }

  async delete(tenantId: string, id: string) {
    const existing = await this.prisma.studentProfile.findFirst({
      where: { id, tenantId },
    });

    if (!existing) {
      throw new NotFoundException(`Student #${id} not found.`);
    }

    const deleted = await this.prisma.$transaction(async (tx) => {
      const removed = await tx.studentProfile.delete({
        where: { id },
      });
      if (existing.userId) {
        await tx.user.deleteMany({
          where: { id: existing.userId, tenantId, role: Role.STUDENT },
        });
      }
      if (existing.rollNumber) {
        await tx.user.deleteMany({
          where: {
            tenantId,
            role: Role.STUDENT,
            rollNumber: { equals: existing.rollNumber, mode: 'insensitive' },
            studentProfile: { is: null },
          },
        });
      }
      return removed;
    });
    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Student Directory',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Student removed: ${existing.firstName} ${existing.lastName || ''} (${existing.rollNumber})`.trim(),
      oldValue: existing.rollNumber,
    });
    return deleted;
  }

  private parseSemesterNum(semesterName?: string | null): number {
    const m = String(semesterName || '').match(/\d+/);
    const n = m ? parseInt(m[0], 10) : 1;
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }

  async getPromotionPreview(tenantId: string, cohortIds: string[]) {
    const rules = await getAttendanceRules(this.prisma, tenantId);
    if (!cohortIds || cohortIds.length === 0) {
      return { rules, batches: [], students: [], mixedSemesters: false, currentSemester: 1, targetSemester: 2, isFinalSemester: false, missingFeePrograms: [] };
    }

    const cohorts = await this.prisma.cohort.findMany({
      where: { tenantId, id: { in: cohortIds } },
      include: {
        program: { include: { department: true } },
        academicYear: true,
        regulation: true,
      },
      orderBy: { name: 'asc' },
    });

    if (cohorts.length === 0) {
      return { rules, batches: [], students: [], mixedSemesters: false, currentSemester: 1, targetSemester: 2, isFinalSemester: false, missingFeePrograms: [] };
    }

    const batchItems = cohorts.map((c: any) => {
      const currSem = this.parseSemesterNum(c.semesterName);
      const isAnnual = String(c.program?.termType || '').toUpperCase() === 'ANNUAL';
      const maxSems = Number(c.program?.totalSemesters || ((c.program?.durationYears || 4) * (isAnnual ? 1 : 2))) || 8;
      return {
        id: c.id,
        name: c.name,
        semesterName: c.semesterName || `Semester ${currSem}`,
        currentSemester: currSem,
        maxSemesters: maxSems,
        isAnnual,
        programId: c.programId,
        programCode: c.program?.code || '',
        programName: c.program?.name || '',
        departmentId: c.program?.departmentId || null,
        departmentName: c.program?.department?.name || c.program?.name || 'General',
        academicYearName: c.academicYear?.name || null,
      };
    });

    const semSet = new Set(batchItems.map((b) => b.currentSemester));
    const mixedSemesters = semSet.size > 1;
    const currentSemester = batchItems[0].currentSemester;
    const maxAllowed = Math.min(...batchItems.map((b) => b.maxSemesters));
    const isFinalSemester = currentSemester >= maxAllowed;
    const targetSemester = isFinalSemester ? currentSemester : currentSemester + 1;

    // Check if Fee Matrix has an active structure for targetSemester per program
    const programIds = Array.from(new Set(batchItems.map((b) => b.programId).filter(Boolean))) as string[];
    const missingFeePrograms: Array<{ programId: string; programCode: string; programName: string }> = [];
    if (!isFinalSemester && programIds.length > 0) {
      const feeStructures = await this.prisma.feeStructure.findMany({
        where: { tenantId, programId: { in: programIds }, status: { equals: 'ACTIVE', mode: 'insensitive' } },
      });
      for (const b of batchItems) {
        if (!b.programId) continue;
        if (missingFeePrograms.some((m) => m.programId === b.programId)) continue;
        const hasTargetFee = feeStructures.some((fs: any) => {
          if (fs.programId !== b.programId) return false;
          if (fs.semester != null) return Number(fs.semester) === targetSemester;
          return new RegExp(`(?:Semester|Year)\\s+${targetSemester}(?:\\b|\\s|\\))`, 'i').test(fs.name || '');
        });
        if (!hasTargetFee) {
          missingFeePrograms.push({
            programId: b.programId,
            programCode: b.programCode,
            programName: b.programName,
          });
        }
      }
    }

    const activeStudents = await this.prisma.studentProfile.findMany({
      where: {
        tenantId,
        cohortId: { in: cohorts.map((c) => c.id) },
        status: { notIn: ['Discontinued', 'Graduated', 'discontinued', 'graduated'] },
      },
      include: {
        program: { include: { department: true } },
        cohort: { include: { regulation: true } },
        section: true,
        examBacklogs: {
          where: { status: { equals: 'Pending', mode: 'insensitive' } },
          include: { subject: { select: { id: true, code: true, name: true } } },
        },
        examMarks: {
          include: { schedule: { include: { subject: { select: { id: true, credits: true } } } } },
        },
      },
      orderBy: [{ rollNumber: 'asc' }],
    });

    const previewStudents = await Promise.all(
      activeStudents.map(async (stu: any) => {
        const att = await getStudentAttendance(this.prisma, tenantId, stu.id, { allowNoActiveYear: true }).catch(() => null);
        const r = att?.rules || rules; // the student's regulation rule (MP1)
        const overallPct = att ? Number(att.overall.percentage || 0) : 100;
        const subjectsWithClasses = (att?.subjects || []).filter((s) => s.classesHeld > 0);
        const lowestSubjectPct = subjectsWithClasses.length > 0
          ? Math.min(...subjectsWithClasses.map((s) => Number(s.percentage || 0)))
          : overallPct;
        const effectivePct = r.attendanceBasis === 'OVERALL' ? overallPct : lowestSubjectPct;
        const hasAttendanceData = att ? att.overall.classesHeld > 0 : false;

        const condonedSubjects = (att?.subjects || [])
          .filter((s) => s.condoned)
          .map((s) => ({ subjectId: s.subjectId, subjectCode: s.subjectCode, subjectName: s.subjectName }));

        const shortSubjects = (att?.subjects || [])
          .filter((s) => s.classesHeld > 0 && s.percentage < r.attendanceThresholdPct && !s.condoned)
          .map((s) => ({
            subjectId: s.subjectId,
            subjectCode: s.subjectCode,
            subjectName: s.subjectName,
            percentage: s.percentage,
          }));

        const pendingBacklogs = (stu.examBacklogs || []).map((b: any) => ({
          id: b.id,
          subjectId: b.subjectId,
          subjectCode: b.subject?.code || 'SUB',
          subjectName: b.subject?.name || '',
        }));

        const attendanceOk = !hasAttendanceData || (
          r.attendanceBasis === 'OVERALL'
            ? (!att!.overall.shortage || att!.overall.condoned || overallPct >= r.attendanceThresholdPct)
            : shortSubjects.length === 0
        );

        const reg: any = stu.cohort?.regulation || null;
        const maxBacklogs = reg?.maxBacklogsToPromote != null ? Number(reg.maxBacklogsToPromote) : null;
        const yearEndCreditPct = reg?.yearEndCreditRulePct != null ? Number(reg.yearEndCreditRulePct) : null;
        const exceedsBacklogs = maxBacklogs !== null && pendingBacklogs.length > maxBacklogs;
        let failsCreditRule = false;
        if (yearEndCreditPct !== null && currentSemester % 2 === 0 && (stu.examMarks || []).length > 0) {
          const bySubject = new Map<string, any>();
          for (const m of stu.examMarks || []) {
            const subKey = m.schedule?.subjectId || m.schedule?.subject?.id || m.id;
            const existing = bySubject.get(subKey);
            const isPass = m.isPassed || String(m.status || '').toUpperCase() === 'PASS';
            if (!existing) {
              bySubject.set(subKey, m);
            } else {
              const existingPass = existing.isPassed || String(existing.status || '').toUpperCase() === 'PASS';
              if (isPass && !existingPass) {
                bySubject.set(subKey, m);
              } else if (isPass === existingPass) {
                const mTime = new Date(m.updatedAt || m.createdAt || 0).getTime();
                const eTime = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
                if (mTime >= eTime) bySubject.set(subKey, m);
              }
            }
          }
          const dedupedMarks = Array.from(bySubject.values());
          const totalSubCredits = dedupedMarks.reduce((s: number, m: any) => s + Number(m.schedule?.subject?.credits || 0), 0);
          const passedCredits = dedupedMarks
            .filter((m: any) => m.isPassed || String(m.status || '').toUpperCase() === 'PASS')
            .reduce((s: number, m: any) => s + Number(m.schedule?.subject?.credits || 0), 0);
          if (totalSubCredits > 0 && (passedCredits / totalSubCredits) * 100 < yearEndCreditPct) {
            failsCreditRule = true;
          }
        }

        let suggestion: 'Promote' | 'Promote with backlogs' | 'Condonation needed' | 'Detain' | 'Held back (Detained)';
        let defaultTicked: boolean;
        const isAlreadyDetained = String(stu.status || '').toLowerCase() === 'detained';
        if (isAlreadyDetained) {
          suggestion = 'Held back (Detained)';
          defaultTicked = false;
        } else if (!attendanceOk) {
          if (effectivePct >= r.condonationMinPct) {
            suggestion = 'Condonation needed';
            defaultTicked = false;
          } else {
            suggestion = 'Detain';
            defaultTicked = false;
          }
        } else if (exceedsBacklogs || failsCreditRule) {
          suggestion = 'Detain';
          defaultTicked = false;
        } else {
          suggestion = pendingBacklogs.length > 0 ? 'Promote with backlogs' : 'Promote';
          defaultTicked = true;
        }

        return {
          id: stu.id,
          rollNumber: stu.rollNumber,
          name: `${stu.firstName} ${stu.lastName || ''}`.trim(),
          status: stu.status || 'Active',
          isDetained: isAlreadyDetained,
          departmentId: stu.program?.departmentId || null,
          departmentName: stu.program?.department?.name || stu.program?.name || 'General',
          programId: stu.programId,
          programCode: stu.program?.code || '',
          cohortId: stu.cohortId,
          cohortName: stu.cohort?.name || '',
          sectionId: stu.sectionId,
          sectionName: stu.section?.name || 'Unassigned',
          currentSemester: stu.currentSemester || currentSemester,
          overallAttendancePct: overallPct,
          lowestSubjectPct,
          effectiveAttendancePct: effectivePct,
          hasAttendanceData,
          condonedSubjects,
          shortSubjects,
          pendingBacklogs,
          suggestion,
          defaultTicked,
        };
      }),
    );

    const hasAnyAttendance = previewStudents.some((s: any) => s.hasAttendanceData);
    const hasAnyExamMarks = activeStudents.some((s: any) =>
      (s.examMarks || []).some((m: any) => Number(m.schedule?.exam?.semester ?? currentSemester) === currentSemester),
    );
    const semesterEmptyWarning =
      !isFinalSemester && previewStudents.length > 0 && !hasAnyAttendance && !hasAnyExamMarks
        ? `Semester ${currentSemester} has no attendance sessions, exams, or results recorded yet.`
        : null;

    return {
      rules,
      batches: batchItems,
      students: previewStudents,
      mixedSemesters,
      currentSemester,
      targetSemester,
      isFinalSemester,
      missingFeePrograms,
      semesterEmptyWarning,
    };
  }

  async bulkPromote(tenantId: string, dto: any, user?: any) {
    const cohortIds: string[] = Array.isArray(dto?.cohortIds) ? dto.cohortIds.filter(Boolean) : [];
    const promotedStudentIds: string[] = Array.isArray(dto?.promotedStudentIds)
      ? dto.promotedStudentIds.filter(Boolean)
      : (Array.isArray(dto?.studentIds) ? dto.studentIds.filter(Boolean) : []);
    const detainedStudents: Array<{ studentId: string; reason?: string }> = Array.isArray(dto?.detainedStudents)
      ? dto.detainedStudents.filter((d: any) => d?.studentId)
      : [];
    const condonations: Array<{ studentId: string; subjectIds?: string[]; reason?: string; pctAtApproval?: number }> = Array.isArray(dto?.condonations)
      ? dto.condonations.filter((c: any) => c?.studentId)
      : [];
    const isGraduation = Boolean(dto?.isGraduation);
    const targetSemester = dto?.targetSemester ? parseInt(String(dto.targetSemester), 10) : null;

    if (cohortIds.length === 0 && promotedStudentIds.length === 0 && detainedStudents.length === 0) {
      throw new BadRequestException('No cohorts or students specified for promotion.');
    }

    if (!isGraduation && !dto?.confirmEmptySemester && promotedStudentIds.length > 0 && cohortIds.length > 0) {
      const targetCohorts = await this.prisma.cohort.findMany({
        where: { tenantId, id: { in: cohortIds } },
        select: { semesterName: true },
      });
      const currentSem = this.parseSemesterNum(targetCohorts[0]?.semesterName);
      const [sessCount, markCount] = await Promise.all([
        this.prisma.classSession.count({
          where: { tenantId, section: { cohortId: { in: cohortIds } }, subject: { semester: currentSem } },
        }),
        this.prisma.examMark.count({
          where: { tenantId, studentId: { in: promotedStudentIds }, schedule: { exam: { semester: currentSem } } },
        }),
      ]);
      if (sessCount === 0 && markCount === 0) {
        throw new BadRequestException(
          `Cannot promote batch: Semester ${currentSem} has no attendance sessions, exams, or results recorded yet.`,
        );
      }
    }

    const activeYear = await getActiveAcademicYear(this.prisma, tenantId, true);
    const academicYearName = activeYear?.name || `${new Date().getUTCFullYear()}-${new Date().getUTCFullYear() + 1}`;
    const approverUserId = user?.id || user?.sub || '00000000-0000-0000-0000-000000000000';
    const actorName = user?.name || user?.email || 'Campus Admin';

    const txResult = await this.prisma.$transaction(async (tx) => {
      let updatedCohorts = 0;
      let currentSemForCondonation = 1;

      // Capture pre-promotion semester per student before any updates (Item B)
      const allAffectedIds = Array.from(new Set([...promotedStudentIds, ...detainedStudents.map((d) => d.studentId)]));
      const preStudents = allAffectedIds.length > 0
        ? await tx.studentProfile.findMany({
            where: { tenantId, id: { in: allAffectedIds } },
            select: { id: true, cohortId: true, currentSemester: true },
          })
        : [];
      const preSemByStu = new Map(preStudents.map((s) => [s.id, s.currentSemester || 1]));

      if (cohortIds.length > 0) {
        const cohorts = await tx.cohort.findMany({
          where: { tenantId, id: { in: cohortIds } },
          include: { program: true },
        });

        // Item E: refuse graduated/completed batches
        for (const c of cohorts) {
          if (String(c.status || '').toLowerCase() === 'completed' || String(c.semesterName || '').toLowerCase() === 'graduated') {
            throw new BadRequestException(`Batch "${c.name}" has already graduated and cannot be promoted again.`);
          }
        }
        // Item F: refuse mixed semesters across chosen batches
        const semSet = new Set(cohorts.map((c) => this.parseSemesterNum(c.semesterName)));
        if (semSet.size > 1) {
          throw new BadRequestException('Selected batches are on different semesters — promote them separately.');
        }
        // Item F: verify all active students in chosen batches are accounted for, and no foreign studentIds
        const cohortSet = new Set(cohorts.map((c) => c.id));
        for (const ps of preStudents) {
          if (!ps.cohortId || !cohortSet.has(ps.cohortId)) {
            throw new BadRequestException('One or more student IDs do not belong to the selected batches.');
          }
        }
        const activeInCohorts = await tx.studentProfile.findMany({
          where: {
            tenantId,
            cohortId: { in: cohorts.map((c) => c.id) },
            status: { notIn: ['Detained', 'Discontinued', 'Graduated', 'detained', 'discontinued', 'graduated'] },
          },
          select: { id: true },
        });
        const accountedSet = new Set(allAffectedIds);
        const unaccounted = activeInCohorts.filter((s) => !accountedSet.has(s.id));
        if (unaccounted.length > 0) {
          throw new BadRequestException(`${unaccounted.length} active student(s) in the selected batch(es) are neither promoted nor detained.`);
        }

        for (const c of cohorts) {
          const currSem = this.parseSemesterNum(c.semesterName);
          currentSemForCondonation = currSem;
          const isAnnual = String(c.program?.termType || '').toUpperCase() === 'ANNUAL';
          const maxSems = Number((c.program as any)?.totalSemesters || ((c.program?.durationYears || 4) * (isAnnual ? 1 : 2))) || 8;
          // MY1: the batch's current timetable becomes history (kept, viewable) when it moves on.
          await tx.timetableSlot.updateMany({
            where: { tenantId, archivedAt: null, OR: [{ cohortId: c.id }, { section: { cohortId: c.id } }] },
            data: { archivedAt: new Date() },
          });
          if (isGraduation) {
            await tx.cohort.update({
              where: { id: c.id },
              data: { semesterName: 'Graduated', status: 'Completed' },
            });
          } else {
            if (!targetSemester || targetSemester <= currSem) {
              throw new BadRequestException(
                `Batch "${c.name}" is already on ${c.semesterName || `Semester ${currSem}`} (cannot promote to Semester ${targetSemester}).`,
              );
            }
            if (targetSemester > maxSems) {
              throw new BadRequestException(
                `Target Semester ${targetSemester} exceeds "${c.name}" maximum length (${maxSems}). Use "Mark as Graduated" instead.`,
              );
            }
            const termLabel = isAnnual ? `Year ${targetSemester}` : `Semester ${targetSemester}`;
            await tx.cohort.update({
              where: { id: c.id },
              data: { semesterName: termLabel },
            });
          }
          updatedCohorts++;
        }
      }

      let promotedCount = 0;
      let withBacklogsCount = 0;
      if (promotedStudentIds.length > 0) {
        const stuUpdate: any = isGraduation
          ? { status: 'Graduated' }
          : {
              ...(targetSemester ? { currentSemester: targetSemester } : {}),
              ...(dto?.targetCohortId ? { cohortId: dto.targetCohortId } : {}),
            };
        const res = await tx.studentProfile.updateMany({
          where: { tenantId, id: { in: promotedStudentIds } },
          data: stuUpdate,
        });
        promotedCount = res.count;

        const promotedRows = await tx.studentProfile.findMany({
          where: { tenantId, id: { in: promotedStudentIds } },
          include: {
            cohort: { include: { regulation: true } },
            examBacklogs: { where: { status: { equals: 'Pending', mode: 'insensitive' } }, select: { id: true } },
          },
        });
        withBacklogsCount = promotedRows.filter((s: any) => s.examBacklogs?.length > 0).length;
        const condonedSet = new Set(condonations.map((c) => c.studentId));
        const condReasonMap = new Map(condonations.map((c) => [c.studentId, c.reason || '']));
        await (tx as any).studentSemesterHistory.createMany({
          data: promotedRows.map((s: any) => ({
            tenantId,
            studentId: s.id,
            cohortId: s.cohortId,
            cohortName: s.cohort?.name || null,
            semester: preSemByStu.get(s.id) || currentSemForCondonation,
            academicYear: academicYearName,
            regulationId: s.cohort?.regulationId || null,
            regulationCode: s.cohort?.regulation?.code || null,
            result: isGraduation
              ? 'Graduated'
              : condonedSet.has(s.id)
              ? 'Condoned'
              : s.examBacklogs?.length > 0
              ? 'Promoted with backlogs'
              : 'Promoted',
            reason: condReasonMap.get(s.id) || null,
            doneBy: actorName,
          })),
        });

        let skippedAlumniStudentIds: string[] = [];
        if (isGraduation && promotedRows.length > 0) {
          const ayParts = String(academicYearName || '').split('-');
          const parsedYear = parseInt(ayParts[ayParts.length - 1], 10);
          const passingYear = Number.isFinite(parsedYear) && parsedYear >= 2000
            ? parsedYear
            : new Date().getFullYear();

          const alumniData: any[] = [];
          for (const s of promotedRows as any[]) {
            const resolvedProgramId = s.programId ?? s.cohort?.programId ?? null;
            if (!resolvedProgramId) {
              skippedAlumniStudentIds.push(s.id);
              continue;
            }
            alumniData.push({
              tenantId,
              studentId: s.id,
              passingYear,
              programId: resolvedProgramId,
              status: 'UNKNOWN',
            });
          }

          if (alumniData.length > 0) {
            await (tx as any).alumniProfile.createMany({
              data: alumniData,
              skipDuplicates: true,
            });
          }
        }
      }

      let detainedCount = 0;
      if (detainedStudents.length > 0) {
        const detainedIds = detainedStudents.map((d) => d.studentId);
        const res = await tx.studentProfile.updateMany({
          where: { tenantId, id: { in: detainedIds } },
          data: { status: 'Detained' },
        });
        detainedCount = res.count;

        const detStuRows = await tx.studentProfile.findMany({
          where: { tenantId, id: { in: detainedIds } },
          include: { cohort: { include: { regulation: true } } },
        });
        const reasonByStu = new Map(detainedStudents.map((d) => [d.studentId, (d.reason || 'Detained during semester promotion').trim()]));
        await (tx as any).studentSemesterHistory.createMany({
          data: detStuRows.map((s: any) => ({
            tenantId,
            studentId: s.id,
            cohortId: s.cohortId,
            cohortName: s.cohort?.name || null,
            semester: preSemByStu.get(s.id) || currentSemForCondonation,
            academicYear: academicYearName,
            regulationId: s.cohort?.regulationId || null,
            regulationCode: s.cohort?.regulation?.code || null,
            result: 'Detained',
            reason: reasonByStu.get(s.id) || 'Detained',
            doneBy: actorName,
          })),
        });
      }

      let condonedCount = 0;
      for (const cond of condonations) {
        const subjIds = Array.isArray(cond.subjectIds) ? cond.subjectIds.filter(Boolean) : [];
        if (subjIds.length === 0) continue;
        // Item B: attendance module stores semester as plain number string ("1", "3", ...)
        const semStr = String(preSemByStu.get(cond.studentId) || currentSemForCondonation);
        const att = await getStudentAttendance(this.prisma, tenantId, cond.studentId, { allowNoActiveYear: true }).catch(() => null);
        for (const subjectId of subjIds) {
          const subSummary = att?.subjects?.find((s) => s.subjectId === subjectId);
          const realPct = subSummary ? Number(subSummary.percentage) : Number(cond.pctAtApproval ?? 70);
          await tx.attendanceCondonation.upsert({
            where: {
              tenantId_studentId_subjectId_academicYear_semester: {
                tenantId,
                studentId: cond.studentId,
                subjectId,
                academicYear: academicYearName,
                semester: semStr,
              },
            },
            create: {
              tenantId,
              studentId: cond.studentId,
              subjectId,
              academicYear: academicYearName,
              semester: semStr,
              pctAtApproval: realPct,
              reason: (cond.reason || 'Approved during semester promotion').trim(),
              approvedByUserId: approverUserId,
            },
            update: {
              pctAtApproval: realPct,
              reason: (cond.reason || 'Approved during semester promotion').trim(),
              approvedByUserId: approverUserId,
              approvedAt: new Date(),
            },
          });
        }
        condonedCount++;
      }

      return { updatedCohorts, promotedCount, detainedCount, condonedCount, withBacklogsCount };
    }, { timeout: 60000 });

    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Semester Promotion',
      action: 'UPDATE',
      recordId: `promote-${Date.now()}`,
      recordLabel: `Semester Promotion by ${actorName}: ${txResult.promotedCount} promoted (${txResult.withBacklogsCount} with backlogs), ${txResult.condonedCount} condoned, ${txResult.detainedCount} detained -> ${isGraduation ? 'Graduated' : `Sem ${targetSemester}`}`,
      newValue: JSON.stringify(txResult),
    });

    return {
      ...txResult,
      targetSemester: isGraduation ? null : targetSemester,
      isGraduation,
      targetCohortId: dto?.targetCohortId,
    };
  }

  async getReadmitPreview(tenantId: string, studentId: string, targetCohortId?: string) {
    const student: any = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: {
        program: { include: { department: true } },
        cohort: { include: { regulation: true, academicYear: true } },
        examMarks: { include: { schedule: { include: { subject: true } } } },
      },
    });
    if (!student) throw new NotFoundException('Student not found.');

    const currentSem = student.currentSemester || 1;
    const allowSameBatch = false;

    const allCohorts = await this.prisma.cohort.findMany({
      where: {
        tenantId,
        ...(!allowSameBatch && student.cohortId ? { id: { not: student.cohortId } } : {}),
        ...(student.programId ? { programId: student.programId } : {}),
      },
      include: {
        program: true,
        regulation: true,
        academicYear: true,
        sections: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const eligibleBatches = allCohorts.filter((c: any) => {
      if (String(c.status || '').toLowerCase() === 'completed') return false;
      const sem = this.parseSemesterNum(c.semesterName);
      return sem === currentSem;
    });

    const chosenCohort = targetCohortId
      ? eligibleBatches.find((b: any) => b.id === targetCohortId) || eligibleBatches[0] || null
      : eligibleBatches[0] || null;

    let regulationDiff: { exemptedSubjects: any[]; newSubjects: any[]; targetRegulationCode: string | null } = {
      exemptedSubjects: [],
      newSubjects: [],
      targetRegulationCode: chosenCohort?.regulation?.code || null,
    };

    if (chosenCohort?.regulationId && chosenCohort?.programId) {
      const targetSubjects = await this.prisma.subject.findMany({
        where: {
          tenantId,
          programId: chosenCohort.programId,
          regulationId: chosenCohort.regulationId,
          semester: currentSem,
        },
        orderBy: { code: 'asc' },
      });
      const passedCodes = new Set(
        (student.examMarks || [])
          .filter((m: any) => m.isPassed || String(m.status || '').toUpperCase() === 'PASS')
          .map((m: any) => String(m.schedule?.subject?.code || '').toUpperCase()),
      );
      for (const sub of targetSubjects) {
        if (passedCodes.has(String(sub.code || '').toUpperCase())) {
          regulationDiff.exemptedSubjects.push({ id: sub.id, code: sub.code, name: sub.name, credits: sub.credits });
        } else {
          regulationDiff.newSubjects.push({ id: sub.id, code: sub.code, name: sub.name, credits: sub.credits });
        }
      }
    }

    return {
      student: {
        id: student.id,
        rollNumber: student.rollNumber,
        name: `${student.firstName} ${student.lastName || ''}`.trim(),
        status: student.status,
        currentSemester: currentSem,
        currentCohortName: student.cohort?.name || null,
        currentRegulationCode: student.cohort?.regulation?.code || null,
      },
      eligibleBatches,
      selectedBatchId: chosenCohort?.id || null,
      regulationDiff,
    };
  }

  async readmitStudent(tenantId: string, studentId: string, dto: any, user?: any) {
    const student: any = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: {
        cohort: { include: { regulation: true } },
        examMarks: { include: { schedule: { include: { subject: true } } } },
      },
    });
    if (!student) throw new NotFoundException('Student not found.');
    if (String(student.status || '').toLowerCase() !== 'detained') {
      throw new BadRequestException('Only detained students can be re-admitted.');
    }
    if (!dto?.targetCohortId) {
      throw new BadRequestException('Target batch is required.');
    }

    const targetCohort = await this.prisma.cohort.findFirst({
      where: { id: dto.targetCohortId, tenantId },
      include: { regulation: true, academicYear: true, sections: true },
    });
    if (!targetCohort) throw new BadRequestException('Selected batch not found.');

    if (targetCohort.id === student.cohortId) {
      throw new BadRequestException('This regulation requires detained students to re-join a junior batch.');
    }
    if (student.programId && targetCohort.programId !== student.programId) {
      throw new BadRequestException('Target batch must belong to the same degree program.');
    }

    const targetSem = this.parseSemesterNum(targetCohort.semesterName);
    const stuSem = student.currentSemester || 1;
    if (targetSem !== stuSem) {
      throw new BadRequestException(`Target batch "${targetCohort.name}" is in Semester ${targetSem}, but student is in Semester ${stuSem}.`);
    }

    // Compute and save exempted subject IDs (already passed in target regulation)
    let exemptedSubjectIds: string[] = [];
    if (targetCohort.regulationId && targetCohort.programId) {
      const targetSubjects = await this.prisma.subject.findMany({
        where: { tenantId, programId: targetCohort.programId, regulationId: targetCohort.regulationId, semester: targetSem },
      });
      const passedCodes = new Set(
        (student.examMarks || [])
          .filter((m: any) => m.isPassed || String(m.status || '').toUpperCase() === 'PASS')
          .map((m: any) => String(m.schedule?.subject?.code || '').toUpperCase()),
      );
      exemptedSubjectIds = targetSubjects
        .filter((s) => passedCodes.has(String(s.code || '').toUpperCase()))
        .map((s) => s.id);
    }
    const activeYear = await getActiveAcademicYear(this.prisma, tenantId, true);
    const ayName = targetCohort.academicYear?.name || activeYear?.name || `${new Date().getUTCFullYear()}-${new Date().getUTCFullYear() + 1}`;
    const actorName = user?.name || user?.email || 'Campus Admin';
    const feeAmt = dto?.rejoiningFee ? Number(dto.rejoiningFee) : 0;
    const sectionId = dto?.sectionId || targetCohort.sections?.[0]?.id || null;

    const updated = await this.prisma.$transaction(async (tx) => {
      const stu = await tx.studentProfile.update({
        where: { id: student.id },
        data: {
          status: 'Active',
          cohortId: targetCohort.id,
          programId: targetCohort.programId,
          sectionId,
          currentSemester: targetSem,
        },
        include: { cohort: true, section: true, program: true },
      });

      if (Number.isFinite(feeAmt) && feeAmt > 0) {
        const invNum = await generateTenantInvoiceNumber(tx, tenantId);
        await tx.studentInvoice.create({
          data: {
            tenantId,
            studentId: student.id,
            invoiceNumber: invNum,
            title: `Re-admission / Re-joining Fee (${targetCohort.name})`,
            academicYear: ayName,
            semester: String(targetSem),
            totalAmount: feeAmt,
            paidAmount: 0,
            balanceAmount: feeAmt,
            dueDate: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000),
            status: 'PENDING',
          },
        });
      }

      if (exemptedSubjectIds.length > 0) {
        const exKey = `student_exemptions_${tenantId}_${student.id}`;
        await tx.platformSetting.upsert({
          where: { key: exKey },
          create: { key: exKey, value: exemptedSubjectIds },
          update: { value: exemptedSubjectIds },
        });
      }

      await (tx as any).studentSemesterHistory.create({
        data: {
          tenantId,
          studentId: student.id,
          cohortId: targetCohort.id,
          cohortName: targetCohort.name,
          semester: targetSem,
          academicYear: ayName,
          regulationId: targetCohort.regulationId || null,
          regulationCode: targetCohort.regulation?.code || null,
          result: 'Re-joined',
          reason: (dto?.reason || `Re-admitted to ${targetCohort.name}`).trim(),
          doneBy: actorName,
        },
      });

      return stu;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Re-admission',
      action: 'UPDATE',
      recordId: student.id,
      recordLabel: `Re-admitted ${student.rollNumber} into ${targetCohort.name} (Sem ${targetSem})${feeAmt > 0 ? ` · Fee ₹${feeAmt}` : ''}`,
    });

    return updated;
  }

  // --- PHASE 13: STUDENT SELF-SERVICE PORTAL & DIGITAL ID ---

  async findStudentOrNull(tenantId: string, studentId?: string) {
    const include = {
      user: true,
      program: true,
      cohort: { include: { academicYear: true } },
      section: true,
    };
    if (studentId) {
      return this.prisma.studentProfile.findFirst({
        where: { id: studentId, tenantId },
        include,
      });
    }
    return this.prisma.studentProfile.findFirst({
      where: { tenantId },
      include,
      orderBy: { rollNumber: 'asc' },
    });
  }

  async getCertificateRequests(
    tenantId: string,
    studentId?: string,
    query?: { programId?: string; cohortId?: string; sectionId?: string; status?: string; search?: string; page?: string; pageSize?: string; sort?: string; withCounts?: string },
  ) {
    const where: any = { tenantId };
    if (studentId) {
      where.studentId = studentId;
    } else {
      const studentWhere: any = {};
      if (query?.sectionId) studentWhere.sectionId = query.sectionId;
      if (query?.cohortId) studentWhere.cohortId = query.cohortId;
      if (query?.programId) studentWhere.programId = query.programId;
      if (Object.keys(studentWhere).length > 0) {
        where.student = studentWhere;
      }
      if (query?.status && query.status !== 'All' && query.status !== 'ALL') {
        where.status = query.status;
      }
      if (query?.search) {
        const s = String(query.search).trim();
        where.OR = [
          { certificateType: { contains: s, mode: 'insensitive' } },
          { certificateNumber: { contains: s, mode: 'insensitive' } },
          { student: { firstName: { contains: s, mode: 'insensitive' } } },
          { student: { lastName: { contains: s, mode: 'insensitive' } } },
          { student: { rollNumber: { contains: s, mode: 'insensitive' } } },
        ];
      }
    }

    const include = {
      student: {
        select: {
          id: true,
          rollNumber: true,
          firstName: true,
          lastName: true,
          email: true,
          programId: true,
          cohortId: true,
          sectionId: true,
          program: { select: { id: true, name: true, code: true } },
          cohort: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } },
        },
      },
      file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
    };

    if (!isPagedRequest(query)) {
      const rows = await this.prisma.studentCertificateRequest.findMany({
        where,
        include,
        orderBy: studentId ? { createdAt: 'desc' } : { createdAt: 'asc' },
      });

      if (studentId) return rows;
      return rows.sort((a, b) => {
        const aPend = a.status === 'Pending' ? 0 : 1;
        const bPend = b.status === 'Pending' ? 0 : 1;
        if (aPend !== bPend) return aPend - bPend;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query || {},
      ['createdAt', 'status', 'certificateType'],
      'createdAt:desc',
    );
    const [items, total] = await Promise.all([
      this.prisma.studentCertificateRequest.findMany({ where, include, orderBy, skip, take }),
      this.prisma.studentCertificateRequest.count({ where }),
    ]);

    let counts: Record<string, number> | undefined;
    if (String(query?.withCounts) === 'true' || String(query?.withCounts) === '1') {
      const baseWhere: any = { ...where };
      delete baseWhere.status;
      const grouped = await this.prisma.studentCertificateRequest.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      });
      counts = { all: 0, Pending: 0, Approved: 0, Rejected: 0 };
      for (const g of grouped) {
        counts.all += g._count._all;
        counts[g.status] = (counts[g.status] || 0) + g._count._all;
      }
    }

    return pagedResult(items, total, page, pageSize, { counts });
  }

  async exportCertificateRequests(tenantId: string, query: any, res: any) {
    const where: any = { tenantId };
    const studentWhere: any = {};
    if (query?.sectionId) studentWhere.sectionId = query.sectionId;
    if (query?.cohortId) studentWhere.cohortId = query.cohortId;
    if (query?.programId) studentWhere.programId = query.programId;
    if (Object.keys(studentWhere).length > 0) where.student = studentWhere;
    if (query?.status && query.status !== 'All' && query.status !== 'ALL') where.status = query.status;
    if (query?.search) {
      const s = String(query.search).trim();
      where.OR = [
        { certificateType: { contains: s, mode: 'insensitive' } },
        { certificateNumber: { contains: s, mode: 'insensitive' } },
        { student: { firstName: { contains: s, mode: 'insensitive' } } },
        { student: { lastName: { contains: s, mode: 'insensitive' } } },
        { student: { rollNumber: { contains: s, mode: 'insensitive' } } },
      ];
    }

    const rows = await this.prisma.studentCertificateRequest.findMany({
      where,
      include: {
        student: { select: { rollNumber: true, firstName: true, lastName: true, program: { select: { name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_ROW_CAP + 1,
    });

    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'certificate-requests',
      sheetName: 'Certificate Requests',
      columns: [
        { header: 'Certificate No', value: (c: any) => c.certificateNumber || 'PENDING' },
        { header: 'Type', value: (c: any) => c.certificateType || '' },
        { header: 'Roll Number', value: (c: any) => c.student?.rollNumber || '' },
        { header: 'Student Name', value: (c: any) => `${c.student?.firstName || ''} ${c.student?.lastName || ''}`.trim() },
        { header: 'Program', value: (c: any) => c.student?.program?.name || '' },
        { header: 'Status', value: (c: any) => c.status || 'Pending' },
        { header: 'Requested On', value: (c: any) => formatDateDDMMYYYY(c.createdAt) },
      ],
      rows,
    });
  }

  async createCertificateRequest(tenantId: string, dto: any) {
    const student = await this.findStudentOrNull(tenantId, dto.studentId);
    if (!student) {
      throw new NotFoundException('Student profile not found within your institution.');
    }

    const certificateType = String(dto.certificateType || dto.certificate_type || '').trim();
    if (!certificateType) {
      throw new BadRequestException('Certificate type is required.');
    }

    const existingOpen = await this.prisma.studentCertificateRequest.findFirst({
      where: {
        tenantId,
        studentId: student.id,
        certificateType,
        status: 'Pending',
      },
      select: { id: true },
    });
    if (existingOpen) {
      throw new BadRequestException(`You already have a Pending request for ${certificateType}.`);
    }

    const created = await this.prisma.studentCertificateRequest.create({
      data: {
        tenantId,
        studentId: student.id,
        certificateType,
        reason: String(dto.reason || 'Official institutional verification').trim(),
        paymentStatus: dto.paymentStatus || dto.payment_status || 'Free',
        status: 'Pending',
        downloadUrl: null,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Certificate Requests',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Certificate Request: ${created.certificateType} (${student.rollNumber})`,
    });
    return created;
  }

  async cancelCertificateRequest(tenantId: string, studentId: string, id: string) {
    const res = await this.prisma.studentCertificateRequest.updateMany({
      where: { id, tenantId, studentId, status: 'Pending' },
      data: { status: 'Cancelled' },
    });
    if (res.count === 0) {
      const existing = await this.prisma.studentCertificateRequest.findFirst({
        where: { id, tenantId, studentId },
        select: { id: true, status: true },
      });
      if (!existing) throw new NotFoundException('Certificate request not found.');
      throw new BadRequestException(`Cannot cancel a request that is already ${existing.status}.`);
    }
    return this.prisma.studentCertificateRequest.findFirst({ where: { id, tenantId } });
  }

  async decideCertificateRequest(
    tenantId: string,
    user: any,
    id: string,
    dto: { decision: string; rejectReason?: string; fileId?: string },
  ) {
    const decision = String(dto?.decision || '').trim();
    if (decision !== 'Approved' && decision !== 'Rejected') {
      throw new BadRequestException('Decision must be Approved or Rejected.');
    }
    const rejectReason = String(dto?.rejectReason || '').trim();
    if (decision === 'Rejected' && !rejectReason) {
      throw new BadRequestException('Rejection reason is required.');
    }

    const req = await this.prisma.studentCertificateRequest.findFirst({
      where: { id, tenantId },
      include: {
        student: {
          select: {
            id: true,
            userId: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            program: { select: { name: true } },
            cohort: { select: { name: true } },
            section: { select: { name: true } },
          },
        },
        tenant: { select: { name: true } },
      },
    });
    if (!req) {
      throw new NotFoundException('Certificate request not found.');
    }
    if (req.status !== 'Pending') {
      throw new BadRequestException(`This certificate request is already ${req.status}.`);
    }

    const userId = user?.id || user?.userId || user?.sub;
    const staff = userId
      ? await this.prisma.staffProfile.findFirst({
          where: { tenantId, userId },
          select: { id: true, firstName: true, lastName: true },
        })
      : null;
    const staffName = staff
      ? `${staff.firstName} ${staff.lastName || ''}`.trim()
      : user?.name || user?.email || 'Registrar';

    let certNumber: string | null = null;
    let savedFileId: string | null = null;

    if (decision === 'Approved') {
      const seqRows = await this.prisma.$queryRaw<Array<{ seq: bigint }>>`
        SELECT nextval('certificate_number_seq')::bigint AS seq
      `;
      const rawSeq = seqRows?.[0]?.seq;
      if (!rawSeq) {
        throw new InternalServerErrorException('Failed to generate certificate number from sequence.');
      }
      const seqVal = Number(rawSeq);
      const year = new Date().getUTCFullYear();
      certNumber = `CERT-${year}-${String(seqVal).padStart(6, '0')}`;

      if (dto?.fileId) {
        const uploadedFile = await this.prisma.storedFile.findFirst({
          where: { id: dto.fileId, tenantId },
          select: { id: true },
        });
        if (!uploadedFile) {
          throw new BadRequestException('Uploaded certificate file not found in this institution.');
        }
        savedFileId = uploadedFile.id;
      } else {
        if (!this.filesService) {
          throw new BadRequestException('File storage service is unavailable.');
        }

        const studentName = `${req.student.firstName} ${req.student.lastName || ''}`.trim();
        const pdfBuf = generateCertificatePdfBuffer({
          institutionName: req.tenant?.name || 'University Campus',
          certificateNumber: certNumber,
          certificateType: req.certificateType,
          studentName,
          rollNumber: req.student.rollNumber,
          programName: req.student.program?.name || 'Academic Program',
          batchName: req.student.cohort?.name || null,
          sectionName: req.student.section?.name || null,
          purpose: req.reason,
          issuedDate: new Date().toISOString().slice(0, 10),
          issuedByName: staffName,
        });

        const savedFile = await this.filesService.saveGeneratedPdf(
          tenantId,
          userId,
          `${certNumber}.pdf`,
          pdfBuf,
          'certificate',
        );
        savedFileId = savedFile.id;
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.studentCertificateRequest.updateMany({
        where: { id, tenantId, status: 'Pending' },
        data: {
          status: decision,
          certificateNumber: certNumber,
          fileId: savedFileId,
          downloadUrl: savedFileId ? `/files/${savedFileId}` : null,
          issuedByStaffId: staff?.id || null,
          issuedAt: new Date(),
          rejectReason: decision === 'Rejected' ? rejectReason : null,
        },
      });
      if (claim.count !== 1) {
        throw new BadRequestException('This certificate request has already been decided or cancelled.');
      }

      if (req.student.userId) {
        await tx.notification.create({
          data: {
            tenantId,
            userId: req.student.userId,
            title:
              decision === 'Approved'
                ? `Certificate Issued (${certNumber})`
                : 'Certificate Request Rejected',
            message:
              decision === 'Approved'
                ? `Your ${req.certificateType} (${certNumber}) has been issued and is ready for download.`
                : `Your ${req.certificateType} request was rejected: ${rejectReason}`,
            type: 'certificate',
          },
        });
      }

      return tx.studentCertificateRequest.findFirst({
        where: { id, tenantId },
        include: {
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
          file: { select: { id: true, originalName: true } },
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Administration',
      subModule: 'Certificates',
      action: decision === 'Approved' ? 'APPROVE' : 'REJECT',
      recordId: id,
      recordLabel: `${req.certificateType} for ${req.student.rollNumber}: ${decision}${certNumber ? ` (${certNumber})` : ''}`,
      oldValue: 'Pending',
      newValue: decision,
      performedBy: staffName,
    });

    return updated;
  }

  async getComplaints(tenantId: string, studentId?: string) {
    const rows = await this.prisma.studentComplaint.findMany({
      where: {
        tenantId,
        ...(studentId ? { studentId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
    const studentIds = Array.from(new Set(rows.map((r) => r.studentId).filter(Boolean) as string[]));
    const students = studentIds.length
      ? await this.prisma.studentProfile.findMany({
          where: { tenantId, id: { in: studentIds } },
          select: { id: true, firstName: true, lastName: true, rollNumber: true, email: true },
        })
      : [];
    const stuMap = new Map(students.map((s) => [s.id, s]));
    return rows.map((r) => ({
      ...r,
      student: r.studentId ? stuMap.get(r.studentId) || null : null,
    }));
  }

  async createComplaint(tenantId: string, dto: any) {
    const student = await this.findStudentOrNull(tenantId, dto.studentId);
    if (!student) {
      throw new NotFoundException('Student profile not found within your institution.');
    }

    if (!dto.subject || !dto.description) {
      throw new BadRequestException('Subject and Description are required.');
    }

    const created = await this.prisma.studentComplaint.create({
      data: {
        tenantId,
        studentId: student.id,
        category: dto.category || 'Academic',
        subject: dto.subject,
        description: dto.description,
        priority: ['Low', 'Normal', 'Medium', 'High', 'Urgent', 'Emergency'].includes(String(dto.priority)) ? String(dto.priority) : 'Normal',
        status: 'Open',
        resolutionRemarks: null,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Complaints',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Complaint (${created.category}): ${created.subject} by ${student.rollNumber}`,
    });
    return created;
  }

  async updateComplaint(tenantId: string, id: string, dto: any) {
    const complaint = await this.prisma.studentComplaint.findFirst({ where: { id, tenantId } });
    if (!complaint) throw new NotFoundException('Complaint not found.');
    let remarks = dto.resolutionRemarks !== undefined ? String(dto.resolutionRemarks || '').trim() : undefined;
    if (dto.attachmentFileId) {
      const file = await this.prisma.storedFile.findFirst({
        where: { id: dto.attachmentFileId, tenantId },
        select: { id: true, originalName: true },
      });
      if (file) {
        const tag = `[Attachment: ${file.originalName} | file:${file.id}]`;
        remarks = remarks ? `${remarks}\n${tag}` : tag;
      }
    }
    const updated = await this.prisma.studentComplaint.update({
      where: { id },
      data: {
        ...(dto.status && { status: dto.status }),
        ...(remarks !== undefined && { resolutionRemarks: remarks }),
        ...(dto.status === 'Resolved' ? { resolvedAt: new Date() } : {}),
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Complaints',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Complaint: ${updated.subject}`,
      before: complaint,
      after: updated,
      fields: ['status', 'resolutionRemarks'],
    });
    return updated;
  }

  /** One-way owner key for anonymous feedback: the student can find their own rows, staff cannot tell who wrote them. */
  private feedbackOwnerHash(tenantId: string, studentId: string) {
    const secret = process.env.JWT_SECRET || 'unilms-feedback';
    return crypto.createHmac('sha256', secret).update(`${tenantId}:${studentId}`).digest('hex');
  }

  async getFeedbacks(tenantId: string, studentId?: string) {
    const rows = await this.prisma.studentFeedback.findMany({
      where: {
        tenantId,
        ...(studentId
          ? { OR: [{ studentId }, { ownerHash: this.feedbackOwnerHash(tenantId, studentId) }] }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(({ ownerHash, ...rest }: any) => rest);
  }

  async createFeedback(tenantId: string, dto: any) {
    const targetStudentId = dto.studentId;
    if (!targetStudentId) {
      throw new BadRequestException('Student ID is required to submit feedback.');
    }
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['subject', dto.subjectId || null, 'Subject']]);

    const isAnon = dto.isAnonymous !== undefined ? Boolean(dto.isAnonymous) : true;
    const created = await this.prisma.studentFeedback.create({
      data: {
        tenantId,
        studentId: isAnon ? null : targetStudentId,
        subjectId: dto.subjectId || null,
        subjectName: dto.subjectName || dto.subject || 'Subject Feedback',
        facultyName: dto.facultyName || dto.faculty || 'Faculty Member',
        rating: parseInt(String(dto.rating || 5), 10),
        comments: dto.comments || '',
        isAnonymous: isAnon,
        ownerHash: this.feedbackOwnerHash(tenantId, targetStudentId),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Feedback',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Feedback submitted: ${created.subjectName} (Rating ${created.rating}/5)`,
    });
    const { ownerHash: _hidden, ...safe } = created as any;
    return safe;
  }

  async getAcademicNotices(tenantId: string) {
    return this.prisma.academicNotice.findMany({
      where: { tenantId },
      orderBy: { publishedAt: 'desc' },
    });
  }

  async createAcademicNotice(tenantId: string, dto: any) {
    const title = String(dto?.title || '').trim();
    if (!title) throw new BadRequestException('Notice title is required.');
    const created = await this.prisma.academicNotice.create({
      data: {
        tenantId,
        title: title.slice(0, 255),
        category: String(dto.category || dto.targetAudience || 'All Students').slice(0, 100),
        tag: dto.tag || 'Official',
        tagColor: dto.tagColor || 'var(--primary)',
        description: String(dto.description ?? dto.content ?? ''),
        ...(dto.publishDate ? { publishedAt: new Date(dto.publishDate) } : {}),
        ...(dto.expiryDate ? { expiryDate: new Date(dto.expiryDate) } : {}),
      } as any,
    });
    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Academic Notices',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Notice: ${created.title} (${created.category})`,
    });
    return created;
  }

  async updateAcademicNotice(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.academicNotice.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Notice not found.');
    const data: any = {};
    if (dto.title !== undefined) {
      const title = String(dto.title || '').trim();
      if (!title) throw new BadRequestException('Notice title is required.');
      data.title = title.slice(0, 255);
    }
    if (dto.description !== undefined || dto.content !== undefined) data.description = String(dto.description ?? dto.content ?? '');
    if (dto.category !== undefined || dto.targetAudience !== undefined) {
      data.category = String(dto.category ?? dto.targetAudience).slice(0, 100);
    }
    if (dto.tag !== undefined) data.tag = String(dto.tag).slice(0, 50);
    if (dto.publishDate !== undefined && dto.publishDate) data.publishedAt = new Date(dto.publishDate);
    if (dto.expiryDate !== undefined) data.expiryDate = dto.expiryDate ? new Date(dto.expiryDate) : null;
    const updated = await this.prisma.academicNotice.update({ where: { id }, data });
    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Academic Notices',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Notice: ${updated.title} (${updated.category})`,
    });
    return updated;
  }

  async deleteAcademicNotice(tenantId: string, id: string) {
    const existing = await this.prisma.academicNotice.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Notice not found.');
    await this.prisma.academicNotice.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Academic Notices',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Notice: ${existing.title} (${existing.category})`,
    });
    return { deleted: true, id };
  }

  async getExamRegistrations(tenantId: string, studentId?: string) {
    return this.prisma.studentExamRegistration.findMany({
      where: {
        tenantId,
        ...(studentId ? { studentId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createExamRegistration(tenantId: string, dto: any) {
    const targetStudentId = dto.studentId;
    if (!targetStudentId) {
      throw new BadRequestException('Student ID is required to register for an exam.');
    }

    const examId = dto.examId || null;
    let exam: any = null;
    if (examId) {
      exam = await this.prisma.exam.findFirst({ where: { id: examId, tenantId } });
      if (!exam) throw new NotFoundException('Selected examination cycle not found.');
    }

    const examName = String(dto.examName || dto.exam_name || exam?.title || 'Semester Examination').trim();
    const existingOpen = await this.prisma.studentExamRegistration.findFirst({
      where: {
        tenantId,
        studentId: targetStudentId,
        ...(examId ? { examId } : { examName }),
        status: { in: ['Pending', 'Approved'] },
      },
      select: { id: true, status: true },
    });
    if (existingOpen) {
      throw new BadRequestException(`You already have a ${existingOpen.status} application for this exam.`);
    }

    const examFee = Number(exam?.examFee || 0);
    const created = await this.prisma.studentExamRegistration.create({
      data: {
        tenantId,
        studentId: targetStudentId,
        examId,
        examName,
        examType: dto.examType || dto.type || exam?.examType || 'Regular Theory & Practical',
        hallTicketNumber: null,
        feeStatus: examFee > 0 ? 'Pending' : 'Free',
        status: 'Pending',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Exam Registration',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Exam Application: ${created.examName} (Pending)`,
    });
    return created;
  }

  async cancelExamRegistration(tenantId: string, studentId: string, id: string) {
    const res = await this.prisma.studentExamRegistration.updateMany({
      where: { id, tenantId, studentId, status: 'Pending' },
      data: { status: 'Cancelled' },
    });
    if (res.count === 0) {
      const existing = await this.prisma.studentExamRegistration.findFirst({
        where: { id, tenantId, studentId },
        select: { id: true, status: true },
      });
      if (!existing) throw new NotFoundException('Exam application not found.');
      throw new BadRequestException(`Cannot cancel an exam application that is already ${existing.status}.`);
    }
    return this.prisma.studentExamRegistration.findFirst({ where: { id, tenantId } });
  }

  async getSelfServiceSummary(tenantId: string, studentId?: string) {
    const student = await this.findStudentOrNull(tenantId, studentId);
    if (!student) {
      return {
        availableServices: 6,
        processedRequests: 0,
        pendingTickets: 0,
        resolvedTickets: 0,
        activeExamsCount: 0,
        studentProfile: null,
      };
    }

    const certRequests = (await this.getCertificateRequests(tenantId, student.id)) as any[];
    const complaints = await this.getComplaints(tenantId, student.id);
    const examRegistrations = await this.getExamRegistrations(tenantId, student.id);

    const processedCerts = certRequests.filter(c => c.status === 'Issued' || c.status === 'Approved').length;
    const pendingTickets = complaints.filter(c => c.status === 'In Progress' || c.status === 'Pending').length;
    const resolvedTickets = complaints.filter(c => c.status === 'Resolved').length;

    const studentName = (student as any).user?.name 
      || `${(student as any).firstName || ''} ${(student as any).lastName || ''}`.trim() 
      || student.rollNumber;

    return {
      availableServices: 6,
      processedRequests: processedCerts,
      pendingTickets,
      resolvedTickets,
      activeExamsCount: examRegistrations.length,
      studentProfile: {
        id: student.id,
        rollNumber: student.rollNumber,
        name: studentName,
        program: student.program ? student.program.name : 'N/A',
        cohort: student.cohort ? student.cohort.name : 'N/A',
        section: student.section ? student.section.name : 'N/A',
        currentSemester: student.currentSemester || 1,
      },
    };
  }

  async getDigitalId(tenantId: string, studentId?: string) {
    const targetStudent = await this.findStudentOrNull(tenantId, studentId);
    if (!targetStudent) {
      throw new NotFoundException('Student profile not found.');
    }

    const studentName = (targetStudent as any).user?.name 
      || `${(targetStudent as any).firstName || ''} ${(targetStudent as any).lastName || ''}`.trim() 
      || targetStudent.rollNumber;

    const activeYearRecord = await getActiveAcademicYear(this.prisma, tenantId, true);
    const cohortYear = (targetStudent as any).cohort?.academicYear;
    const academicYear = cohortYear?.name || activeYearRecord?.name || `${new Date().getFullYear()}-${new Date().getFullYear() + 1}`;
    const durationYears = Number((targetStudent as any).program?.durationYears) || 4;
    const startDate = cohortYear?.startDate
      ? new Date(cohortYear.startDate)
      : ((targetStudent as any).enrollmentDate ? new Date((targetStudent as any).enrollmentDate) : new Date());
    const endDate = new Date(startDate);
    endDate.setFullYear(endDate.getFullYear() + durationYears);

    // F12-20: the hostel room comes from the student's active hostel allocation.
    let hostelRoom = 'Day Scholar';
    try {
      const allocation = await this.prisma.hostelAllocation.findFirst({
        where: { tenantId, studentId: targetStudent.id, status: 'ACTIVE' },
        include: { room: { include: { hostel: { select: { name: true } } } } },
        orderBy: { createdAt: 'desc' },
      });
      if (allocation?.room) {
        const hostelName = (allocation.room as any).hostel?.name;
        hostelRoom = hostelName ? `${hostelName} - Room ${allocation.room.roomNumber}` : `Room ${allocation.room.roomNumber}`;
      }
    } catch {
      // Hostel module not set up for this college: keep Day Scholar.
    }

    return {
      id: targetStudent.id,
      cardId: `ID-${targetStudent.rollNumber}`,
      rollNumber: targetStudent.rollNumber,
      name: studentName,
      email: targetStudent.email || 'Not provided',
      phone: targetStudent.phone || 'N/A',
      bloodGroup: (targetStudent as any).bloodGroup || 'N/A',
      dob: (targetStudent as any).dob || 'N/A',
      academicYear,
      program: targetStudent.program ? targetStudent.program.name : 'Academic Program',
      termType: (targetStudent.program as any)?.termType || 'SEMESTER',
      cohort: targetStudent.cohort ? targetStudent.cohort.name : 'Current Cohort',
      section: targetStudent.section ? targetStudent.section.name : 'Section',
      currentSemester: targetStudent.currentSemester || 1,
      validFrom: startDate.toISOString().slice(0, 10),
      validUntil: endDate.toISOString().slice(0, 10),
      validTo: endDate.toISOString().slice(0, 10),
      libraryMemberId: `LIB-${targetStudent.rollNumber}`,
      busPassId: `PASS-${targetStudent.rollNumber}`,
      hostelRoom,
      barcode: `*UNILMS-STD-${targetStudent.rollNumber}*`,
      qrVerificationUrl: `/credentials/student/${targetStudent.id}`,
      emergencyContact: 'Campus Health & Security Desk',
      registrarSignature: 'Academic Registrar',
      status: 'VERIFIED & ACTIVE',
    };
  }

  async getMyAssignments(tenantId: string, studentId: string) {
    const { student, subjects, setupIssue } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
    if (!student || setupIssue || subjects.length === 0) {
      return { assignments: [], subjects, setupIssue };
    }

    const subjectIds = subjects.map((s) => s.id);
    const sectionOrCohortFilter: any[] = [];
    if (student.sectionId) {
      sectionOrCohortFilter.push({ sectionId: student.sectionId });
    }
    if (student.cohortId) {
      sectionOrCohortFilter.push({ sectionId: null, cohortId: student.cohortId });
    }
    if (sectionOrCohortFilter.length === 0) {
      return { assignments: [], subjects, setupIssue: 'Student is not assigned to a batch or section.' };
    }

    const assessments = await this.prisma.continuousAssessment.findMany({
      where: {
        tenantId,
        kind: 'ASSIGNMENT',
        status: 'ACTIVE',
        subjectId: { in: subjectIds },
        OR: sectionOrCohortFilter,
      },
      include: {
        subject: { select: { id: true, code: true, name: true } },
        section: { select: { id: true, name: true } },
        cohort: { select: { id: true, name: true } },
        submissions: {
          where: { studentId },
          include: {
            file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
          },
        },
      },
      orderBy: [{ dueAt: 'asc' }, { createdAt: 'desc' }],
    });

    // Phase 2: the student's group for each group assignment and who submitted for it.
    const groupSetIds = Array.from(new Set(assessments.filter((a: any) => a.isGroupAssignment && a.groupSetId).map((a: any) => a.groupSetId)));
    const myGroups = groupSetIds.length
      ? await this.prisma.studentGroupMember.findMany({
          where: { tenantId, studentId, group: { groupSetId: { in: groupSetIds } } },
          include: { group: { include: { members: { select: { studentId: true } } } } },
        })
      : [];
    const groupBySet = new Map(myGroups.map((m) => [m.group.groupSetId, m.group]));
    const peopleIds = Array.from(new Set([
      ...myGroups.flatMap((m) => m.group.members.map((x) => x.studentId)),
      ...assessments.map((a: any) => a.submissions[0]?.submittedByStudentId).filter(Boolean),
    ]));
    const people = peopleIds.length
      ? await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: peopleIds as string[] } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } })
      : [];
    const personName = new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName || ''}`.trim()]));

    const assignments = assessments.map((a) => {
      const sub = a.submissions[0] || null;
      const grp: any = (a as any).isGroupAssignment && (a as any).groupSetId ? groupBySet.get((a as any).groupSetId) : null;
      const canSeeResults = canStudentViewQuizResults(a, sub?.status);
      const sanitizedSub = sanitizeStudentSubmission(a, sub);
      return {
        id: a.id,
        name: a.name,
        description: a.description,
        subjectId: a.subjectId,
        subject: a.subject,
        cohort: a.cohort,
        section: a.section,
        cohortName: a.cohortName,
        maxMarks: Number(a.maxMarks),
        dueAt: a.dueAt,
        allowLateSubmission: a.allowLateSubmission,
        examType: a.examType,
        submissionType: a.submissionType,
        attachmentFileId: a.attachmentFileId || null,
        attachmentName: a.attachmentName || null,
        videoUrl: a.videoUrl || null,
        durationMinutes: a.durationMinutes ?? null,
        resultsPublished: Boolean(a.resultsPublished),
        quizConfigJson: sanitizeQuizConfigForStudent(a.quizConfigJson, canSeeResults),
        activityType: (a as any).activityType || 'STANDARD',
        isGroupAssignment: Boolean((a as any).isGroupAssignment),
        peerRatingEnabled: Boolean((a as any).peerRatingEnabled),
        rubricJson: (a as any).rubricJson || null,
        group: grp
          ? { id: grp.id, name: grp.name, members: grp.members.map((m: any) => ({ id: m.studentId, name: personName.get(m.studentId) || '', isMe: m.studentId === studentId })) }
          : null,
        submission: sanitizedSub
          ? {
              id: sanitizedSub.id,
              status: sanitizedSub.status,
              isLate: sanitizedSub.isLate,
              text: sanitizedSub.text,
              file: sanitizedSub.file,
              answersJson: sanitizedSub.answersJson || null,
              submittedAt: sanitizedSub.submittedAt,
              score: sanitizedSub.score !== null && sanitizedSub.score !== undefined ? Number(sanitizedSub.score) : null,
              feedback: sanitizedSub.feedback,
              gradedAt: sanitizedSub.gradedAt,
              rubricScores: (sub as any)?.rubricScoresJson || null,
              submittedBy: (sub as any)?.submittedByStudentId ? personName.get((sub as any).submittedByStudentId) || null : null,
            }
          : null,
      };
    });

    return { assignments, subjects, setupIssue: null };
  }

  async getMyMaterials(tenantId: string, studentId: string) {
    const { student, subjects, setupIssue } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
    if (!student) {
      return { materials: [], subjects: [], setupIssue };
    }

    const subjectIds = subjects.map((s) => s.id);
    const scopeFilter: any[] = [];
    if (student.sectionId) {
      scopeFilter.push({ sectionId: student.sectionId });
    }
    if (student.cohortId) {
      scopeFilter.push({ sectionId: null, cohortId: student.cohortId });
    }
    if (subjectIds.length > 0) {
      scopeFilter.push({ sectionId: null, cohortId: null, subjectId: { in: subjectIds } });
    }

    if (scopeFilter.length === 0 || subjectIds.length === 0) {
      return { materials: [], subjects, setupIssue };
    }

    const materials = await this.prisma.studyMaterial.findMany({
      where: {
        tenantId,
        status: { equals: 'active', mode: 'insensitive' },
        subjectId: { in: subjectIds },
        OR: scopeFilter,
      },
      include: {
        subject: { select: { id: true, code: true, name: true } },
        cohort: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return { materials, subjects, setupIssue: materials.length > 0 ? null : setupIssue };
  }

  // ========================================================
  // STUDENT LEAVE REQUESTS
  // ========================================================
  private parseUtcDateOnly(raw: string, fieldName: string): Date {
    const str = String(raw || '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
    if (m) {
      return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    }
    const d = new Date(str);
    if (Number.isNaN(d.getTime())) {
      throw new BadRequestException(`Invalid ${fieldName}.`);
    }
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }

  async getMyLeaves(tenantId: string, studentId: string) {
    return this.prisma.studentLeaveRequest.findMany({
      where: { tenantId, studentId },
      include: {
        attachmentFile: {
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createLeaveRequest(
    tenantId: string,
    studentId: string,
    userId: string | undefined,
    dto: { fromDate: string; toDate: string; reason: string; sessions?: string; leaveType?: string; attachmentFileId?: string },
  ) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) {
      throw new BadRequestException('Leave reason is required.');
    }
    const fromDate = this.parseUtcDateOnly(dto?.fromDate, 'fromDate');
    const toDate = this.parseUtcDateOnly(dto?.toDate, 'toDate');
    if (toDate < fromDate) {
      throw new BadRequestException('To date must be on or after From date.');
    }

    const overlap = await this.prisma.studentLeaveRequest.findFirst({
      where: {
        tenantId,
        studentId,
        status: { in: ['Pending', 'Approved'] },
        fromDate: { lte: toDate },
        toDate: { gte: fromDate },
      },
      select: { id: true, status: true, fromDate: true, toDate: true },
    });
    if (overlap) {
      throw new BadRequestException(
        `You already have a ${overlap.status} leave request overlapping these dates.`,
      );
    }

    if (dto?.attachmentFileId) {
      const file = await this.prisma.storedFile.findFirst({
        where: { id: dto.attachmentFileId, tenantId },
        select: { id: true, uploadedByUserId: true },
      });
      if (!file || (userId && file.uploadedByUserId && file.uploadedByUserId !== userId)) {
        throw new BadRequestException('Invalid attachment file.');
      }
    }

    const stu = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: { sectionId: true },
    });

    const created = await this.prisma.studentLeaveRequest.create({
      data: {
        tenantId,
        studentId,
        sectionId: stu?.sectionId || null,
        sessions: String(dto?.sessions || dto?.leaveType || 'FULL').trim().slice(0, 30) || 'FULL',
        fromDate,
        toDate,
        reason,
        attachmentFileId: dto?.attachmentFileId || null,
        status: 'Pending',
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Student Self Service',
      subModule: 'Student Leave',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Leave Request (${created.sessions}): ${formatDmy(fromDate)} to ${formatDmy(toDate)}`,
    });

    return created;
  }

  async cancelLeaveRequest(tenantId: string, studentId: string, leaveId: string) {
    const res = await this.prisma.studentLeaveRequest.updateMany({
      where: { id: leaveId, tenantId, studentId, status: 'Pending' },
      data: { status: 'Cancelled' },
    });
    if (res.count === 0) {
      const existing = await this.prisma.studentLeaveRequest.findFirst({
        where: { id: leaveId, tenantId, studentId },
        select: { id: true, status: true },
      });
      if (!existing) throw new NotFoundException('Leave request not found.');
      throw new BadRequestException(`Cannot cancel a leave request that is already ${existing.status}.`);
    }
    return this.prisma.studentLeaveRequest.findFirst({ where: { id: leaveId, tenantId } });
  }

  // ========================================================
  // STUDENT TEACHERS (FOR FEEDBACK)
  // ========================================================
  async getMyTeachers(tenantId: string, studentId: string) {
    const { student, subjects, setupIssue } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
    if (!student || setupIssue || subjects.length === 0 || !student.sectionId) {
      return { teachers: [], setupIssue: setupIssue || (!student?.sectionId ? 'Student section not assigned.' : null) };
    }

    const allocs = await this.prisma.facultySubjectAllocation.findMany({
      where: {
        tenantId,
        subjectId: { in: subjects.map((s) => s.id) },
        OR: [
          { sectionId: student.sectionId },
          ...(student.cohortId ? [{ cohortId: student.cohortId, sectionId: null }] : []),
          { electiveClassId: { not: null } },
        ],
      },
      include: {
        staff: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            designation: true,
            department: { select: { id: true, name: true } },
          },
        },
        subject: { select: { id: true, code: true, name: true } },
      },
    });

    const seen = new Set<string>();
    const teachers: any[] = [];
    for (const a of allocs) {
      if (!a.staff || !a.subject) continue;
      const key = `${a.staffId}:${a.subjectId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      teachers.push({
        allocationId: a.id,
        staffId: a.staff.id,
        facultyName: `${a.staff.firstName} ${a.staff.lastName || ''}`.trim(),
        email: a.staff.email || null,
        designation: a.staff.designation || 'Faculty',
        departmentName: a.staff.department?.name || 'Not set',
        subjectId: a.subject.id,
        subjectCode: a.subject.code,
        subjectName: a.subject.name,
      });
    }

    return { teachers, setupIssue: null };
  }

  async listParents(tenantId: string, studentId?: string, user?: any, query?: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin =
      role === 'SUPER_ADMIN' ||
      role === 'CAMPUS_ADMIN' ||
      Boolean(user?.isOrgAdmin) ||
      role === 'STAFF';

    let studentFilter: any = undefined;
    if (!isAdmin && role === 'FACULTY') {
      const userId = user?.id || user?.userId || user?.sub;
      const staff = await this.prisma.staffProfile.findFirst({
        where: {
          tenantId,
          OR: [
            ...(userId ? [{ userId }] : []),
            ...(user?.staffId ? [{ id: user.staffId }] : []),
            ...(user?.email ? [{ email: user.email }] : []),
          ],
        },
        select: { id: true },
      });
      if (!staff) return isPagedRequest(query) ? pagedResult([], 0, 1, 25) : [];
      const [allocs, hodDept] = await Promise.all([
        this.prisma.facultySubjectAllocation.findMany({
          where: { tenantId, staffId: staff.id },
          select: { sectionId: true },
        }),
        this.prisma.department.findFirst({
          where: { tenantId, headStaffId: staff.id },
          select: { id: true },
        }),
      ]);
      const sectionIds = Array.from(new Set(allocs.map((a) => a.sectionId).filter(Boolean) as string[]));
      const orClauses: any[] = [];
      if (sectionIds.length > 0) orClauses.push({ sectionId: { in: sectionIds } });
      if (hodDept?.id) orClauses.push({ program: { departmentId: hodDept.id } });
      if (orClauses.length === 0) return isPagedRequest(query) ? pagedResult([], 0, 1, 25) : [];
      studentFilter = orClauses.length === 1 ? orClauses[0] : { OR: orClauses };
    }

    const where: any = {
      tenantId,
      ...(studentId ? { studentId } : {}),
      ...(studentFilter ? { student: studentFilter } : {}),
    };

    const paged = isPagedRequest(query);
    if (paged && query?.search) {
      const s = String(query.search).trim();
      where.OR = [
        { fatherName: { contains: s, mode: 'insensitive' } },
        { motherName: { contains: s, mode: 'insensitive' } },
        { email: { contains: s, mode: 'insensitive' } },
        { phone: { contains: s, mode: 'insensitive' } },
        { student: { firstName: { contains: s, mode: 'insensitive' } } },
        { student: { lastName: { contains: s, mode: 'insensitive' } } },
        { student: { rollNumber: { contains: s, mode: 'insensitive' } } },
      ];
    }

    const include = {
      student: {
        select: {
          id: true,
          rollNumber: true,
          firstName: true,
          lastName: true,
          program: { select: { name: true } },
          section: { select: { name: true } },
        },
      },
      user: { select: { id: true, email: true, status: true, mustChangePassword: true } },
    };

    if (!paged) {
      return this.prisma.parentProfile.findMany({
        where,
        include,
        orderBy: { createdAt: 'desc' },
      });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['createdAt', 'fatherName'],
      'createdAt:desc',
    );
    const [items, total] = await Promise.all([
      this.prisma.parentProfile.findMany({ where, include, orderBy, skip, take }),
      this.prisma.parentProfile.count({ where }),
    ]);

    return pagedResult(items, total, page, pageSize);
  }

  async exportParents(tenantId: string, user: any, query: any, res: any) {
    const rows = (await this.listParents(tenantId, undefined, user, {
      ...(query || {}),
      page: undefined,
    })) as any[];
    const search = String(query?.search || '').trim().toLowerCase();
    const filtered = search
      ? rows.filter((p: any) =>
          [p.fatherName, p.motherName, p.email, p.phone, p.student?.rollNumber, p.student?.firstName, p.student?.lastName]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(search)),
        )
      : rows;

    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'parent-accounts',
      sheetName: 'Parent Accounts',
      columns: [
        { header: 'Guardian Name', value: (p: any) => p.fatherName || '' },
        { header: 'Mother Name', value: (p: any) => p.motherName || '' },
        { header: 'Email', value: (p: any) => p.email || '' },
        { header: 'Phone', value: (p: any) => p.phone || '' },
        { header: 'Relationship', value: (p: any) => p.relationship || 'Parent' },
        { header: 'Student Roll No', value: (p: any) => p.student?.rollNumber || '' },
        { header: 'Student Name', value: (p: any) => `${p.student?.firstName || ''} ${p.student?.lastName || ''}`.trim() },
        { header: 'Status', value: (p: any) => (p.user?.status === 'active' ? 'Active' : p.user?.status || 'Linked') },
      ],
      rows: filtered,
    });
  }

  async createParentForStudent(
    tenantId: string,
    studentId: string,
    dto: {
      fatherName?: string;
      name?: string;
      motherName?: string;
      phone?: string;
      email?: string;
      occupation?: string;
      relationship?: string;
    },
  ) {
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) throw new NotFoundException('Student not found in this institution.');

    const fatherName = String(dto?.fatherName || dto?.name || '').trim();
    const email = String(dto?.email || '').trim().toLowerCase();
    const phone = String(dto?.phone || '').trim();
    if (!fatherName || !email || !phone) {
      throw new BadRequestException('Parent/guardian name, email, and phone are required.');
    }

    const { parent, temporaryPassword } = await this.prisma.$transaction(async (tx) => {
      const existingLink = await tx.parentProfile.findFirst({
        where: { tenantId, studentId: student.id, email: { equals: email, mode: 'insensitive' } },
      });
      if (existingLink) {
        throw new ConflictException(`Parent "${email}" is already linked to this student.`);
      }

      let user = await tx.user.findFirst({
        where: { tenantId, email: { equals: email, mode: 'insensitive' } },
      });

      let tempPwd: string | null = null;
      if (!user) {
        const plainPassword = crypto.randomBytes(6).toString('base64url');
        const passwordHash = await bcrypt.hash(plainPassword, 10);
        user = await tx.user.create({
          data: {
            tenantId,
            role: Role.PARENT,
            name: fatherName,
            email,
            phone,
            passwordHash,
            mustChangePassword: true,
            studentId: student.id,
          },
        });
        tempPwd = plainPassword;
      } else if (user.role !== Role.PARENT) {
        throw new ConflictException(`A non-parent account already uses email "${email}".`);
      }

      const createdParent = await tx.parentProfile.create({
        data: {
          tenantId,
          userId: user.id,
          studentId: student.id,
          fatherName,
          motherName: dto?.motherName ? String(dto.motherName).trim() : null,
          phone,
          email,
          occupation: dto?.occupation ? String(dto.occupation).trim() : null,
          relationship: String(dto?.relationship || 'Parent').trim(),
        },
        include: {
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
        },
      });

      return { parent: createdParent, temporaryPassword: tempPwd };
    });

    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Parent Accounts',
      action: 'CREATE',
      recordId: parent.id,
      recordLabel: `Parent ${fatherName} (${email}) linked to ${student.rollNumber}`,
    });

    return {
      parent,
      ...(temporaryPassword ? { temporaryPassword } : {}),
    };
  }

  async resetStudentPassword(tenantId: string, studentId: string) {
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) throw new NotFoundException('Student not found in this institution.');

    const plainPassword = crypto.randomBytes(6).toString('base64url');
    const passwordHash = await bcrypt.hash(plainPassword, 10);

    await this.prisma.$transaction(async (tx) => {
      if (student.userId) {
        await tx.user.update({
          where: { id: student.userId },
          data: { passwordHash, mustChangePassword: true },
        });
      } else {
        if (student.email) {
          const emailOwner = await tx.user.findFirst({
            where: { tenantId, email: { equals: student.email, mode: 'insensitive' } },
            include: { studentProfile: { select: { id: true } } },
          });
          if (emailOwner && (emailOwner.role !== Role.STUDENT || emailOwner.studentProfile)) {
            throw new ConflictException(`Email '${student.email}' is already used by another account.`);
          }
        }
        const existingRollUser = await tx.user.findFirst({
          where: { tenantId, rollNumber: { equals: student.rollNumber, mode: 'insensitive' } },
          include: { studentProfile: { select: { id: true } } },
        });
        if (existingRollUser) {
          if (existingRollUser.role !== Role.STUDENT || existingRollUser.studentProfile) {
            throw new ConflictException(`Roll number '${student.rollNumber}' is already linked to another login.`);
          }
          await tx.user.update({
            where: { id: existingRollUser.id },
            data: { passwordHash, mustChangePassword: true },
          });
          await tx.studentProfile.update({
            where: { id: student.id },
            data: { userId: existingRollUser.id },
          });
        } else {
          const user = await tx.user.create({
            data: {
              tenantId,
              role: Role.STUDENT,
              name: `${student.firstName} ${student.lastName || ''}`.trim(),
              email: student.email || null,
              phone: student.phone || null,
              rollNumber: student.rollNumber,
              passwordHash,
              mustChangePassword: true,
            },
          });
          await tx.studentProfile.update({
            where: { id: student.id },
            data: { userId: user.id },
          });
        }
      }
    });

    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Password Reset',
      action: 'UPDATE',
      recordId: student.id,
      recordLabel: `One-time password reset for student ${student.rollNumber}`,
    });

    return {
      studentId: student.id,
      rollNumber: student.rollNumber,
      temporaryPassword: plainPassword,
    };
  }

  async resetParentPassword(tenantId: string, parentId: string) {
    const parent = await this.prisma.parentProfile.findFirst({
      where: { id: parentId, tenantId },
    });
    if (!parent || !parent.userId) {
      throw new NotFoundException('Parent login account not found in this institution.');
    }

    const plainPassword = crypto.randomBytes(6).toString('base64url');
    const passwordHash = await bcrypt.hash(plainPassword, 10);

    await this.prisma.user.update({
      where: { id: parent.userId },
      data: { passwordHash, mustChangePassword: true },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Student Self-Service',
      subModule: 'Parent Password Reset',
      action: 'UPDATE',
      recordId: parent.id,
      recordLabel: `One-time password reset for parent ${parent.email}`,
    });

    return {
      parentId: parent.id,
      email: parent.email,
      temporaryPassword: plainPassword,
    };
  }

  async getApaarStatusReport(tenantId: string, query?: { cohortId?: string; search?: string }) {
    const cohorts = await this.prisma.cohort.findMany({
      where: { tenantId },
      include: { program: { select: { name: true, code: true } } },
      orderBy: { name: 'asc' },
    });

    const students = await this.prisma.studentProfile.findMany({
      where: {
        tenantId,
        status: { notIn: ['Discontinued'] },
        ...(query?.cohortId && query.cohortId !== 'ALL' ? { cohortId: query.cohortId } : {}),
      },
      select: {
        id: true,
        rollNumber: true,
        universityRegNo: true,
        apaarId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        cohortId: true,
        currentSemester: true,
        program: { select: { name: true, code: true } },
        cohort: { select: { id: true, name: true } },
        section: { select: { name: true } },
      },
      orderBy: { rollNumber: 'asc' },
    });

    const batchMap = new Map<string, { cohortId: string; cohortName: string; programName: string; total: number; withApaar: number; missingApaar: number }>();
    for (const c of cohorts) {
      batchMap.set(c.id, {
        cohortId: c.id,
        cohortName: c.name,
        programName: c.program?.name || '',
        total: 0,
        withApaar: 0,
        missingApaar: 0,
      });
    }

    let withApaar = 0;
    let missingApaar = 0;
    const missingAll: any[] = [];

    for (const s of students) {
      const hasApaar = Boolean(s.apaarId && /^\d{12}$/.test(s.apaarId));
      if (hasApaar) withApaar++;
      else {
        missingApaar++;
        missingAll.push(s);
      }
      if (s.cohortId && batchMap.has(s.cohortId)) {
        const b = batchMap.get(s.cohortId)!;
        b.total++;
        if (hasApaar) b.withApaar++;
        else b.missingApaar++;
      }
    }

    const search = String(query?.search || '').trim().toLowerCase();
    const missingStudents = search
      ? missingAll.filter((s) =>
          [s.rollNumber, s.firstName, s.lastName, s.email, s.phone]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(search)),
        )
      : missingAll;

    return {
      totalStudents: students.length,
      withApaar,
      missingApaar,
      byBatch: Array.from(batchMap.values()).filter((b) => b.total > 0),
      missingStudents,
    };
  }

  async exportApaarMissing(tenantId: string, query: any, res: any) {
    const report = await this.getApaarStatusReport(tenantId, query);
    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'apaar-missing-students',
      sheetName: 'APAAR Missing',
      columns: [
        { header: 'Roll Number', value: (s: any) => s.rollNumber || '' },
        { header: 'University Reg No', value: (s: any) => s.universityRegNo || '' },
        { header: 'Student Name', value: (s: any) => `${s.firstName || ''} ${s.lastName || ''}`.trim() },
        { header: 'Program', value: (s: any) => s.program?.name || '' },
        { header: 'Batch', value: (s: any) => s.cohort?.name || '' },
        { header: 'Section', value: (s: any) => s.section?.name || '' },
        { header: 'Semester', value: (s: any) => s.currentSemester || '' },
        { header: 'Email', value: (s: any) => s.email || '' },
        { header: 'Phone', value: (s: any) => s.phone || '' },
      ],
      rows: report.missingStudents,
    });
  }
}
