import { optionalText, requireText } from '../../common/helpers/input-validation.helper';
import { LearningActivitiesService } from '../learning-activities/learning-activities.service';
import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { seedStandardAccessGroups } from '../../common/constants/standard-access-groups';
import { AccessService } from '../../common/access/access.service';
import { ALL_PERMISSION_IDS, sanitizePermissions } from '../../common/access/permission-catalog';
import { resolveOutcomeTemplate, normaliseAccreditationType, guessAccreditationType } from '../obe/obe.service';
import { getDegreeCatalog, findDegree, suggestProgramCode, getTenantDegreeOffer } from '../../common/constants/degree-catalog';
import { AuditService } from '../../common/audit/audit.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { getStudentCurrentSubjects } from '../../common/helpers/student-subjects.helper';
import {
  ALLOWED_ASSESSMENT_SUBMISSION_TYPES,
  canStudentViewQuizResults,
  extractStudentAnswerMap,
  gradeAssessmentQuizAnswers,
  normalizeAssessmentVideoUrl,
  normalizeQuizConfig,
  sanitizeQuizConfigForStudent,
  sanitizeStudentSubmission,
} from '../../common/helpers/assessment-quiz.helper';

import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { LIVE_SLOTS, slotTermFields } from '../../common/helpers/timetable-term.helper';
@Injectable()
export class AcademicsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly learning?: LearningActivitiesService,
  ) { }

  // --- DEPARTMENTS ---
  async getDepartments(tenantId: string) {
    return this.prisma.department.findMany({
      where: { tenantId },
      include: {
        _count: {
          select: { programs: true, subjects: true },
        },
      },
      orderBy: { code: 'asc' },
    });
  }

  async createDepartment(tenantId: string, dto: any) {
    // M6: the server checks the input too (blank names were saved; very long names gave a 500).
    dto.name = requireText(dto.name, 'Department name', 150);
    const code = requireText(dto.code, 'Department code', 20).toUpperCase();
    const existing = await this.prisma.department.findUnique({
      where: { tenantId_code: { tenantId, code } },
    });
    if (existing) {
      throw new ConflictException(`Department with code "${code}" already exists in this institution.`);
    }

    let headOfDepartment = dto.headOfDepartment || null;
    if (dto.headStaffId) {
      const hodStaff = await this.prisma.staffProfile.findFirst({
        where: { id: dto.headStaffId, tenantId },
        select: { id: true, firstName: true, lastName: true },
      });
      if (!hodStaff) throw new BadRequestException('Selected Head of Department staff profile not found.');
      headOfDepartment = `${hodStaff.firstName} ${hodStaff.lastName || ''}`.trim();
    }

    const created = await this.prisma.department.create({
      data: {
        tenantId,
        code,
        name: dto.name,
        headOfDepartment,
        headStaffId: dto.headStaffId || null,
        status: dto.status || 'active',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Departments',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Department: ${created.code} - ${created.name}`,
    });
    return created;
  }

  async updateDepartment(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.department.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Department not found in this institution');
    if (dto.name !== undefined) dto.name = requireText(dto.name, 'Department name', 150);
    if (dto.code !== undefined) dto.code = requireText(dto.code, 'Department code', 20).toUpperCase();
    let headOfDepartment = dto.headOfDepartment;
    if (dto.headStaffId !== undefined) {
      if (dto.headStaffId) {
        const hodStaff = await this.prisma.staffProfile.findFirst({
          where: { id: dto.headStaffId, tenantId },
          select: { id: true, firstName: true, lastName: true },
        });
        if (!hodStaff) throw new BadRequestException('Selected Head of Department staff profile not found.');
        headOfDepartment = `${hodStaff.firstName} ${hodStaff.lastName || ''}`.trim();
      } else {
        headOfDepartment = null;
      }
    }

    const updated = await this.prisma.department.update({
      where: { id },
      data: {
        name: dto.name,
        code: dto.code ? dto.code.toUpperCase().trim() : undefined,
        headOfDepartment,
        headStaffId: dto.headStaffId !== undefined ? (dto.headStaffId || null) : undefined,
        status: dto.status,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Departments',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Department: ${updated.code} - ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['code', 'name', 'headOfDepartment', 'status'],
    });
    return updated;
  }

  async deleteDepartment(tenantId: string, id: string) {
    const existing = await this.prisma.department.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Department not found in this institution');
    const deleted = await this.prisma.department.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Departments',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Department deleted: ${existing.code} - ${existing.name}`,
      oldValue: existing.name,
    });
    return deleted;
  }

  // --- PROGRAMS ---
  async getPrograms(tenantId: string) {
    const programs = await this.prisma.program.findMany({
      where: { tenantId },
      include: {
        department: true,
        cohorts: true,
        programOutcomes: {
          orderBy: { code: 'asc' },
        },
        intakes: { orderBy: { academicYear: 'desc' } },
      },
      orderBy: { code: 'asc' },
    });

    return programs;
  }

  /** AC1: sanctioned intake per academic year. Empty / 0 removes the year's entry. */
  async saveProgramIntakes(tenantId: string, programId: string, dto: any) {
    const program = await this.prisma.program.findFirst({ where: { id: programId, tenantId }, select: { id: true, code: true } });
    if (!program) throw new NotFoundException('Program not found.');
    const rows: any[] = Array.isArray(dto?.intakes) ? dto.intakes : [dto];
    const years = await this.prisma.academicYear.findMany({ where: { tenantId }, select: { name: true } });
    const validYears = new Set(years.map((y) => y.name));
    for (const r of rows) {
      const academicYear = String(r?.academicYear || '').trim();
      if (!validYears.has(academicYear)) throw new BadRequestException(`Unknown academic year "${academicYear}".`);
      const raw = r?.sanctionedIntake;
      if (raw === '' || raw === null || raw === undefined || Number(raw) === 0) {
        await this.prisma.programIntake.deleteMany({ where: { tenantId, programId, academicYear } });
        continue;
      }
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 10000) throw new BadRequestException('Sanctioned intake must be a whole number from 1 to 10000.');
      await this.prisma.programIntake.upsert({
        where: { programId_academicYear: { programId, academicYear } },
        create: { tenantId, programId, academicYear, sanctionedIntake: n },
        update: { sanctionedIntake: n },
      });
    }
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Programs',
      action: 'UPDATE',
      recordId: programId,
      recordLabel: `Sanctioned intake updated: ${program.code}`,
      newValue: rows.map((r) => `${r?.academicYear}=${r?.sanctionedIntake ?? ''}`).join(', '),
    });
    return this.prisma.programIntake.findMany({ where: { tenantId, programId }, orderBy: { academicYear: 'desc' } });
  }

  /** A free program code: BTECH-CSE, else BTECH-CSE2, BTECH-CSE3 … */
  private async freeProgramCode(tenantId: string, base: string, exceptId?: string): Promise<string> {
    const clean = base.toUpperCase().replace(/[^A-Z0-9-]/g, '');
    for (let i = 1; i < 100; i += 1) {
      const candidate = i === 1 ? clean : `${clean}${i}`;
      const hit = await this.prisma.program.findUnique({ where: { tenantId_code: { tenantId, code: candidate } } });
      if (!hit || hit.id === exceptId) return candidate;
    }
    return `${clean}-${Date.now() % 10000}`;
  }

  /** Create the standard POs of a program and remember which list version was used. */
  private async seedProgramOutcomes(tenantId: string, program: any) {
    try {
      const resolved = await resolveOutcomeTemplate(this.prisma, program);
      if (resolved.outcomes.length === 0) return { seeded: 0, version: null };
      await this.prisma.programOutcome.createMany({
        data: resolved.outcomes.map((po) => ({
          tenantId,
          programId: program.id,
          code: po.code,
          title: po.title,
          description: po.description,
        })),
        skipDuplicates: true,
      });
      await this.prisma.program.update({ where: { id: program.id }, data: { outcomeVersion: resolved.version } });
      return { seeded: resolved.outcomes.length, version: resolved.version };
    } catch (seedErr) {
      console.warn('Program standard PO auto-seed note:', seedErr);
      return { seeded: 0, version: null };
    }
  }

  async createProgram(tenantId: string, dto: any) {
    // M6: department is required; name and code, when given, must be sensible.
    if (!dto?.departmentId) throw new BadRequestException('Department is required.');
    if (dto.name !== undefined && !dto.degreeCode) dto.name = requireText(dto.name, 'Program name', 200);
    if (dto.code !== undefined && dto.code !== null && dto.code !== '') dto.code = requireText(dto.code, 'Program code', 30);
    if (dto.branchName !== undefined && dto.branchName !== null) optionalText(dto.branchName, 'Branch name', 150);
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['department', dto.departmentId, 'Department']]);
    const department = await this.prisma.department.findFirst({ where: { id: dto.departmentId, tenantId }, select: { code: true } });

    let data: any;
    const offer = await getTenantDegreeOffer(this.prisma, tenantId);
    if (dto.degreeCode) {
      // Created from the degree catalogue: level, duration, term and accreditation come from the degree.
      const degree = findDegree(await getDegreeCatalog(this.prisma), dto.degreeCode);
      if (!degree || !degree.active) throw new BadRequestException(`Degree "${dto.degreeCode}" is not in the degree catalogue.`);
      if (offer.mode === 'SELECTED' && !offer.codes.includes(degree.code)) {
        throw new BadRequestException(`${degree.name} is not enabled for your college. Ask the platform administrator to add it to your offered degrees.`);
      }
      const branchName = String(dto.branchName || '').trim() || null;
      if (degree.hasBranches && !branchName) throw new BadRequestException(`Enter the branch / specialisation for ${degree.name} (e.g. Computer Science and Engineering).`);
      const override = Boolean(dto.override);
      const durationYears = override && dto.durationYears ? Number(dto.durationYears) : degree.durationYears;
      if (!Number.isInteger(durationYears) || durationYears < 1 || durationYears > 7) throw new BadRequestException('Duration must be 1 to 7 years.');
      const termType = override && dto.termType ? (String(dto.termType).toUpperCase() === 'ANNUAL' ? 'ANNUAL' : 'SEMESTER') : degree.termType;
      const requested = String(dto.code || '').trim().toUpperCase() || suggestProgramCode(degree, department?.code);
      const clash = await this.prisma.program.findUnique({ where: { tenantId_code: { tenantId, code: requested } } });
      if (clash) {
        const free = await this.freeProgramCode(tenantId, requested);
        throw new ConflictException(`Program code "${requested}" already exists. Use another code, e.g. "${free}".`);
      }
      data = {
        tenantId,
        departmentId: dto.departmentId,
        code: requested,
        name: String(dto.name || '').trim() || (branchName ? `${degree.name} in ${branchName}` : degree.fullName),
        type: degree.level,
        durationYears,
        termType,
        accreditationType: degree.accreditationType,
        degreeCode: degree.code,
        branchName,
        pos: dto.pos || null,
        status: 'active',
      };
    } else {
      // "Other (not in list)": the manual form, as before.
      if (!offer.allowOther) {
        throw new BadRequestException('Programs outside the degree list are not enabled for your college. Choose a degree from the list, or ask the platform administrator.');
      }
      const code = String(dto.code || '').trim().toUpperCase();
      if (!code) throw new BadRequestException('Program code is required.');
      if (!String(dto.name || '').trim()) throw new BadRequestException('Program name is required.');
      const existing = await this.prisma.program.findUnique({ where: { tenantId_code: { tenantId, code } } });
      if (existing) {
        const free = await this.freeProgramCode(tenantId, code);
        throw new ConflictException(`Program code "${code}" already exists. Use another code, e.g. "${free}".`);
      }
      data = {
        tenantId,
        departmentId: dto.departmentId,
        code,
        name: String(dto.name).trim(),
        type: dto.type || 'UG',
        durationYears: dto.durationYears ? Number(dto.durationYears) : 4,
        termType: String(dto.termType || 'SEMESTER').toUpperCase() === 'ANNUAL' ? 'ANNUAL' : 'SEMESTER',
        accreditationType:
          normaliseAccreditationType(dto.accreditationType) ||
          guessAccreditationType({ code, name: dto.name, department: null }),
        branchName: String(dto.branchName || '').trim() || null,
        pos: dto.pos || null,
        status: 'active',
      };
    }

    const program = await this.prisma.program.create({ data, include: { department: true } });
    const seeded = await this.seedProgramOutcomes(tenantId, program);

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Programs',
      action: 'CREATE',
      recordId: program.id,
      recordLabel: `Program: ${program.code} - ${program.name}${program.degreeCode ? ` (${program.degreeCode})` : ''}`,
    });

    return { ...program, outcomeVersion: seeded.version, seededOutcomes: seeded.seeded };
  }

  async updateProgram(tenantId: string, id: string, dto: any) {
    const program = await this.prisma.program.findFirst({ where: { id, tenantId } });
    if (!program) throw new NotFoundException(`Program not found.`);
    if (dto.name !== undefined) dto.name = requireText(dto.name, 'Program name', 200);
    if (dto.code !== undefined && dto.code !== null) dto.code = requireText(dto.code, 'Program code', 30);
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['department', dto.departmentId || program.departmentId, 'Department']]);

    const [batchCount, studentCount] = await Promise.all([
      this.prisma.cohort.count({ where: { tenantId, programId: id } }),
      this.prisma.studentProfile.count({ where: { tenantId, programId: id } }),
    ]);
    const inUse = batchCount + studentCount > 0;
    const p: any = program;

    const nextCode = dto.code ? dto.code.toUpperCase().trim() : program.code;
    if (nextCode !== program.code) {
      const clash = await this.prisma.program.findUnique({ where: { tenantId_code: { tenantId, code: nextCode } } });
      if (clash && clash.id !== id) {
        const free = await this.freeProgramCode(tenantId, nextCode, id);
        throw new ConflictException(`Program code "${nextCode}" already exists. Use another code, e.g. "${free}".`);
      }
    }

    const data: any = {
      departmentId: dto.departmentId || program.departmentId,
      code: nextCode,
      name: dto.name || program.name,
      branchName: dto.branchName !== undefined ? String(dto.branchName || '').trim() || null : p.branchName,
    };

    const wantedDegree = dto.degreeCode !== undefined ? String(dto.degreeCode || '').trim().toUpperCase() : p.degreeCode || '';
    const degreeChanged = wantedDegree !== String(p.degreeCode || '');
    let reseed = false;

    if (degreeChanged && wantedDegree) {
      const degree = findDegree(await getDegreeCatalog(this.prisma), wantedDegree);
      if (!degree) throw new BadRequestException(`Degree "${wantedDegree}" is not in the degree catalogue.`);
      const offer = await getTenantDegreeOffer(this.prisma, tenantId);
      if (offer.mode === 'SELECTED' && !offer.codes.includes(degree.code)) {
        throw new BadRequestException(`${degree.name} is not enabled for your college. Ask the platform administrator to add it to your offered degrees.`);
      }
      if (inUse && p.degreeCode) {
        throw new BadRequestException('The degree cannot be changed: this program already has batches or students.');
      }
      if (inUse) {
        // Linking an existing program to the catalogue: only allowed when the program already matches.
        const diffs: string[] = [];
        if (Number(program.durationYears) !== degree.durationYears) diffs.push(`duration ${program.durationYears} vs ${degree.durationYears} years`);
        if (String(p.termType || 'SEMESTER').toUpperCase() !== degree.termType) diffs.push(`term ${p.termType} vs ${degree.termType}`);
        if (String(p.accreditationType || 'ENGINEERING') !== degree.accreditationType) diffs.push(`accreditation ${p.accreditationType} vs ${degree.accreditationType}`);
        if (diffs.length) {
          throw new BadRequestException(`This program does not match ${degree.name} (${diffs.join('; ')}), so it cannot be linked. Keep it as "Other".`);
        }
        data.degreeCode = degree.code;
      } else {
        data.degreeCode = degree.code;
        data.type = degree.level;
        data.durationYears = degree.durationYears;
        data.termType = degree.termType;
        reseed = degree.accreditationType !== p.accreditationType;
        data.accreditationType = degree.accreditationType;
      }
    } else if (degreeChanged && !wantedDegree) {
      if (inUse) throw new BadRequestException('The degree cannot be removed: this program already has batches or students.');
      data.degreeCode = null;
    }

    if (!data.degreeCode && !(p.degreeCode && !degreeChanged)) {
      // "Other" programs: manual fields stay editable, but not under existing batches.
      const nextDuration = dto.durationYears ? Number(dto.durationYears) : program.durationYears;
      const nextTerm = dto.termType ? (String(dto.termType).toUpperCase() === 'ANNUAL' ? 'ANNUAL' : 'SEMESTER') : p.termType || 'SEMESTER';
      const nextAcc = normaliseAccreditationType(dto.accreditationType) || p.accreditationType || 'ENGINEERING';
      if (inUse && (nextDuration !== program.durationYears || nextTerm !== (p.termType || 'SEMESTER'))) {
        throw new BadRequestException('Duration and term type cannot change: this program already has batches or students.');
      }
      data.type = dto.type || program.type;
      data.durationYears = nextDuration;
      data.termType = nextTerm;
      reseed = reseed || nextAcc !== p.accreditationType;
      data.accreditationType = nextAcc;
    } else if (p.degreeCode && !degreeChanged) {
      // Catalogue programs: level, duration, term and accreditation come from the degree.
      if (inUse && dto.durationYears && Number(dto.durationYears) !== program.durationYears) {
        throw new BadRequestException('Duration cannot change: this program already has batches or students.');
      }
    }

    const updated = await this.prisma.program.update({ where: { id }, data, include: { department: true } });

    let outcomeNote: string | null = null;
    if (reseed) {
      // Accreditation type changed: replace the standard POs if nothing is mapped to them yet.
      const pos = await this.prisma.programOutcome.findMany({
        where: { tenantId, programId: id, NOT: { code: { startsWith: 'PSO', mode: 'insensitive' } } },
        select: { id: true, _count: { select: { mappings: true } } },
      });
      if (pos.some((o) => o._count.mappings > 0)) {
        outcomeNote = 'Program outcomes were kept because CO–PO mappings exist. Re-map, then use "Provision Standard POs".';
      } else {
        await this.prisma.programOutcome.deleteMany({ where: { id: { in: pos.map((o) => o.id) } } });
        await this.seedProgramOutcomes(tenantId, updated);
        outcomeNote = 'Standard program outcomes were replaced for the new accreditation type.';
      }
    }

    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Programs',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Program: ${updated.code} - ${updated.name}`,
      before: program,
      after: updated,
      fields: ['departmentId', 'code', 'name', 'type', 'durationYears', 'termType', 'accreditationType', 'degreeCode', 'branchName'],
    });
    return { ...updated, outcomeNote };
  }

  async deleteProgram(tenantId: string, id: string) {
    const program = await this.prisma.program.findFirst({ where: { id, tenantId } });
    if (!program) throw new NotFoundException(`Program not found.`);
    await this.prisma.program.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Programs',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Program deleted: ${program.code} - ${program.name}`,
      oldValue: program.name,
    });
    return { success: true, message: `Program "${program.name}" deleted successfully.` };
  }

  // --- ACADEMIC YEARS ---
  async getAcademicYears(tenantId: string) {
    return this.prisma.academicYear.findMany({
      where: { tenantId },
      orderBy: { startDate: 'desc' },
    });
  }

  async createAcademicYear(tenantId: string, dto: any) {
    const existing = await this.prisma.academicYear.findUnique({
      where: { tenantId_name: { tenantId, name: dto.name.trim() } },
    });
    if (existing) {
      throw new ConflictException(`Academic year "${dto.name}" already exists.`);
    }

    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || startDate >= endDate) {
      throw new BadRequestException('Start date must be before end date.');
    }
    // A new year is active only if asked for, or if the college has no active year yet.
    const hasActive = await this.prisma.academicYear.count({
      where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
    });
    const status = String(dto.status || (hasActive ? 'inactive' : 'active')).toLowerCase();
    const created = await this.prisma.$transaction(async (tx) => {
      if (status === 'active') {
        // Only one academic year is active at a time.
        await tx.academicYear.updateMany({
          where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
          data: { status: 'inactive' },
        });
      }
      return tx.academicYear.create({
        data: { tenantId, name: dto.name.trim(), startDate, endDate, status },
      });
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Academic Years',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Academic Year: ${created.name}`,
    });
    return created;
  }

  async updateAcademicYear(tenantId: string, id: string, dto: any) {
    const year = await this.prisma.academicYear.findFirst({ where: { id, tenantId } });
    if (!year) throw new NotFoundException(`Academic Year not found.`);
    const startDate = dto.startDate ? new Date(dto.startDate) : year.startDate;
    const endDate = dto.endDate ? new Date(dto.endDate) : year.endDate;
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || startDate >= endDate) {
      throw new BadRequestException('Start date must be before end date.');
    }
    const status = String(dto.status || year.status).toLowerCase();
    const updated = await this.prisma.$transaction(async (tx) => {
      if (status === 'active') {
        // Only one academic year is active at a time.
        await tx.academicYear.updateMany({
          where: { tenantId, id: { not: id }, status: { equals: 'active', mode: 'insensitive' } },
          data: { status: 'inactive' },
        });
      }
      return tx.academicYear.update({
        where: { id },
        data: { name: dto.name ? dto.name.trim() : year.name, startDate, endDate, status },
      });
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Academic Years',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Academic Year: ${updated.name}`,
      before: year,
      after: updated,
      fields: ['name', 'startDate', 'endDate', 'status'],
    });
    return updated;
  }

  // ------------------------------------------------------------------
  /** College setup checklist: what is set up, what is missing, in the order a new college does it. */
  async getSetupStatus(tenantId: string) {
    const activeYear = await this.prisma.academicYear.findFirst({
      where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
      orderBy: { startDate: 'desc' },
    });
    const ayName = activeYear?.name || null;
    const [
      departments, programs, years, regulations, cohorts, sections, subjects, staff, allocations,
      sectionsWithAlloc, liveSlots, sectionsWithSlots, feeStructures, students, classTeachers, periods,
    ] = await Promise.all([
      this.prisma.department.count({ where: { tenantId } }),
      this.prisma.program.count({ where: { tenantId } }),
      this.prisma.academicYear.count({ where: { tenantId } }),
      this.prisma.regulation.count({ where: { tenantId } }),
      this.prisma.cohort.count({ where: { tenantId, status: { equals: 'active', mode: 'insensitive' } } }),
      this.prisma.section.count({ where: { tenantId, cohort: { status: { equals: 'active', mode: 'insensitive' } } } }),
      this.prisma.subject.count({ where: { tenantId } }),
      this.prisma.staffProfile.count({ where: { tenantId } }),
      ayName ? this.prisma.facultySubjectAllocation.count({ where: { tenantId, academicYear: ayName } }) : Promise.resolve(0),
      ayName
        ? this.prisma.facultySubjectAllocation.findMany({ where: { tenantId, academicYear: ayName, sectionId: { not: null } }, select: { sectionId: true }, distinct: ['sectionId'] })
        : Promise.resolve([] as any[]),
      this.prisma.timetableSlot.count({ where: { tenantId, archivedAt: null } }),
      this.prisma.timetableSlot.findMany({ where: { tenantId, archivedAt: null, sectionId: { not: null } }, select: { sectionId: true }, distinct: ['sectionId'] }),
      this.prisma.feeStructure.count({ where: { tenantId, status: { equals: 'ACTIVE', mode: 'insensitive' } } }),
      this.prisma.studentProfile.count({ where: { tenantId } }),
      this.prisma.sectionClassTeacher.findMany({ where: { tenantId, toDate: null }, select: { sectionId: true }, distinct: ['sectionId'] }),
      this.prisma.timetablePeriod.count({ where: { tenantId } }),
    ]);
    const step = (key: string, title: string, ok: boolean, detail: string, link: string, importType?: string) => ({ key, title, status: ok ? 'done' : 'pending', detail, link, importType: importType || null });
    const steps = [
      step('years', 'Academic year', Boolean(activeYear), activeYear ? `Active year: ${activeYear.name}.` : `${years} year(s), none active. Create the current year and make it active.`, '/unilms/org/academics/academic_years'),
      step('departments', 'Departments', departments > 0, `${departments} department(s).`, '/unilms/org/academics/departments', 'departments'),
      step('programs', 'Programs', programs > 0, `${programs} program(s).`, '/unilms/org/academics/programs', 'programs'),
      step('regulations', 'Regulation (rules and result rules)', regulations > 0, `${regulations} regulation(s).`, '/unilms/org/academics/regulations'),
      step('subjects', 'Subjects for each semester', subjects > 0, `${subjects} subject(s).`, '/unilms/org/academics/subjects', 'subjects'),
      step('batches', 'Batches and sections', cohorts > 0 && sections > 0, `${cohorts} active batch(es), ${sections} section(s). Tip: "Create from previous batch" copies last year's setup.`, '/unilms/org/academics/cohorts', 'batches'),
      step('staff', 'Staff and faculty', staff > 0, `${staff} staff member(s).`, '/unilms/org/hr/employees', 'staff'),
      step('class_teachers', 'Class teacher for each section', sections > 0 && classTeachers.length >= sections, `${classTeachers.length} of ${sections} section(s) have a class teacher.`, '/unilms/org/academics/sections'),
      step('allocations', 'Faculty allocations (who teaches what)', sections > 0 && sectionsWithAlloc.length >= sections, ayName ? `${allocations} allocation(s) for ${ayName}; ${sectionsWithAlloc.length} of ${sections} section(s) covered.` : 'Make an academic year active first.', '/unilms/org/academics/allocations', 'allocations'),
      step('periods', 'Period timings', periods > 0, `${periods} period(s).`, '/unilms/org/timetable/periods'),
      step('timetable', 'Timetable', sections > 0 && sectionsWithSlots.length >= sections, `${liveSlots} slot(s); ${sectionsWithSlots.length} of ${sections} section(s) have a timetable.`, '/unilms/org/timetable'),
      step('fees', 'Fee structures', feeStructures > 0, `${feeStructures} active fee structure(s).`, '/unilms/org/fees/matrix'),
      step('students', 'Students', students > 0, `${students} student(s).`, '/unilms/org/students', 'students'),
    ];
    const done = steps.filter((x) => x.status === 'done').length;
    return { activeYear: ayName, done, total: steps.length, percent: Math.round((done / steps.length) * 100), steps };
  }

  // MY3: Year-end rollover wizard
  // ------------------------------------------------------------------
  private shiftYearName(name: string, by = 1): string {
    const m = /^(\d{4})(\s*[-–]\s*)(\d{2,4})$/.exec(String(name || '').trim());
    if (!m) return name;
    const a = Number(m[1]) + by;
    const b = m[3].length === 2 ? String((Number(m[3]) + by) % 100).padStart(2, '0') : String(Number(m[3]) + by);
    return `${a}${m[2]}${b}`;
  }

  private startYearOf(name?: string | null): number | null {
    const m = /(\d{4})/.exec(String(name || ''));
    return m ? Number(m[1]) : null;
  }

  async getRolloverStatus(tenantId: string, from: string, to: string) {
    if (!from || !to) throw new BadRequestException('Choose the year that is ending and the new year.');
    const toStart = this.startYearOf(to);
    if (!toStart) throw new BadRequestException('The new year must look like 2027-2028.');

    const [toYear, exams, cohorts, programs, intakeFees, sections, allocs, settingRow] = await Promise.all([
      this.prisma.academicYear.findFirst({ where: { tenantId, name: to } }),
      this.prisma.exam.findMany({
        where: { tenantId, academicYear: from, examType: 'REGULAR' },
        select: { id: true, title: true, resultsPublished: true },
      }),
      this.prisma.cohort.findMany({
        where: { tenantId },
        include: {
          program: { select: { id: true, code: true, durationYears: true, termType: true } },
          academicYear: { select: { name: true } },
          _count: { select: { studentProfiles: true } },
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.program.findMany({ where: { tenantId, status: 'active' }, select: { id: true, code: true } }),
      this.prisma.feeStructure.findMany({
        where: { tenantId, status: { equals: 'ACTIVE', mode: 'insensitive' }, batchLabel: { startsWith: `${toStart}-` } },
        select: { programId: true },
      }),
      this.prisma.section.findMany({
        where: { tenantId, status: 'active', cohort: { status: 'active' } },
        select: { id: true, name: true, cohort: { select: { name: true } } },
      }),
      this.prisma.facultySubjectAllocation.findMany({ where: { tenantId, academicYear: to }, select: { sectionId: true } }),
      this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:org_general_settings` } }),
    ]);

    // Where every batch should be in the new year (odd semester / next year), from its admission year.
    const batches = cohorts
      .filter((c) => c._count.studentProfiles > 0 || String(c.status).toLowerCase() === 'active')
      .map((c) => {
        const isAnnual = String(c.program?.termType || '').toUpperCase() === 'ANNUAL';
        const years = Number(c.program?.durationYears || 4);
        const maxTerms = isAnnual ? years : years * 2;
        const admitted = this.startYearOf(c.academicYear?.name) ?? this.startYearOf(c.name);
        const currentTerm = Number(/\d+/.exec(String(c.semesterName || ''))?.[0] || 0) || null;
        const graduated = String(c.semesterName || '').toLowerCase() === 'graduated' || String(c.status).toLowerCase() === 'completed';
        const expectedTerm = admitted ? (isAnnual ? toStart - admitted + 1 : 2 * (toStart - admitted) + 1) : null;
        let action: 'OK' | 'PROMOTE' | 'GRADUATE' | 'CHECK';
        if (expectedTerm === null) action = 'CHECK';
        else if (expectedTerm > maxTerms) action = graduated ? 'OK' : 'GRADUATE';
        else if (graduated) action = 'CHECK';
        else action = currentTerm === expectedTerm ? 'OK' : currentTerm !== null && currentTerm < expectedTerm ? 'PROMOTE' : 'CHECK';
        return {
          cohortId: c.id,
          name: c.name,
          program: c.program?.code || '—',
          current: graduated ? 'Graduated' : c.semesterName || '—',
          expected: expectedTerm === null ? '—' : expectedTerm > maxTerms ? 'Graduated' : `${isAnnual ? 'Year' : 'Semester'} ${expectedTerm}`,
          action,
        };
      });

    const newIntakeBatches = cohorts.filter(
      (c) => c.academicYear?.name === to || (this.startYearOf(c.name) === toStart && /\d{4}\s*[-–]\s*\d{4}/.test(c.name)),
    );
    const programsWithFees = new Set(intakeFees.map((f) => f.programId));
    const programsWithIntakeBatch = new Set(newIntakeBatches.map((c) => c.programId));
    const allocatedSections = new Set(allocs.map((a) => a.sectionId).filter(Boolean) as string[]);
    const rawSetting: any = settingRow?.value || {};
    const general = rawSetting?.value && typeof rawSetting.value === 'object' ? rawSetting.value : rawSetting;
    const unpublished = exams.filter((e) => !e.resultsPublished).map((e) => e.title);
    const pendingBatches = batches.filter((b) => b.action === 'PROMOTE' || b.action === 'GRADUATE');

    const steps = [
      {
        key: 'next_year', title: `Academic year ${to} exists`,
        status: toYear ? 'done' : 'pending',
        detail: toYear ? `Created (${String(toYear.status).toLowerCase()}).` : `Create ${to} in Academic Years (keep it inactive for now).`,
        link: '/unilms/org/academics/academic_years',
      },
      {
        key: 'results', title: `Results of ${from} published`,
        status: exams.length === 0 ? 'pending' : unpublished.length ? 'pending' : 'done',
        detail: exams.length === 0 ? `No regular exam found for ${from}.` : unpublished.length ? `Not published: ${unpublished.join(', ')}.` : `${exams.length} regular exam(s) published.`,
        link: '/unilms/org/examinations',
      },
      {
        key: 'promote', title: 'Every batch promoted or graduated',
        status: pendingBatches.length ? 'pending' : 'done',
        detail: pendingBatches.length
          ? `${pendingBatches.length} batch(es) still to move: ${pendingBatches.map((b) => `${b.name} → ${b.expected}`).join('; ')}.`
          : 'All batches are where they should be for the new year.',
        link: '/unilms/org/students/bulk_promote',
      },
      {
        key: 'fees', title: `Fee structures for the ${toStart} intake`,
        status: programs.length && programs.every((p) => programsWithFees.has(p.id)) ? 'done' : 'pending',
        detail: programs.length
          ? `${programs.filter((p) => programsWithFees.has(p.id)).length} of ${programs.length} programs have fees for batch ${toStart}. Use "Copy fee structures" below.`
          : 'No active programs.',
        link: '/unilms/org/fees/matrix',
      },
      {
        key: 'intake', title: `First-year batches for ${to}`,
        status: programs.length && programs.every((p) => programsWithIntakeBatch.has(p.id)) ? 'done' : 'pending',
        detail: `${programs.filter((p) => programsWithIntakeBatch.has(p.id)).length} of ${programs.length} programs have a ${toStart} batch.`,
        link: '/unilms/org/academics/cohorts',
      },
      {
        key: 'activate', title: `${to} is the active and default year`,
        status: toYear && String(toYear.status).toLowerCase() === 'active' && general?.default_academic_year === to ? 'done' : 'pending',
        detail: !toYear ? `Create ${to} first.` : `Active: ${String(toYear.status).toLowerCase() === 'active' ? 'yes' : 'no'} · Default: ${general?.default_academic_year || 'not set'}.`,
        link: null,
      },
      {
        key: 'allocations', title: `Faculty allocations for ${to}`,
        status: sections.length && sections.every((s) => allocatedSections.has(s.id)) ? 'done' : 'pending',
        detail: `${sections.filter((s) => allocatedSections.has(s.id)).length} of ${sections.length} active sections have at least one allocation for ${to}.`,
        link: '/unilms/org/academics/allocations',
      },
    ];
    return { from, to, steps, batches };
  }

  /** Copy last intake's fee structures to the new intake batch, optionally with an increase. */
  async rolloverCopyFees(tenantId: string, dto: { from: string; to: string; increasePct?: number; preview?: boolean }, user?: any) {
    const fromStart = this.startYearOf(dto?.from);
    const toStart = this.startYearOf(dto?.to);
    if (!fromStart || !toStart || toStart !== fromStart + 1) throw new BadRequestException('The new year must be the year right after the one ending (e.g. 2026-2027 → 2027-2028).');
    const pct = Number(dto?.increasePct ?? 0);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new BadRequestException('Increase must be between 0 and 100%.');
    const factor = 1 + pct / 100;

    const source = await this.prisma.feeStructure.findMany({
      where: { tenantId, status: { equals: 'ACTIVE', mode: 'insensitive' }, batchLabel: { startsWith: `${fromStart}-` } },
      include: { heads: true, program: { select: { code: true } } },
    });
    const existing = await this.prisma.feeStructure.findMany({
      where: { tenantId, status: { equals: 'ACTIVE', mode: 'insensitive' }, batchLabel: { startsWith: `${toStart}-` } },
      select: { programId: true, semester: true },
    });
    const exists = new Set(existing.map((e) => `${e.programId}:${e.semester ?? ''}`));
    const plan = source
      .filter((s) => !exists.has(`${s.programId}:${s.semester ?? ''}`))
      .map((s) => {
        const [a, b] = String(s.batchLabel || '').split('-').map((x) => Number(x));
        const newLabel = Number.isFinite(a) && Number.isFinite(b) ? `${a + 1}-${b + 1}` : `${toStart}-${toStart + 4}`;
        const oldDash = String(s.batchLabel || '');
        return {
          source: s,
          programId: s.programId,
          program: s.program?.code || '—',
          semester: s.semester,
          batchLabel: newLabel,
          academicYear: this.shiftYearName(s.academicYear, 1),
          name: s.name
            .replace(oldDash, newLabel)
            .replace(oldDash.replace('-', '–'), newLabel.replace('-', '–')),
          totalAmount: Math.round(Number(s.totalAmount) * factor),
          heads: s.heads.map((h) => ({ name: h.name, amount: Math.round(Number(h.amount) * factor) })),
        };
      });

    const summary = plan.map((p) => ({ program: p.program, semester: p.semester, batch: p.batchLabel, academicYear: p.academicYear, totalAmount: p.totalAmount }));
    if (dto?.preview) return { preview: true, count: plan.length, alreadyThere: existing.length, rows: summary };
    if (plan.length === 0) return { preview: false, count: 0, rows: [] };

    await this.prisma.$transaction(
      plan.map((p) =>
        this.prisma.feeStructure.create({
          data: {
            tenantId,
            programId: p.programId,
            name: p.name,
            academicYear: p.academicYear,
            semester: p.semester,
            batchLabel: p.batchLabel,
            totalAmount: p.totalAmount,
            status: 'ACTIVE',
            heads: { create: p.heads.map((h) => ({ tenantId, name: h.name, amount: h.amount })) },
          },
        }),
      ),
    );
    await this.auditService?.log({
      tenantId,
      module: 'Fees & Finance',
      subModule: 'Fee Structures',
      action: 'CREATE',
      recordId: `rollover-${dto.to}`,
      recordLabel: `Year-end rollover: ${plan.length} fee structure(s) copied for batch ${toStart}${pct ? ` (+${pct}%)` : ''}`,
    });
    return { preview: false, count: plan.length, rows: summary };
  }

  /** Make the new year the active and the default academic year. */
  async rolloverActivate(tenantId: string, to: string) {
    const year = await this.prisma.academicYear.findFirst({ where: { tenantId, name: to } });
    if (!year) throw new NotFoundException(`Create the academic year ${to} first.`);
    await this.updateAcademicYear(tenantId, year.id, { status: 'active' });
    const key = `${tenantId}:org_general_settings`;
    const row = await this.prisma.platformSetting.findUnique({ where: { key } });
    const raw: any = row?.value && typeof row.value === 'object' ? row.value : {};
    const value = raw?.value && typeof raw.value === 'object'
      ? { ...raw, value: { ...raw.value, default_academic_year: to } }
      : { ...raw, default_academic_year: to };
    await this.prisma.platformSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Academic Years',
      action: 'UPDATE',
      recordId: year.id,
      recordLabel: `Year-end rollover: ${to} set as the active and default academic year`,
    });
    return { activated: to };
  }

  async deleteAcademicYear(tenantId: string, id: string) {
    const year = await this.prisma.academicYear.findFirst({ where: { id, tenantId } });
    if (!year) throw new NotFoundException(`Academic Year not found.`);
    await this.prisma.academicYear.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Academic Years',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Academic Year deleted: ${year.name}`,
      oldValue: year.name,
    });
    return { success: true, message: `Academic Year "${year.name}" deleted successfully.` };
  }

  // --- SEMESTERS ---
  async getSemesters(tenantId: string) {
    let sems = await this.prisma.semester.findMany({
      where: { tenantId },
      orderBy: { sequence: 'asc' },
    });
    if (sems.length === 0) {
      const defaultSems = Array.from({ length: 12 }, (_, i) => ({
        tenantId,
        sequence: i + 1,
        name: `Semester ${i + 1}`,
      }));
      await this.prisma.semester.createMany({
        data: defaultSems,
        skipDuplicates: true,
      });
      sems = await this.prisma.semester.findMany({
        where: { tenantId },
        orderBy: { sequence: 'asc' },
      });
    }
    return sems;
  }

  async createSemester(tenantId: string, dto: any) {
    const sequence = Number(dto.sequence || dto.semesterNumber || 1);
    const existing = await this.prisma.semester.findUnique({
      where: { tenantId_sequence: { tenantId, sequence } },
    });
    if (existing) {
      throw new ConflictException(`Semester with sequence ${sequence} already exists.`);
    }

    const created = await this.prisma.semester.create({
      data: {
        tenantId,
        sequence,
        name: dto.name || `Semester ${sequence}`,
        academicYearId: dto.academicYearId || null,
        startDate: dto.startDate ? new Date(dto.startDate) : null,
        endDate: dto.endDate ? new Date(dto.endDate) : null,
        status: 'active',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Semesters',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Semester: ${created.name} (Seq ${created.sequence})`,
    });
    return created;
  }

  async updateSemester(tenantId: string, id: string, dto: any) {
    const sem = await this.prisma.semester.findFirst({ where: { id, tenantId } });
    if (!sem) throw new NotFoundException(`Semester not found.`);
    const updated = await this.prisma.semester.update({
      where: { id },
      data: {
        name: dto.name || sem.name,
        sequence: dto.sequence !== undefined ? Number(dto.sequence) : sem.sequence,
        academicYearId: dto.academicYearId !== undefined ? (dto.academicYearId || null) : sem.academicYearId,
        startDate: dto.startDate !== undefined ? (dto.startDate ? new Date(dto.startDate) : null) : sem.startDate,
        endDate: dto.endDate !== undefined ? (dto.endDate ? new Date(dto.endDate) : null) : sem.endDate,
        status: dto.status || sem.status,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Semesters',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Semester: ${updated.name}`,
      before: sem,
      after: updated,
      fields: ['name', 'sequence', 'status'],
    });
    return updated;
  }

  async deleteSemester(tenantId: string, id: string) {
    const sem = await this.prisma.semester.findFirst({ where: { id, tenantId } });
    if (!sem) throw new NotFoundException(`Semester not found.`);
    await this.prisma.semester.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Semesters',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Semester deleted: ${sem.name}`,
      oldValue: sem.name,
    });
    return { success: true, message: `Semester "${sem.name}" deleted successfully.` };
  }

  // --- COHORTS & SECTIONS ---
  async getCohorts(tenantId: string) {
    return this.prisma.cohort.findMany({
      where: { tenantId },
      include: {
        program: {
          include: { department: true },
        },
        academicYear: true,
        regulation: true,
        sections: true,
        _count: {
          select: { studentProfiles: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async resolveCohortRegulationId(tenantId: string, requestedRegulationId?: string | null): Promise<string | null> {
    if (requestedRegulationId) {
      const reg = await this.prisma.regulation.findFirst({ where: { id: requestedRegulationId, tenantId } });
      if (!reg) throw new BadRequestException('Selected regulation does not belong to this institution.');
      return reg.id;
    }
    const activeRegs = await this.prisma.regulation.findMany({
      where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
      select: { id: true },
      take: 2,
    });
    if (activeRegs.length === 1) return activeRegs[0].id;
    if (activeRegs.length > 1) {
      throw new BadRequestException('Multiple curriculum regulations exist. Please select a regulation for this batch.');
    }
    return null;
  }

  async createCohort(tenantId: string, dto: any) {
    if (dto.programId && dto.academicYearId) {
      const existing = await this.prisma.cohort.findFirst({
        where: {
          tenantId,
          programId: dto.programId,
          academicYearId: dto.academicYearId,
        },
        include: { program: true },
      });
      if (existing) {
        throw new ConflictException(
          `A batch for ${existing.program?.name || 'this program'} already exists for the selected academic year ("${existing.name}"). To create more class divisions, please add sections (e.g. Section B, Section C) to this existing batch instead of creating a duplicate cohort with duplicate Section As.`,
        );
      }
    }

    if (dto.name) {
      const existingName = await this.prisma.cohort.findFirst({
        where: {
          tenantId,
          name: dto.name.trim(),
        },
      });
      if (existingName) {
        throw new ConflictException(`A batch named "${dto.name.trim()}" already exists. Please choose a unique batch name.`);
      }
    }

    const regulationId = await this.resolveCohortRegulationId(tenantId, dto.regulationId || null);
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['academicYear', dto.academicYearId, 'Academic year'], ['program', dto.programId, 'Program']]);
    const targetProgram = dto.programId
      ? await this.prisma.program.findFirst({ where: { id: dto.programId, tenantId }, select: { termType: true } })
      : null;
    const defaultTermName = (targetProgram as any)?.termType === 'ANNUAL' ? 'Year 1' : 'Semester 1';

    const cohort = await this.prisma.cohort.create({
      data: {
        tenantId,
        programId: dto.programId,
        academicYearId: dto.academicYearId || null,
        regulationId,
        name: dto.name,
        semesterName: dto.semesterName || defaultTermName,
        status: 'active',
        sections: {
          create: dto.sections?.map((s: any) => ({
            tenantId,
            name: s.name,
            maxStudents: s.maxStudents ? Number(s.maxStudents) : 60,
          })) || [
              {
                tenantId,
                name: 'Section A',
                maxStudents: 60,
              },
            ],
        },
      },
      include: { sections: true, program: true, regulation: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Cohorts',
      action: 'CREATE',
      recordId: cohort.id,
      recordLabel: `Cohort: ${cohort.name}`,
    });
    return cohort;
  }

  /**
   * "Create batch from previous batch": a new batch of the same program with the same sections,
   * the fee structure (only if the new batch has none), and — as a starting point — the subject
   * allocations and timetable the previous batch had in the same semester. The timetable is saved
   * as a draft in the Timetable Generator (reviewed, then published); teacher / room clashes with
   * batches already running are listed. Class teachers are copied only when asked.
   */
  async cloneCohortFromPrevious(
    tenantId: string,
    dto: {
      sourceCohortId: string;
      academicYearId: string;
      name: string;
      copyClassTeachers?: boolean;
      copyFeeStructure?: boolean;
      copyAllocations?: boolean;
      copyTimetable?: boolean;
      preview?: boolean;
    },
    user?: any,
  ) {
    if (!dto?.sourceCohortId) throw new BadRequestException('Choose the previous batch to copy from.');
    if (!dto?.academicYearId) throw new BadRequestException('Choose the academic year of the new batch.');
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('Enter a name for the new batch.');
    const copyFees = dto.copyFeeStructure !== false;
    const copyAllocs = dto.copyAllocations !== false;
    const copyTimetable = dto.copyTimetable !== false;
    const copyCT = Boolean(dto.copyClassTeachers);

    const source = await this.prisma.cohort.findFirst({
      where: { id: dto.sourceCohortId, tenantId },
      include: {
        program: { select: { id: true, code: true, name: true, termType: true, durationYears: true } },
        academicYear: { select: { name: true } },
        sections: { where: { status: { not: 'archived' } }, orderBy: { name: 'asc' } },
      },
    });
    if (!source) throw new NotFoundException('Previous batch not found.');
    const year = await this.prisma.academicYear.findFirst({ where: { id: dto.academicYearId, tenantId } });
    if (!year) throw new NotFoundException('Academic year not found.');
    const nameTaken = await this.prisma.cohort.findFirst({ where: { tenantId, name } });
    if (nameTaken) throw new ConflictException(`A batch named "${name}" already exists.`);
    const sameYear = await this.prisma.cohort.findFirst({ where: { tenantId, programId: source.programId, academicYearId: year.id } });
    if (sameYear) {
      throw new ConflictException(`${source.program?.name || 'This program'} already has a batch for ${year.name} ("${sameYear.name}"). Add sections to it instead.`);
    }

    const isAnnual = String(source.program?.termType || '').toUpperCase() === 'ANNUAL';
    const termName = isAnnual ? 'Year 1' : 'Semester 1';
    const targetTerm = 1;
    const sourceStart = this.startYearOf(source.academicYear?.name) ?? this.startYearOf(source.name);
    const newStart = this.startYearOf(year.name);
    const yearShift = sourceStart && newStart ? newStart - sourceStart : 1;
    const durationYears = Number(source.program?.durationYears || 4);
    const warnings: string[] = [];

    // ---- what would be copied
    const sourceSectionIds = source.sections.map((x) => x.id);
    const sourceSectionName = new Map(source.sections.map((x) => [x.id, x.name]));

    const firstTermSubjects = await this.prisma.subject.findMany({
      where: { tenantId, programId: source.programId, semester: targetTerm, ...(source.regulationId ? { regulationId: source.regulationId } : {}) },
      select: { id: true },
    });
    const firstTermSubjectIds = new Set(firstTermSubjects.map((x) => x.id));

    const allocRows = copyAllocs && sourceSectionIds.length
      ? (await this.prisma.facultySubjectAllocation.findMany({
          where: { tenantId, sectionId: { in: sourceSectionIds } },
          orderBy: { createdAt: 'desc' },
        })).filter((a) => firstTermSubjectIds.has(a.subjectId))
      : [];
    // Latest year's allocation per (section, subject)
    const allocLatest = new Map<string, (typeof allocRows)[number]>();
    for (const a of allocRows) {
      const k = `${a.sectionId}:${a.subjectId}`;
      const prev = allocLatest.get(k);
      if (!prev || String(a.academicYear) > String(prev.academicYear)) allocLatest.set(k, a);
    }

    const slotRows = copyTimetable && sourceSectionIds.length
      ? await this.prisma.timetableSlot.findMany({
          where: { tenantId, sectionId: { in: sourceSectionIds }, OR: [{ semester: targetTerm }, { semester: null, subjectId: { in: Array.from(firstTermSubjectIds) } }] },
        })
      : [];
    // Use the most recent year of that semester's timetable only.
    const latestSlotYear = slotRows.reduce((y, x) => (String(x.academicYear || '') > y ? String(x.academicYear || '') : y), '');
    const slots = slotRows.filter((x) => String(x.academicYear || '') === latestSlotYear);
    if (copyTimetable && slots.length === 0) warnings.push(`No ${termName} timetable was found for ${source.name}; build the timetable for the new batch from scratch.`);
    if (copyAllocs && allocLatest.size === 0) warnings.push(`No ${termName} subject allocations were found for ${source.name}.`);

    let feePlan: any[] = [];
    if (copyFees && sourceStart && newStart) {
      const [srcFees, existingFees] = await Promise.all([
        this.prisma.feeStructure.findMany({
          where: { tenantId, programId: source.programId, status: { equals: 'ACTIVE', mode: 'insensitive' }, batchLabel: { startsWith: `${sourceStart}-` } },
          include: { heads: true },
        }),
        this.prisma.feeStructure.findMany({
          where: { tenantId, programId: source.programId, status: { equals: 'ACTIVE', mode: 'insensitive' }, batchLabel: { startsWith: `${newStart}-` } },
          select: { semester: true },
        }),
      ]);
      const have = new Set(existingFees.map((f) => String(f.semester ?? '')));
      const newLabel = `${newStart}-${newStart + durationYears}`;
      feePlan = srcFees
        .filter((f) => !have.has(String(f.semester ?? '')))
        .map((f) => ({
          name: String(f.name).replace(String(f.batchLabel || ''), newLabel),
          academicYear: this.shiftYearName(f.academicYear, yearShift),
          semester: f.semester,
          batchLabel: newLabel,
          totalAmount: Number(f.totalAmount),
          heads: f.heads.map((h) => ({ name: h.name, amount: Number(h.amount) })),
        }));
      if (srcFees.length === 0) warnings.push(`${source.name} has no fee structure to copy; set fees in Fees → Fee Matrix.`);
      else if (feePlan.length === 0) warnings.push(`Fees for batch ${newStart} already exist, so they were not copied.`);
    }

    // Teacher / room clashes of the copied timetable against batches already running.
    const live = slots.length
      ? await this.prisma.timetableSlot.findMany({
          where: { tenantId, archivedAt: null, sectionId: { notIn: sourceSectionIds } },
          select: { day: true, periodId: true, staffId: true, room: true },
        })
      : [];
    const staffBusy = new Set(live.filter((x) => x.staffId).map((x) => `${x.staffId}:${x.day}:${x.periodId}`));
    const roomBusy = new Set(live.filter((x) => x.room).map((x) => `${x.room}:${x.day}:${x.periodId}`));
    const clashes: Array<{ reason: string }> = [];
    for (const sl of slots) {
      if (sl.staffId && staffBusy.has(`${sl.staffId}:${sl.day}:${sl.periodId}`)) clashes.push({ reason: `Teacher clash: ${sl.day}, section ${sourceSectionName.get(sl.sectionId || '') || ''} (teacher already busy in a running batch)` });
      if (sl.room && roomBusy.has(`${sl.room}:${sl.day}:${sl.periodId}`)) clashes.push({ reason: `Room clash: ${sl.room} on ${sl.day}` });
    }
    if (copyCT) warnings.push('Class teachers were copied: the same teacher may now be class teacher of two batches. Check Sections → Class teacher.');

    const summary = {
      source: source.name,
      newBatch: name,
      academicYear: year.name,
      term: termName,
      sections: source.sections.map((x) => x.name),
      allocations: allocLatest.size,
      timetableSlots: slots.length,
      feeStructures: feePlan.length,
      classTeachers: copyCT,
      clashes: clashes.length,
      clashList: clashes.slice(0, 50).map((c) => c.reason),
      warnings,
    };
    if (dto.preview) return { preview: true, ...summary };
    if (source.sections.length === 0) throw new BadRequestException(`${source.name} has no sections to copy.`);

    // ---- create
    const userId = user?.id || user?.userId || user?.sub || null;
    const created = await this.prisma.$transaction(async (tx) => {
      const cohort = await tx.cohort.create({
        data: {
          tenantId,
          programId: source.programId,
          academicYearId: year.id,
          regulationId: source.regulationId,
          name,
          semesterName: termName,
          status: 'active',
        },
      });
      const sectionMap = new Map<string, string>();
      for (const sec of source.sections) {
        const ns = await tx.section.create({
          data: { tenantId, cohortId: cohort.id, name: sec.name, maxStudents: sec.maxStudents, status: 'active' },
        });
        sectionMap.set(sec.id, ns.id);
      }
      let allocCount = 0;
      for (const a of allocLatest.values()) {
        const newSectionId = a.sectionId ? sectionMap.get(a.sectionId) : null;
        if (!newSectionId) continue;
        await tx.facultySubjectAllocation.create({
          data: {
            tenantId,
            staffId: a.staffId,
            subjectId: a.subjectId,
            cohortId: cohort.id,
            sectionId: newSectionId,
            semesterId: a.semesterId,
            cohortName: `${name} • ${source.sections.find((x) => x.id === a.sectionId)?.name || ''}`.trim(),
            semesterName: termName,
            academicYear: year.name,
            isClassTeacher: false,
            status: 'ACTIVE',
          },
        });
        allocCount++;
      }
      let runId: string | null = null;
      if (slots.length) {
        const run = await tx.timetableGenerationRun.create({
          data: {
            tenantId,
            scope: { sectionIds: Array.from(sectionMap.values()), cohortId: cohort.id, source: 'COPY_FROM_BATCH', sourceCohortId: source.id },
            status: 'DONE',
            startedAt: new Date(),
            finishedAt: new Date(),
            score: clashes.length,
            unplaced: clashes,
            createdBy: userId,
          },
        });
        runId = run.id;
        await tx.timetableDraftSlot.createMany({
          data: slots
            .filter((sl) => sl.sectionId && sectionMap.has(sl.sectionId))
            .map((sl) => ({
              runId: run.id,
              day: sl.day,
              periodId: sl.periodId,
              cohortId: cohort.id,
              sectionId: sectionMap.get(sl.sectionId!)!,
              subjectId: sl.subjectId,
              staffId: sl.staffId,
              room: sl.room,
            })),
        });
      }
      for (const f of feePlan) {
        await tx.feeStructure.create({
          data: {
            tenantId,
            programId: source.programId,
            name: f.name,
            academicYear: f.academicYear,
            semester: f.semester,
            batchLabel: f.batchLabel,
            totalAmount: f.totalAmount,
            status: 'ACTIVE',
            heads: { create: f.heads.map((h: any) => ({ tenantId, name: h.name, amount: h.amount })) },
          },
        });
      }
      if (copyCT) {
        const cts = await tx.sectionClassTeacher.findMany({ where: { tenantId, sectionId: { in: sourceSectionIds }, toDate: null } });
        for (const ct of cts) {
          const ns = sectionMap.get(ct.sectionId);
          if (ns) await tx.sectionClassTeacher.create({ data: { tenantId, sectionId: ns, staffId: ct.staffId, assignedBy: 'Copied from previous batch' } });
        }
      }
      return { cohort, allocCount, runId };
    });

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Cohorts',
      action: 'CREATE',
      recordId: created.cohort.id,
      recordLabel: `Batch ${name} created from ${source.name} (${source.sections.length} section(s), ${created.allocCount} allocation(s), ${slots.length} timetable slot(s) as draft, ${feePlan.length} fee structure(s))`,
    });
    return { preview: false, cohortId: created.cohort.id, timetableRunId: created.runId, ...summary, allocations: created.allocCount };
  }

  async updateCohort(tenantId: string, id: string, dto: any) {
    const cohort = await this.prisma.cohort.findFirst({ where: { id, tenantId } });
    if (!cohort) throw new NotFoundException(`Cohort not found.`);
    let regulationId = cohort.regulationId;
    if (dto.regulationId !== undefined) {
      regulationId = dto.regulationId
        ? await this.resolveCohortRegulationId(tenantId, dto.regulationId)
        : null;
    }
    if (dto.semesterName !== undefined && dto.semesterName !== cohort.semesterName) {
      const stuCount = await this.prisma.studentProfile.count({ where: { tenantId, cohortId: id } });
      if (stuCount > 0) {
        throw new BadRequestException('Cannot change Current Semester manually while this batch has students. Use Academics → Semester Promotion.');
      }
    }
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['academicYear', dto.academicYearId !== undefined ? dto.academicYearId : cohort.academicYearId, 'Academic year'], ['program', dto.programId !== undefined ? dto.programId : cohort.programId, 'Program']]);
    const updated = await this.prisma.cohort.update({
      where: { id },
      data: {
        name: dto.name !== undefined ? dto.name : cohort.name,
        programId: dto.programId !== undefined ? dto.programId : cohort.programId,
        academicYearId: dto.academicYearId !== undefined ? dto.academicYearId : cohort.academicYearId,
        regulationId,
        semesterName: dto.semesterName !== undefined ? dto.semesterName : cohort.semesterName,
        status: dto.status !== undefined ? dto.status : cohort.status,
      },
      include: { sections: true, program: true, academicYear: true, regulation: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Cohorts',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Cohort: ${updated.name}`,
      before: cohort,
      after: updated,
      fields: ['name', 'programId', 'academicYearId', 'semesterName', 'status'],
    });
    return updated;
  }

  async deleteCohort(tenantId: string, id: string) {
    const cohort = await this.prisma.cohort.findFirst({ where: { id, tenantId } });
    if (!cohort) throw new NotFoundException(`Cohort not found.`);
    await this.prisma.cohort.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Cohorts',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Cohort deleted: ${cohort.name}`,
      oldValue: cohort.name,
    });
    return { success: true, message: `Cohort "${cohort.name}" deleted successfully.` };
  }

  // --- SECTIONS ---
  async getSections(tenantId: string) {
    const [sections, studentCounts] = await Promise.all([
      this.prisma.section.findMany({
        where: { tenantId },
        include: {
          cohort: {
            include: {
              program: {
                include: { department: true },
              },
            },
          },
          classTeachers: {
            where: { toDate: null },
            include: { staff: { select: { id: true, firstName: true, lastName: true, email: true } } },
          },
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.studentProfile.groupBy({
        by: ['sectionId'],
        where: { tenantId, sectionId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const countMap = new Map(studentCounts.map((c) => [c.sectionId, c._count._all]));
    return sections.map((s: any) => {
      const openCt = Array.isArray(s.classTeachers) ? s.classTeachers[0] : null;
      return {
        ...s,
        classTeacher: openCt?.staff
          ? {
              staffId: openCt.staff.id,
              name: `${openCt.staff.firstName || ''} ${openCt.staff.lastName || ''}`.trim(),
              email: openCt.staff.email || null,
            }
          : null,
        _count: { students: countMap.get(s.id) || 0 },
      };
    });
  }

  async getSectionClassTeacher(tenantId: string, sectionId: string) {
    const sec = await this.prisma.section.findFirst({ where: { id: sectionId, tenantId }, select: { id: true } });
    if (!sec) throw new NotFoundException('Section not found.');
    const open = await this.prisma.sectionClassTeacher.findFirst({
      where: { tenantId, sectionId, toDate: null },
      include: { staff: { select: { id: true, firstName: true, lastName: true, email: true } } },
    });
    return open
      ? {
          id: open.id,
          sectionId: open.sectionId,
          staffId: open.staffId,
          name: `${open.staff.firstName || ''} ${open.staff.lastName || ''}`.trim(),
          email: open.staff.email || null,
          fromDate: open.fromDate,
        }
      : null;
  }

  async setSectionClassTeacher(
    tenantId: string,
    sectionId: string,
    staffId: string,
    replace = false,
    assignedBy?: string,
  ) {
    if (!staffId) throw new BadRequestException('staffId is required.');
    await assertSameTenant(this.prisma, tenantId, [
      ['section', sectionId, 'Section'],
      ['staffProfile', staffId, 'Staff member'],
    ]);

    const open = await this.prisma.sectionClassTeacher.findFirst({
      where: { tenantId, sectionId, toDate: null },
      include: {
        staff: { select: { id: true, firstName: true, lastName: true } },
        section: { include: { cohort: { select: { name: true } } } },
      },
    });

    if (open && open.staffId === staffId) {
      return {
        sectionId,
        staffId,
        name: `${open.staff.firstName || ''} ${open.staff.lastName || ''}`.trim(),
      };
    }

    if (open && !replace) {
      const currentName = `${open.staff.firstName || ''} ${open.staff.lastName || ''}`.trim() || 'another teacher';
      const secLabel = `${open.section?.cohort?.name || ''} ${open.section?.name || ''}`.trim();
      throw new ConflictException({
        message: `${currentName} is already the class teacher of ${secLabel}.`,
        currentTeacherName: currentName,
        currentStaffId: open.staffId,
        sectionLabel: secLabel,
      });
    }

    const created = await this.prisma.$transaction(async (tx) => {
      if (open) {
        await tx.sectionClassTeacher.update({
          where: { id: open.id },
          data: { toDate: new Date() },
        });
      }
      return tx.sectionClassTeacher.create({
        data: {
          tenantId,
          sectionId,
          staffId,
          assignedBy: assignedBy || 'Admin',
        },
        include: { staff: { select: { id: true, firstName: true, lastName: true, email: true } } },
      });
    });

    const newName = `${created.staff.firstName || ''} ${created.staff.lastName || ''}`.trim();
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Class Teachers',
      action: open ? 'UPDATE' : 'CREATE',
      recordId: sectionId,
      recordLabel: `Class teacher assigned: ${newName}`,
      oldValue: open ? `${open.staff.firstName} ${open.staff.lastName || ''}`.trim() : null,
      newValue: newName,
    });

    return {
      id: created.id,
      sectionId: created.sectionId,
      staffId: created.staffId,
      name: newName,
      email: created.staff.email || null,
      fromDate: created.fromDate,
    };
  }

  async removeSectionClassTeacher(tenantId: string, sectionId: string) {
    const open = await this.prisma.sectionClassTeacher.findFirst({
      where: { tenantId, sectionId, toDate: null },
    });
    if (!open) return { success: true, removed: false };
    await this.prisma.sectionClassTeacher.update({
      where: { id: open.id },
      data: { toDate: new Date() },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Class Teachers',
      action: 'DELETE',
      recordId: sectionId,
      recordLabel: `Class teacher removed from section ${sectionId}`,
      oldValue: open.staffId,
    });
    return { success: true, removed: true };
  }

  async createSection(tenantId: string, dto: any) {
    let cohortId = dto.cohortId;

    if (cohortId) {
      const validCohort = await this.prisma.cohort.findFirst({ where: { id: cohortId, tenantId } });
      if (!validCohort) throw new BadRequestException('Selected cohort does not belong to this institution.');
    }

    if (dto.programId && !cohortId) {
      let cohort = await this.prisma.cohort.findFirst({
        where: { tenantId, programId: dto.programId },
        orderBy: { createdAt: 'desc' },
      });
      if (!cohort) {
        const prog = await this.prisma.program.findFirst({ where: { id: dto.programId, tenantId } });
        if (!prog) throw new NotFoundException('Program not found in your institution.');
        cohort = await this.prisma.cohort.create({
          data: {
            tenantId,
            programId: dto.programId,
            name: `${prog?.code || 'PROGRAM'} Central Roster`,
            status: 'active',
          },
        });
      }
      cohortId = cohort.id;
    }

    if (!cohortId) {
      const firstCohort = await this.prisma.cohort.findFirst({ where: { tenantId } });
      if (firstCohort) {
        cohortId = firstCohort.id;
      } else {
        const prog = await this.prisma.program.findFirst({ where: { tenantId } });
        if (prog) {
          const newCohort = await this.prisma.cohort.create({
            data: {
              tenantId,
              programId: prog.id,
              name: `${prog.code} Central Roster`,
            },
          });
          cohortId = newCohort.id;
        }
      }
    }

    if (!cohortId) {
      throw new ConflictException('A Cohort must exist before creating Sections. Please create a Cohort first.');
    }

    const sectionName = (dto.name || '').trim();
    if (!sectionName) {
      throw new ConflictException('Section name cannot be empty.');
    }

    // Check for duplicate section name within the same cohort
    // S11: "A" and "Section A" are the same section.
    const normSection = (n: string) => String(n || '').trim().toLowerCase().replace(/^section\s+/, '');
    const siblingSections = await this.prisma.section.findMany({ where: { tenantId, cohortId }, select: { name: true } });
    const existingSection = siblingSections.find((x) => normSection(x.name) === normSection(sectionName));
    if (existingSection) {
      throw new ConflictException(`A section named "${sectionName}" already exists for this Cohort.`);
    }

    const created = await this.prisma.section.create({
      data: {
        tenantId,
        cohortId,
        name: sectionName,
        maxStudents: dto.maxStudents ? Number(dto.maxStudents) : (dto.capacity ? Number(dto.capacity) : 60),
        status: 'active',
      },
      include: {
        cohort: {
          include: {
            program: true,
          },
        },
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Sections',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Section: ${created.name} (${created.cohort?.name || cohortId})`,
    });
    return created;
  }

  async updateSection(tenantId: string, id: string, dto: any) {
    const sec = await this.prisma.section.findFirst({ where: { id, tenantId } });
    if (!sec) throw new NotFoundException(`Section not found.`);

    const targetCohortId = dto.cohortId || sec.cohortId;
    if (dto.cohortId && dto.cohortId !== sec.cohortId) {
      const validCohort = await this.prisma.cohort.findFirst({ where: { id: dto.cohortId, tenantId } });
      if (!validCohort) throw new BadRequestException('Target cohort does not belong to this institution.');
    }
    const sectionName = (dto.name !== undefined ? dto.name : sec.name).trim();

    if (sectionName) {
      // S11: "A" and "Section A" are the same section.
      const normSection = (n: string) => String(n || '').trim().toLowerCase().replace(/^section\s+/, '');
      const siblingSections = await this.prisma.section.findMany({
        where: { tenantId, cohortId: targetCohortId, id: { not: id } },
        select: { name: true },
      });
      const duplicate = siblingSections.find((x) => normSection(x.name) === normSection(sectionName));
      if (duplicate) {
        throw new ConflictException(`A section named "${sectionName}" already exists for this Cohort.`);
      }
    }

    const updated = await this.prisma.section.update({
      where: { id },
      data: {
        cohortId: targetCohortId,
        name: sectionName || sec.name,
        maxStudents: dto.maxStudents ? Number(dto.maxStudents) : (dto.capacity ? Number(dto.capacity) : sec.maxStudents),
        status: dto.status || sec.status,
      },
      include: { cohort: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Sections',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Section: ${updated.name}`,
      before: sec,
      after: updated,
      fields: ['cohortId', 'name', 'maxStudents', 'status'],
    });
    return updated;
  }

  async deleteSection(tenantId: string, id: string) {
    const sec = await this.prisma.section.findFirst({ where: { id, tenantId } });
    if (!sec) throw new NotFoundException(`Section not found.`);
    await this.prisma.section.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Sections',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Section deleted: ${sec.name}`,
      oldValue: sec.name,
    });
    return { success: true, message: `Section "${sec.name}" deleted successfully.` };
  }

  // --- SUBJECTS ---
  async getSubjects(tenantId: string) {
    const subs = await this.prisma.subject.findMany({
      where: { tenantId },
      include: {
        department: true,
        program: true,
        regulation: true,
      },
      orderBy: [{ semester: 'asc' }, { code: 'asc' }],
    });

    const settingKey = `subject_adv_${tenantId}`;
    let advMap: Record<string, any> = {};
    try {
      const existingSetting = await this.prisma.platformSetting.findUnique({ where: { key: settingKey } });
      if (existingSetting && typeof existingSetting.value === 'object' && existingSetting.value !== null) {
        advMap = existingSetting.value as Record<string, any>;
      }
    } catch {}

    return subs.map((s) => {
      const adv = advMap[s.id] || {};
      return {
        ...s,
        units: adv.units !== undefined ? adv.units : 5,
        outcomes: adv.outcomes !== undefined ? adv.outcomes : 6,
        internalMax: adv.internalMax !== undefined ? adv.internalMax : 40,
        internalPass: adv.internalPass !== undefined ? adv.internalPass : 16,
        externalMax: adv.externalMax !== undefined ? adv.externalMax : 60,
        externalPass: adv.externalPass !== undefined ? adv.externalPass : 24,
      };
    });
  }

  async createSubject(tenantId: string, dto: any) {
    const code = (dto.code || '').toUpperCase().trim();
    if (!code) throw new BadRequestException('Subject code is required.');

    const programId: string = dto.programId || '';
    const regulationId: string = dto.regulationId || '';
    if (!programId) {
      throw new BadRequestException('Program is required when creating a subject.');
    }
    if (!regulationId) {
      throw new BadRequestException('Academic regulation is required when creating a subject.');
    }

    const prog = await this.prisma.program.findFirst({ where: { id: programId, tenantId } });
    if (!prog) throw new BadRequestException('Selected program does not belong to this institution.');

    if (dto.departmentId && dto.departmentId !== prog.departmentId) {
      throw new BadRequestException('Selected department does not match the selected program.');
    }
    const departmentId = prog.departmentId;

    const reg = await this.prisma.regulation.findFirst({ where: { id: regulationId, tenantId } });
    if (!reg) throw new BadRequestException('Selected regulation does not belong to this institution.');

    const semester = dto.semester !== undefined && dto.semester !== null && dto.semester !== ''
      ? Number(dto.semester)
      : 1;
    const configuredSemesters = await this.prisma.semester.findMany({
      where: { tenantId },
      select: { sequence: true },
    });
    const maxAllowedSem = (prog as any).totalSemesters
      ? Number((prog as any).totalSemesters)
      : Math.max(12, ...configuredSemesters.map((s) => s.sequence || 0));
    if (!Number.isInteger(semester) || semester < 1 || semester > maxAllowedSem) {
      throw new BadRequestException(`Semester must be an integer between 1 and ${maxAllowedSem}.`);
    }

    const existing = await this.prisma.subject.findFirst({
      where: {
        tenantId,
        programId,
        regulationId,
        code,
      },
    });
    if (existing) {
      throw new ConflictException(`Subject with code "${code}" already exists for this program and regulation.`);
    }

    const created = await this.prisma.subject.create({
      data: {
        tenantId,
        departmentId,
        programId,
        regulationId,
        semester,
        code,
        name: dto.name,
        shortName: dto.shortName || null,
        credits: dto.credits ? Number(dto.credits) : 3.0,
        type: dto.type || 'Theory',
        sessions: dto.sessions ? Number(dto.sessions) : 45,
        status: 'active',
      },
      include: { department: true, program: true, regulation: true },
    });

    // Save advanced syllabus settings
    if (dto.units !== undefined || dto.outcomes !== undefined || dto.internalMax !== undefined) {
      const settingKey = `subject_adv_${tenantId}`;
      let advMap: Record<string, any> = {};
      try {
        const existingSetting = await this.prisma.platformSetting.findUnique({ where: { key: settingKey } });
        if (existingSetting && typeof existingSetting.value === 'object' && existingSetting.value !== null) {
          advMap = existingSetting.value as Record<string, any>;
        }
      } catch {}

      advMap[created.id] = {
        units: dto.units !== undefined ? Number(dto.units) : 5,
        outcomes: dto.outcomes !== undefined ? Number(dto.outcomes) : 6,
        internalMax: dto.internalMax !== undefined ? Number(dto.internalMax) : 40,
        internalPass: dto.internalPass !== undefined ? Number(dto.internalPass) : 16,
        externalMax: dto.externalMax !== undefined ? Number(dto.externalMax) : 60,
        externalPass: dto.externalPass !== undefined ? Number(dto.externalPass) : 24,
      };

      await this.prisma.platformSetting.upsert({
        where: { key: settingKey },
        create: { key: settingKey, value: advMap },
        update: { value: advMap },
      });
    }

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Subjects',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Subject: ${created.code} - ${created.name}`,
    });

    return created;
  }

  async updateSubject(tenantId: string, id: string, dto: any) {
    const sub = await this.prisma.subject.findFirst({ where: { id, tenantId } });
    if (!sub) throw new NotFoundException(`Subject not found.`);

    // Persist advanced syllabus & marks settings into platform setting store
    const settingKey = `subject_adv_${tenantId}`;
    let advMap: Record<string, any> = {};
    try {
      const existingSetting = await this.prisma.platformSetting.findUnique({ where: { key: settingKey } });
      if (existingSetting && typeof existingSetting.value === 'object' && existingSetting.value !== null) {
        advMap = existingSetting.value as Record<string, any>;
      }
    } catch {}

    advMap[id] = {
      units: dto.units !== undefined ? Number(dto.units) : (advMap[id]?.units ?? 5),
      outcomes: dto.outcomes !== undefined ? Number(dto.outcomes) : (advMap[id]?.outcomes ?? 6),
      internalMax: dto.internalMax !== undefined ? Number(dto.internalMax) : (advMap[id]?.internalMax ?? 40),
      internalPass: dto.internalPass !== undefined ? Number(dto.internalPass) : (advMap[id]?.internalPass ?? 16),
      externalMax: dto.externalMax !== undefined ? Number(dto.externalMax) : (advMap[id]?.externalMax ?? 60),
      externalPass: dto.externalPass !== undefined ? Number(dto.externalPass) : (advMap[id]?.externalPass ?? 24),
    };

    await this.prisma.platformSetting.upsert({
      where: { key: settingKey },
      create: { key: settingKey, value: advMap },
      update: { value: advMap },
    });

    const nextProgramId = dto.programId !== undefined ? dto.programId : sub.programId;
    const nextRegulationId = dto.regulationId !== undefined ? dto.regulationId : sub.regulationId;
    const nextSemester = dto.semester !== undefined && dto.semester !== null && dto.semester !== '' ? Number(dto.semester) : (sub.semester || 1);
    const nextCode = dto.code ? dto.code.toUpperCase().trim() : sub.code;

    if (!nextProgramId) {
      throw new BadRequestException('Program is required for a subject.');
    }
    if (!nextRegulationId) {
      throw new BadRequestException('Academic regulation is required for a subject.');
    }

    const prog = await this.prisma.program.findFirst({ where: { id: nextProgramId, tenantId } });
    if (!prog) throw new BadRequestException('Selected program does not belong to this institution.');

    if (dto.departmentId && dto.departmentId !== prog.departmentId) {
      throw new BadRequestException('Selected department does not match the selected program.');
    }
    const nextDepartmentId = prog.departmentId;

    const reg = await this.prisma.regulation.findFirst({ where: { id: nextRegulationId, tenantId } });
    if (!reg) throw new BadRequestException('Selected regulation does not belong to this institution.');

    const configuredSemesters = await this.prisma.semester.findMany({
      where: { tenantId },
      select: { sequence: true },
    });
    const maxAllowedSem = (prog as any).totalSemesters
      ? Number((prog as any).totalSemesters)
      : Math.max(12, ...configuredSemesters.map((s) => s.sequence || 0));
    if (!Number.isInteger(nextSemester) || nextSemester < 1 || nextSemester > maxAllowedSem) {
      throw new BadRequestException(`Semester must be an integer between 1 and ${maxAllowedSem}.`);
    }

    const dup = await this.prisma.subject.findFirst({
      where: {
        tenantId,
        programId: nextProgramId,
        regulationId: nextRegulationId,
        code: nextCode,
        id: { not: id },
      },
    });
    if (dup) {
      throw new ConflictException(`Subject with code "${nextCode}" already exists for this program and regulation.`);
    }

    const updated = await this.prisma.subject.update({
      where: { id },
      data: {
        departmentId: nextDepartmentId,
        programId: nextProgramId,
        regulationId: nextRegulationId,
        semester: nextSemester,
        code: nextCode,
        name: dto.name || sub.name,
        shortName: dto.shortName !== undefined ? dto.shortName : sub.shortName,
        credits: dto.credits ? Number(dto.credits) : sub.credits,
        type: dto.type || sub.type,
        sessions: dto.sessions !== undefined ? Number(dto.sessions) : sub.sessions,
      },
      include: { department: true, program: true, regulation: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Subjects',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Subject: ${updated.code} - ${updated.name}`,
      before: sub,
      after: updated,
      fields: ['departmentId', 'programId', 'regulationId', 'semester', 'code', 'name', 'shortName', 'credits', 'type', 'sessions'],
    });
    return updated;
  }

  async deleteSubject(tenantId: string, id: string) {
    const sub = await this.prisma.subject.findFirst({ where: { id, tenantId } });
    if (!sub) throw new NotFoundException(`Subject not found.`);
    await this.prisma.subject.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Subjects',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Subject deleted: ${sub.code} - ${sub.name}`,
      oldValue: sub.name,
    });
    return { success: true, message: `Subject "${sub.name}" deleted successfully.` };
  }

  // --- ACCESS GROUPS (RBAC) ---
  async getAccessGroups(tenantId: string) {
    await seedStandardAccessGroups(this.prisma, tenantId);
    const groups = await this.prisma.accessGroup.findMany({
      where: { tenantId },
      orderBy: [{ isSystem: 'desc' }, { createdAt: 'asc' }],
      include: { _count: { select: { members: true } } },
    });
    return groups.map((g) => this.presentAccessGroup(g));
  }

  private presentAccessGroup(g: any) {
    const perms = g.isAdminGroup ? [] : sanitizePermissions(g.permissions);
    return {
      id: g.id,
      tenantId: g.tenantId,
      name: g.name,
      description: g.description || '',
      permissions: perms,
      permissionsCount: g.isAdminGroup ? ALL_PERMISSION_IDS.length : perms.length,
      usersCount: g._count?.members ?? 0,
      isSystem: Boolean(g.isSystem),
      isAdminGroup: Boolean(g.isAdminGroup),
      createdBy: g.createdBy || 'System',
      createdAt: g.createdAt,
      updatedAt: g.updatedAt,
    };
  }

  /**
   * Rules for anyone who is not an institution administrator (holders of "Create and edit
   * access groups"): they may not touch the admin group or a group they belong to, and may
   * not hand out user-management or access-group rights.
   */
  private async assertCanEditAccessGroup(tenantId: string, actor: any, group: { id?: string; isAdminGroup?: boolean } | null, permissions: string[]) {
    const role = String(actor?.role || '').toUpperCase();
    if (role === 'SUPER_ADMIN' || actor?.isOrgAdmin) return;
    if (group?.isAdminGroup) {
      throw new ForbiddenException('Only an institution administrator can change the administrator group.');
    }
    if (permissions.some((p) => p === 'sys_users' || p === 'sys_access_groups')) {
      throw new ForbiddenException('Only an institution administrator can give user-management or access-group rights.');
    }
    const actorId = actor?.userId || actor?.id;
    if (group?.id && actorId) {
      const member = await this.prisma.userAccessGroup.findFirst({ where: { tenantId, groupId: group.id, userId: actorId } });
      if (member) throw new ForbiddenException('You cannot change an access group you belong to.');
    }
  }

  async createAccessGroup(tenantId: string, dto: any, actor?: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('Group name is required.');
    if (name.length > 255) throw new BadRequestException('Group name is too long.');
    const permissions = sanitizePermissions(dto?.permissions);
    await this.assertCanEditAccessGroup(tenantId, actor, null, permissions);
    const clash = await this.prisma.accessGroup.findFirst({ where: { tenantId, name: { equals: name, mode: 'insensitive' } } });
    if (clash) throw new ConflictException(`An access group named "${clash.name}" already exists.`);

    const created = await this.prisma.accessGroup.create({
      data: {
        tenantId,
        name,
        description: String(dto?.description || '').trim(),
        permissions,
        permissionsCount: permissions.length,
        isSystem: false,
        isAdminGroup: false,
        createdBy: actor?.name || actor?.email || 'Institution Admin',
      },
      include: { _count: { select: { members: true } } },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Access Groups',
      subModule: 'RBAC Roles',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Access Group: ${created.name}`,
      fieldChanged: 'Permissions',
      newValue: permissions.join(', ') || 'None',
    });
    return this.presentAccessGroup(created);
  }

  async updateAccessGroup(tenantId: string, id: string, dto: any, actor?: any) {
    const existing = await this.prisma.accessGroup.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Access group not found');
    const permissions = dto?.permissions !== undefined ? sanitizePermissions(dto.permissions) : sanitizePermissions(existing.permissions);
    await this.assertCanEditAccessGroup(tenantId, actor, existing, dto?.permissions !== undefined ? permissions : []);

    let name = existing.name;
    if (dto?.name !== undefined && String(dto.name).trim() !== existing.name) {
      if (existing.isSystem) throw new BadRequestException('Standard access groups keep their names. Create a new group to use a different name.');
      name = String(dto.name).trim();
      if (!name) throw new BadRequestException('Group name is required.');
      const clash = await this.prisma.accessGroup.findFirst({
        where: { tenantId, name: { equals: name, mode: 'insensitive' }, NOT: { id } },
      });
      if (clash) throw new ConflictException(`An access group named "${clash.name}" already exists.`);
    }

    const updated = await this.prisma.accessGroup.update({
      where: { id },
      data: {
        name,
        description: dto?.description !== undefined ? String(dto.description || '').trim() : existing.description,
        permissions: existing.isAdminGroup ? [] : permissions,
        permissionsCount: existing.isAdminGroup ? 0 : permissions.length,
      },
      include: { _count: { select: { members: true } } },
    });
    this.access.invalidateTenant(tenantId);

    const before = sanitizePermissions(existing.permissions);
    const added = permissions.filter((p) => !before.includes(p));
    const removed = before.filter((p) => !permissions.includes(p));
    await this.auditService?.log({
      tenantId,
      module: 'Access Groups',
      subModule: 'RBAC Roles',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Access Group: ${updated.name}`,
      fieldChanged: 'Permissions',
      oldValue: removed.length ? `Removed: ${removed.join(', ')}` : (existing.name !== updated.name ? existing.name : null),
      newValue: added.length ? `Added: ${added.join(', ')}` : (existing.name !== updated.name ? updated.name : 'No permission change'),
    });
    return this.presentAccessGroup(updated);
  }

  async deleteAccessGroup(tenantId: string, id: string, actor?: any, force = false) {
    const existing = await this.prisma.accessGroup.findFirst({
      where: { id, tenantId },
      include: { _count: { select: { members: true } } },
    });
    if (!existing) throw new NotFoundException('Access group not found');
    if (existing.isSystem) {
      throw new BadRequestException('Standard access groups cannot be deleted. Remove their permissions instead if you do not use them.');
    }
    await this.assertCanEditAccessGroup(tenantId, actor, existing, []);
    if (existing._count.members > 0 && !force) {
      throw new ConflictException({
        message: `${existing._count.members} user(s) belong to "${existing.name}". They will lose its permissions if you delete it.`,
        error: 'GROUP_HAS_MEMBERS',
        members: existing._count.members,
      });
    }
    await this.prisma.accessGroup.delete({ where: { id } });
    this.access.invalidateTenant(tenantId);
    await this.auditService?.log({
      tenantId,
      module: 'Access Groups',
      subModule: 'RBAC Roles',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Access Group deleted: ${existing.name}`,
      oldValue: existing.name,
      newValue: existing._count.members ? `${existing._count.members} member(s) removed` : null,
    });
    return { success: true, id };
  }

  async getRegulations(tenantId: string) {
    return this.prisma.regulation.findMany({
      where: { tenantId },
      orderBy: { code: 'asc' },
    });
  }

  async createRegulation(tenantId: string, dto: any) {
    const code = (dto.code || '').toUpperCase().trim();
    if (!code) throw new BadRequestException('Regulation code is required.');

    const existing = await this.prisma.regulation.findUnique({
      where: { tenantId_code: { tenantId, code } },
    });
    if (existing) {
      throw new ConflictException(`Regulation with code "${code}" already exists.`);
    }

    const created = await this.prisma.regulation.create({
      data: {
        tenantId,
        code,
        name: dto.name || code,
        programId: dto.programId || null,
        gradeScaleJson: dto.gradeScaleJson ?? dto.gradeScale ?? undefined,
        startYear: dto.startYear ? Number(dto.startYear) : 2026,
        totalCredits: dto.totalCredits ? Number(dto.totalCredits) : 160,
        passPercentage: dto.passPercentage ? Number(dto.passPercentage) : 40.0,
        yearEndCreditRulePct: dto.yearEndCreditRulePct !== undefined && dto.yearEndCreditRulePct !== '' && dto.yearEndCreditRulePct !== null ? Number(dto.yearEndCreditRulePct) : null,
        maxBacklogsToPromote: dto.maxBacklogsToPromote !== undefined && dto.maxBacklogsToPromote !== '' && dto.maxBacklogsToPromote !== null ? Number(dto.maxBacklogsToPromote) : null,
        detainedPolicy: dto.detainedPolicy || 'JUNIOR_BATCH',
        ...this.regulationAttendance(dto, null),
        ...this.regulationResultRules(dto, null),
        description: dto.description || '',
        status: dto.status || 'active',
      } as any,
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Regulations',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Regulation: ${created.code} - ${created.name}`,
    });
    return created;
  }

  /**
   * New regulation copied from an existing one: its rules, and every subject with its course
   * outcomes (COs) and CO–PO mapping. Batches stay on their old regulation; only new batches
   * pick the new one. Used when a university revises the syllabus slightly.
   */
  async cloneRegulation(tenantId: string, id: string, dto: { code: string; name?: string; startYear?: number; copySubjects?: boolean }) {
    const src = await this.prisma.regulation.findFirst({ where: { id, tenantId } });
    if (!src) throw new NotFoundException('Regulation not found.');
    const code = String(dto?.code || '').toUpperCase().trim();
    if (!code) throw new BadRequestException('Enter a code for the new regulation (e.g. R26).');
    const dup = await this.prisma.regulation.findFirst({ where: { tenantId, code } });
    if (dup) throw new ConflictException(`Regulation "${code}" already exists.`);
    const copySubjects = dto?.copySubjects !== false;

    const { id: _id, createdAt: _c, updatedAt: _u, tenantId: _t, code: _code, ...rest } = src as any;
    const subjects = copySubjects
      ? await this.prisma.subject.findMany({
          where: { tenantId, regulationId: id },
          include: { courseOutcomes: { include: { mappings: true } } } as any,
        })
      : [];

    const result = await this.prisma.$transaction(
      async (tx) => {
        const reg = await tx.regulation.create({
          data: {
            ...rest,
            tenantId,
            code,
            name: String(dto?.name || '').trim() || `${src.name} (${code})`,
            startYear: dto?.startYear ? Number(dto.startYear) : src.startYear,
            status: 'inactive',
          },
        });
        let subjectCount = 0;
        let coCount = 0;
        let mapCount = 0;
        for (const sub of subjects as any[]) {
          const ns = await tx.subject.create({
            data: {
              tenantId,
              departmentId: sub.departmentId,
              programId: sub.programId,
              regulationId: reg.id,
              semester: sub.semester,
              code: sub.code,
              name: sub.name,
              shortName: sub.shortName,
              type: sub.type,
              credits: sub.credits,
              sessions: sub.sessions,
              status: sub.status,
            },
          });
          subjectCount++;
          for (const co of sub.courseOutcomes || []) {
            const nco = await tx.courseOutcome.create({
              data: {
                tenantId,
                subjectId: ns.id,
                code: co.code,
                description: co.description,
                bloomLevel: co.bloomLevel,
                targetPercentage: co.targetPercentage,
              },
            });
            coCount++;
            for (const mp of co.mappings || []) {
              await tx.coPoMapping.create({ data: { tenantId, coId: nco.id, poId: mp.poId, correlationLevel: mp.correlationLevel } });
              mapCount++;
            }
          }
        }
        return { reg, subjectCount, coCount, mapCount };
      },
      { timeout: 120000 },
    );
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Regulations',
      action: 'CREATE',
      recordId: result.reg.id,
      recordLabel: `Regulation ${code} copied from ${src.code}: ${result.subjectCount} subject(s), ${result.coCount} CO(s), ${result.mapCount} CO–PO link(s)`,
    });
    return { regulation: result.reg, subjects: result.subjectCount, courseOutcomes: result.coCount, mappings: result.mapCount };
  }

  async updateRegulation(tenantId: string, id: string, dto: any) {
    const reg = await this.prisma.regulation.findFirst({ where: { id, tenantId } });
    if (!reg) throw new NotFoundException('Regulation not found.');

    const code = dto.code ? dto.code.toUpperCase().trim() : reg.code;
    if (code !== reg.code) {
      const duplicate = await this.prisma.regulation.findFirst({
        where: { tenantId, code, id: { not: id } },
      });
      if (duplicate) throw new ConflictException(`Regulation with code "${code}" already exists.`);
    }

    const updated = await this.prisma.regulation.update({
      where: { id },
      data: {
        code,
        name: dto.name || reg.name,
        startYear: dto.startYear ? Number(dto.startYear) : reg.startYear,
        totalCredits: dto.totalCredits ? Number(dto.totalCredits) : reg.totalCredits,
        passPercentage: dto.passPercentage ? Number(dto.passPercentage) : reg.passPercentage,
        yearEndCreditRulePct: dto.yearEndCreditRulePct !== undefined ? (dto.yearEndCreditRulePct === '' || dto.yearEndCreditRulePct === null ? null : Number(dto.yearEndCreditRulePct)) : (reg as any).yearEndCreditRulePct,
        maxBacklogsToPromote: dto.maxBacklogsToPromote !== undefined ? (dto.maxBacklogsToPromote === '' || dto.maxBacklogsToPromote === null ? null : Number(dto.maxBacklogsToPromote)) : (reg as any).maxBacklogsToPromote,
        detainedPolicy: dto.detainedPolicy !== undefined ? dto.detainedPolicy : (reg as any).detainedPolicy,
        ...this.regulationAttendance(dto, reg),
        ...this.regulationResultRules(dto, reg),
        description: dto.description !== undefined ? dto.description : reg.description,
        status: dto.status || reg.status,
      } as any,
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Regulations',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Regulation: ${updated.code} - ${updated.name}`,
      before: reg,
      after: updated,
      fields: ['code', 'name', 'startYear', 'totalCredits', 'passPercentage', 'attendanceThresholdPct', 'condonationMinPct', 'onDutyCapPct', 'internalWeightPct', 'internalMethod', 'internalBestOf', 'minExternalPct', 'minInternalPct', 'revaluationRule', 'revaluationWindowDays', 'status'],
    });
    return updated;
  }

  /**
   * Result rules of a regulation: internal / external split, how internals are combined,
   * pass minimums and the revaluation rule. Missing values keep the current (or default) value.
   */
  private regulationResultRules(dto: any, existing: any) {
    const pick = (k: string, fallback: any) => (dto[k] === undefined || dto[k] === '' || dto[k] === null ? (existing ? existing[k] ?? fallback : fallback) : dto[k]);
    const pct = (k: string, fallback: number, label: string) => {
      const n = Number(pick(k, fallback));
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new BadRequestException(`${label} must be between 0 and 100.`);
      return n;
    };
    const internalWeightPct = Math.round(pct('internalWeightPct', 40, 'Internal share'));
    const internalMethod = String(pick('internalMethod', 'AVERAGE')).toUpperCase();
    if (!['AVERAGE', 'BEST_OF', 'WEIGHTED'].includes(internalMethod)) {
      throw new BadRequestException('Internal marks method must be AVERAGE, BEST_OF or WEIGHTED.');
    }
    const internalBestOf = Math.round(Number(pick('internalBestOf', 2)));
    if (!Number.isFinite(internalBestOf) || internalBestOf < 1 || internalBestOf > 10) {
      throw new BadRequestException('"Best of" must be between 1 and 10 tests.');
    }
    const revaluationRule = String(pick('revaluationRule', 'HIGHER')).toUpperCase();
    if (!['HIGHER', 'REPLACE'].includes(revaluationRule)) throw new BadRequestException('Revaluation rule must be HIGHER or REPLACE.');
    const revaluationWindowDays = Math.round(Number(pick('revaluationWindowDays', 15)));
    if (!Number.isFinite(revaluationWindowDays) || revaluationWindowDays < 0 || revaluationWindowDays > 180) {
      throw new BadRequestException('Revaluation window must be between 0 and 180 days.');
    }
    return {
      internalWeightPct,
      internalMethod,
      internalBestOf,
      minExternalPct: pct('minExternalPct', 35, 'Minimum external %'),
      minInternalPct: pct('minInternalPct', 0, 'Minimum internal %'),
      revaluationRule,
      revaluationWindowDays,
    };
  }

  /** MP1: optional attendance rules of a regulation (blank = use the college rule). */
  private regulationAttendance(dto: any, existing: any) {
    const read = (k: string) => {
      if (dto[k] === undefined) return existing ? existing[k] ?? null : null;
      if (dto[k] === '' || dto[k] === null) return null;
      const n = Number(dto[k]);
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new BadRequestException('Attendance percentages must be between 0 and 100.');
      return n;
    };
    const attendanceThresholdPct = read('attendanceThresholdPct');
    const condonationMinPct = read('condonationMinPct');
    const onDutyCapPct = read('onDutyCapPct');
    if (attendanceThresholdPct !== null && condonationMinPct !== null && Number(condonationMinPct) >= Number(attendanceThresholdPct)) {
      throw new BadRequestException('Condonation minimum must be lower than the minimum attendance.');
    }
    return { attendanceThresholdPct, condonationMinPct, onDutyCapPct };
  }

  async deleteRegulation(tenantId: string, id: string) {
    const reg = await this.prisma.regulation.findFirst({ where: { id, tenantId } });
    if (!reg) throw new NotFoundException('Regulation not found.');
    await this.prisma.regulation.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Regulations',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Regulation deleted: ${reg.code} - ${reg.name}`,
      oldValue: reg.name,
    });
    return { success: true, message: `Regulation "${reg.name}" deleted successfully.` };
  }

  // --- TIMETABLE & PERIODS ---
  async getTimetablePeriods(tenantId: string) {
    const count = await this.prisma.timetablePeriod.count({ where: { tenantId } });
    if (count === 0) {
      const defaultPeriods = [
        { name: 'Period 1', periodNumber: 1, startTime: '09:00 AM', endTime: '09:50 AM', isBreak: false },
        { name: 'Period 2', periodNumber: 2, startTime: '09:50 AM', endTime: '10:40 AM', isBreak: false },
        { name: 'Morning Interval / Tea Break', periodNumber: 3, startTime: '10:40 AM', endTime: '10:55 AM', isBreak: true },
        { name: 'Period 3', periodNumber: 4, startTime: '10:55 AM', endTime: '11:45 AM', isBreak: false },
        { name: 'Period 4', periodNumber: 5, startTime: '11:45 AM', endTime: '12:35 PM', isBreak: false },
        { name: 'Lunch Break & Recess', periodNumber: 6, startTime: '12:35 PM', endTime: '01:25 PM', isBreak: true },
        { name: 'Period 5', periodNumber: 7, startTime: '01:25 PM', endTime: '02:15 PM', isBreak: false },
        { name: 'Period 6', periodNumber: 8, startTime: '02:15 PM', endTime: '03:05 PM', isBreak: false },
        { name: 'Period 7', periodNumber: 9, startTime: '03:05 PM', endTime: '03:55 PM', isBreak: false },
      ];
      await this.prisma.timetablePeriod.createMany({
        data: defaultPeriods.map((p) => ({ ...p, tenantId })),
      });
    }

    return this.prisma.timetablePeriod.findMany({
      where: { tenantId },
      orderBy: { periodNumber: 'asc' },
    });
  }

  async createTimetablePeriod(tenantId: string, dto: any) {
    const created = await this.prisma.timetablePeriod.create({
      data: {
        tenantId,
        name: dto.name || dto.period_name || 'Period',
        periodNumber: dto.periodNumber ? Number(dto.periodNumber) : 1,
        startTime: dto.startTime || dto.start_time || '09:00 AM',
        endTime: dto.endTime || dto.end_time || '09:50 AM',
        isBreak: Boolean(dto.isBreak ?? dto.is_break),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Timetable',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Timetable Period: ${created.name} (${created.startTime} - ${created.endTime})`,
    });
    return created;
  }

  async updateTimetablePeriod(tenantId: string, id: string, dto: any) {
    const p = await this.prisma.timetablePeriod.findFirst({ where: { id, tenantId } });
    if (!p) throw new NotFoundException('Period not found.');

    const data: any = {};
    if (dto.name !== undefined || dto.period_name !== undefined) data.name = dto.name || dto.period_name;
    if (dto.periodNumber !== undefined) data.periodNumber = Number(dto.periodNumber);
    if (dto.startTime !== undefined || dto.start_time !== undefined) data.startTime = dto.startTime || dto.start_time;
    if (dto.endTime !== undefined || dto.end_time !== undefined) data.endTime = dto.endTime || dto.end_time;
    if (dto.isBreak !== undefined || dto.is_break !== undefined) data.isBreak = Boolean(dto.isBreak ?? dto.is_break);

    const updated = await this.prisma.timetablePeriod.update({
      where: { id },
      data,
    });

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Timetable',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Timetable Period updated: ${updated.name} (${updated.startTime} - ${updated.endTime})`,
    });

    return updated;
  }

  async deleteTimetablePeriod(tenantId: string, id: string) {
    const p = await this.prisma.timetablePeriod.findFirst({ where: { id, tenantId } });
    if (!p) throw new NotFoundException('Period not found.');
    await this.prisma.timetablePeriod.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Timetable',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Timetable Period deleted: ${p.name}`,
      oldValue: p.name,
    });
    return { success: true, message: `Period "${p.name}" deleted.` };
  }

  async getTimetableSlots(tenantId: string, query?: { sectionId?: string; cohortId?: string; studentId?: string; academicYear?: string; semester?: string }) {
    // Ensure periods exist first, without fabricating fake timetable slots or rooms
    await this.getTimetablePeriods(tenantId);

    const where: any = { tenantId };
    if (query?.studentId) {
      const stu = await this.prisma.studentProfile.findFirst({
        where: { id: query.studentId, tenantId },
        select: { sectionId: true, currentSemester: true },
      });
      const regs = await this.prisma.studentSubjectRegistration.findMany({
        where: { tenantId, studentId: query.studentId, status: 'APPROVED', electiveClassId: { not: null } },
        select: { electiveClassId: true },
      });
      const elecIds = regs.map((r) => r.electiveClassId).filter(Boolean) as string[];
      if (stu?.sectionId && elecIds.length > 0) {
        where.OR = [{ sectionId: stu.sectionId }, { electiveClassId: { in: elecIds } }];
      } else if (stu?.sectionId) {
        where.sectionId = stu.sectionId;
      } else if (elecIds.length > 0) {
        where.electiveClassId = { in: elecIds };
      }
    } else {
      if (query?.sectionId) where.sectionId = query.sectionId;
      if (query?.cohortId) where.cohortId = query.cohortId;
    }
    if (query?.academicYear) {
      // A past timetable (MY1): live or archived slots of that year / semester.
      where.academicYear = query.academicYear;
      if (query?.semester) where.semester = Number(query.semester);
    } else {
      Object.assign(where, LIVE_SLOTS);
    }

    return this.prisma.timetableSlot.findMany({
      where,
      include: {
        period: true,
        subject: true,
        staff: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
        section: true,
        cohort: true,
      },
      orderBy: [{ day: 'asc' }],
    });
  }

  async saveTimetableSlot(tenantId: string, dto: any) {
    // Every linked record must belong to this institution
    await assertSameTenant(this.prisma, tenantId, [
      ['timetablePeriod', dto.periodId, 'Period'],
      ['cohort', dto.cohortId, 'Cohort'],
      ['section', dto.sectionId, 'Section'],
      ['subject', dto.subjectId, 'Subject'],
      ['staffProfile', dto.staffId, 'Staff member'],
    ]);

    const sameTime: any = {
      tenantId,
      day: dto.day,
      periodId: dto.periodId,
      ...LIVE_SLOTS,
      ...(dto.id ? { NOT: { id: dto.id } } : {}),
    };
    const [roomClash, staffClash, sectionClash] = await Promise.all([
      dto.room
        ? this.prisma.timetableSlot.findFirst({
            where: { ...sameTime, room: dto.room },
            include: { section: { include: { cohort: true } }, subject: true },
          })
        : null,
      dto.staffId
        ? this.prisma.timetableSlot.findFirst({
            where: { ...sameTime, staffId: dto.staffId },
            include: { section: { include: { cohort: true } }, subject: true },
          })
        : null,
      dto.sectionId
        ? this.prisma.timetableSlot.findFirst({
            where: { ...sameTime, sectionId: dto.sectionId },
          })
        : null,
    ]);
    if (roomClash) {
      throw new ConflictException(
        `Room ${dto.room} is already used by ${roomClash.section?.cohort?.name || ''} ${roomClash.section?.name || ''} — ${roomClash.subject?.code || ''} at this time.`.trim(),
      );
    }
    if (staffClash) {
      throw new ConflictException(
        `This teacher already teaches ${staffClash.section?.cohort?.name || ''} ${staffClash.section?.name || ''} — ${staffClash.subject?.code || ''} at this time.`.trim(),
      );
    }
    if (sectionClash) {
      throw new ConflictException('This section already has a class in this period.');
    }

    if (dto.id) {
      const existingSlot = await this.prisma.timetableSlot.findFirst({ where: { id: dto.id, tenantId } });
      if (!existingSlot) {
        throw new NotFoundException('Timetable slot not found in your institution.');
      }
      if (existingSlot.archivedAt) {
        throw new BadRequestException('This slot belongs to a past timetable and cannot be changed.');
      }
      const updated = await this.prisma.timetableSlot.update({
        where: { id: dto.id },
        data: {
          day: dto.day,
          periodId: dto.periodId,
          cohortId: dto.cohortId || null,
          sectionId: dto.sectionId || null,
          subjectId: dto.subjectId,
          staffId: dto.staffId || null,
          room: dto.room || null,
        },
        include: { period: true, subject: true, staff: true, section: true },
      });
      await this.auditService?.log({
        tenantId,
        module: 'Academics',
        subModule: 'Timetable',
        action: 'UPDATE',
        recordId: updated.id,
        recordLabel: `Timetable Slot: ${updated.day} ${updated.period?.name || ''} ${updated.subject?.code || ''}`.trim(),
      });
      return updated;
    }

    const term = dto.sectionId ? (await slotTermFields(this.prisma, tenantId, [dto.sectionId])).get(dto.sectionId) : null;
    const created = await this.prisma.timetableSlot.create({
      data: {
        tenantId,
        day: dto.day,
        periodId: dto.periodId,
        cohortId: dto.cohortId || null,
        sectionId: dto.sectionId || null,
        subjectId: dto.subjectId,
        staffId: dto.staffId || null,
        room: dto.room || null,
        academicYear: term?.academicYear ?? (await getActiveAcademicYear(this.prisma, tenantId, true))?.name ?? null,
        semester: term?.semester ?? null,
      },
      include: { period: true, subject: true, staff: true, section: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Timetable',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Timetable Slot: ${created.day} ${created.period?.name || ''} ${created.subject?.code || ''}`.trim(),
    });
    return created;
  }

  async deleteTimetableSlot(tenantId: string, id: string) {
    const slot = await this.prisma.timetableSlot.findFirst({ where: { id, tenantId } });
    if (!slot) throw new NotFoundException('Timetable slot not found.');
    if (slot.archivedAt) throw new BadRequestException('This slot belongs to a past timetable and cannot be deleted.');
    await this.prisma.timetableSlot.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Timetable',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Timetable Slot deleted: ${slot.day}`,
    });
    return { success: true };
  }

  private async resolveStaffForUser(tenantId: string, user: any) {
    const userId = user?.id || user?.userId || user?.sub;
    if (!userId) return null;
    return this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { id: true, firstName: true, lastName: true, departmentId: true, designation: true },
    });
  }

  private async isHodForDepartment(tenantId: string, user: any, departmentId?: string | null): Promise<boolean> {
    if (!departmentId) return false;
    const staff = await this.resolveStaffForUser(tenantId, user);
    if (!staff) return false;
    const dept = await this.prisma.department.findFirst({
      where: { id: departmentId, tenantId, headStaffId: staff.id },
      select: { id: true },
    });
    return Boolean(dept);
  }

  // --- STUDY MATERIALS ---
  async getStudyMaterials(tenantId: string, query?: { subjectId?: string; sectionId?: string }, user?: any) {
    const where: any = { tenantId };
    if (user) {
      const base = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
      const staffDesk = base === 'STAFF' && String(user?.role || '').toUpperCase() === 'CAMPUS_ADMIN' && Boolean(user?.actingAsAdmin);
      const isAdmin = base === 'SUPER_ADMIN' || base === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin) || staffDesk;
      if (!isAdmin) {
        const staff = await this.resolveStaffForUser(tenantId, user);
        if (!staff) return [];
        where.createdByStaffId = staff.id;
      }
    }
    if (query?.subjectId && query.subjectId !== 'ALL') where.subjectId = query.subjectId;
    if (query?.sectionId && query.sectionId !== 'ALL') where.sectionId = query.sectionId;
    return this.prisma.studyMaterial.findMany({
      where,
      include: {
        subject: true,
        cohort: true,
        section: { select: { id: true, name: true } },
        file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
        createdBy: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async assertCanManageAcademicItem(
    tenantId: string,
    user: any,
    item: { createdByStaffId?: string | null; subjectId: string; sectionId?: string | null; subject?: { departmentId?: string | null } | null },
    allowHod = true,
  ) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    if (isAdmin) return;

    const staff = await this.resolveStaffForUser(tenantId, user);
    if (!staff) {
      throw new ForbiddenException('Staff profile not linked to your account.');
    }
    if (item.createdByStaffId && item.createdByStaffId === staff.id) {
      return;
    }
    const ownsAlloc = await this.prisma.facultySubjectAllocation.findFirst({
      where: {
        tenantId,
        staffId: staff.id,
        subjectId: item.subjectId,
        ...(item.sectionId ? { sectionId: item.sectionId } : {}),
      },
      select: { id: true },
    });
    if (ownsAlloc) return;

    if (allowHod && (await this.isHodForDepartment(tenantId, user, item.subject?.departmentId))) {
      return;
    }
    throw new ForbiddenException('You do not have permission to modify or grade this record.');
  }

  async createStudyMaterial(tenantId: string, dto: any, user?: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    const staff = user ? await this.resolveStaffForUser(tenantId, user) : null;

    let subjectId: string | undefined = dto.subjectId;
    let sectionId: string | null = dto.sectionId || null;
    let cohortId: string | null = dto.cohortId || null;

    if (dto.allocationId || (!isAdmin && role === 'FACULTY')) {
      if (!staff) {
        throw new ForbiddenException('Staff profile not linked to your account.');
      }
      const allocWhere: any = { tenantId, staffId: staff.id };
      if (dto.allocationId) {
        allocWhere.id = dto.allocationId;
      } else {
        if (subjectId) allocWhere.subjectId = subjectId;
        if (sectionId) allocWhere.sectionId = sectionId;
        else if (cohortId) allocWhere.cohortId = cohortId;
      }
      const matches = await this.prisma.facultySubjectAllocation.findMany({
        where: allocWhere,
        take: 2,
      });
      if (matches.length === 0) {
        throw new ForbiddenException('You can only post study materials for your own allocated subject and section.');
      }
      const alloc = matches[0];
      subjectId = alloc.subjectId;
      if (dto.allocationId || sectionId) {
        sectionId = alloc.sectionId;
        cohortId = alloc.cohortId;
      } else {
        // Faculty chose "All Sections in Batch": keep sectionId = null so all sections in cohort see it
        cohortId = cohortId || alloc.cohortId;
        sectionId = null;
      }
    }

    if (!subjectId) throw new BadRequestException('Subject is required.');
    const subject = await this.prisma.subject.findFirst({ where: { id: subjectId, tenantId } });
    if (!subject) throw new NotFoundException('Subject not found in this institution.');

    if (sectionId) {
      const section = await this.prisma.section.findFirst({ where: { id: sectionId, tenantId } });
      if (!section) throw new NotFoundException('Selected section not found in this institution.');
      cohortId = section.cohortId;
    } else if (cohortId) {
      const cohort = await this.prisma.cohort.findFirst({ where: { id: cohortId, tenantId } });
      if (!cohort) throw new NotFoundException('Selected batch not found in this institution.');
    }

    let fileId: string | null = dto.fileId || null;
    let fileName: string | null = dto.fileName || dto.file_name || null;
    let fileUrl: string | null = dto.fileUrl || dto.url || null;

    if (fileUrl && String(fileUrl).startsWith('https://storage.unilms.edu/')) {
      fileUrl = null;
    }

    if (fileId) {
      const stored = await this.prisma.storedFile.findFirst({
        where: { id: fileId, tenantId, purpose: 'material' },
      });
      if (!stored) throw new BadRequestException('Uploaded material file not found.');
      fileName = stored.originalName;
      fileUrl = null;
    }

    const uploaderName = staff
      ? `${staff.firstName} ${staff.lastName || ''}`.trim()
      : user?.name || dto.uploadedBy || 'Academic Faculty';

    const created = await this.prisma.studyMaterial.create({
      data: {
        tenantId,
        subjectId: subject.id,
        cohortId,
        sectionId,
        fileId,
        createdByStaffId: staff?.id || null,
        title: dto.title,
        description: dto.description || '',
        type: dto.type || 'PDF',
        fileUrl,
        fileName,
        uploadedBy: uploaderName,
        status: dto.status || 'active',
      },
      include: {
        subject: true,
        cohort: true,
        section: { select: { id: true, name: true } },
        file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Study Materials',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Study Material: ${created.title} (${created.subject?.code || ''})`,
    });
    return created;
  }

  async deleteStudyMaterial(tenantId: string, id: string, user?: any) {
    const mat = await this.prisma.studyMaterial.findFirst({
      where: { id, tenantId },
      include: { subject: { select: { departmentId: true } } },
    });
    if (!mat) throw new NotFoundException('Material not found.');
    if (user) {
      await this.assertCanManageAcademicItem(tenantId, user, mat, true);
    }
    await this.prisma.studyMaterial.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Study Materials',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Study Material deleted: ${mat.title}`,
      oldValue: mat.title,
    });
    return { success: true };
  }

  async updateStudyMaterial(tenantId: string, id: string, dto: any, user?: any) {
    const mat = await this.prisma.studyMaterial.findFirst({
      where: { id, tenantId },
      include: { subject: { select: { departmentId: true } } },
    });
    if (!mat) throw new NotFoundException('Material not found.');
    if (user) {
      await this.assertCanManageAcademicItem(tenantId, user, mat, true);
    }

    let sectionId = dto.sectionId !== undefined ? dto.sectionId : mat.sectionId;
    let cohortId = dto.cohortId !== undefined ? dto.cohortId : mat.cohortId;
    if (dto.sectionId) {
      const sec = await this.prisma.section.findFirst({ where: { id: dto.sectionId, tenantId } });
      if (!sec) throw new NotFoundException('Section not found.');
      cohortId = sec.cohortId;
    }

    let fileId = dto.fileId !== undefined ? dto.fileId : mat.fileId;
    let fileName = dto.fileName !== undefined ? (dto.fileName || dto.file_name) : mat.fileName;
    let fileUrl = dto.fileUrl !== undefined || dto.url !== undefined ? (dto.fileUrl || dto.url || null) : mat.fileUrl;
    if (fileUrl && String(fileUrl).startsWith('https://storage.unilms.edu/')) fileUrl = null;
    if (dto.fileId) {
      const stored = await this.prisma.storedFile.findFirst({ where: { id: dto.fileId, tenantId, purpose: 'material' } });
      if (!stored) throw new BadRequestException('Uploaded material file not found.');
      fileName = stored.originalName;
      fileUrl = null;
    }
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['subject', dto.subjectId, 'Subject']]);

    const updated = await this.prisma.studyMaterial.update({
      where: { id },
      data: {
        ...(dto.subjectId && { subjectId: dto.subjectId }),
        cohortId,
        sectionId,
        fileId,
        ...(dto.title && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.type && { type: dto.type }),
        fileUrl,
        fileName,
        ...(dto.status && { status: dto.status }),
      },
      include: {
        subject: true,
        cohort: true,
        section: { select: { id: true, name: true } },
        file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Study Materials',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Study Material: ${updated.title}`,
      before: mat,
      after: updated,
      fields: ['title', 'type', 'fileName', 'status'],
    });
    return updated;
  }

  // --- CONTINUOUS ASSESSMENTS & ASSIGNMENTS ---
  /**
   * Which assessments a non-admin may list: their own (created by them or on their subject + section
   * allocations), their HOD department's, and their class-teacher sections'. null = no filter (admin).
   */
  private async assessmentVisibilityFilter(tenantId: string, user: any): Promise<any | null> {
    const base = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const staffDesk = base === 'STAFF' && String(user?.role || '').toUpperCase() === 'CAMPUS_ADMIN' && Boolean(user?.actingAsAdmin);
    if (base === 'SUPER_ADMIN' || base === 'CAMPUS_ADMIN' || user?.isOrgAdmin || staffDesk) return null;
    const userId = user?.id || user?.userId || user?.sub;
    const staff = userId
      ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } })
      : null;
    if (!staff) return { id: { in: [] } };
    const [allocs, hodDept] = await Promise.all([
      this.prisma.facultySubjectAllocation.findMany({
        where: { tenantId, staffId: staff.id },
        select: { subjectId: true, sectionId: true, isClassTeacher: true },
      }),
      this.prisma.department.findFirst({ where: { tenantId, headStaffId: staff.id }, select: { id: true } }),
    ]);
    const or: any[] = [{ createdByStaffId: staff.id }];
    allocs.filter((a) => a.sectionId).forEach((a) => or.push({ subjectId: a.subjectId, sectionId: a.sectionId }));
    const ctSections = allocs.filter((a) => a.isClassTeacher && a.sectionId).map((a) => a.sectionId as string);
    if (ctSections.length) or.push({ sectionId: { in: ctSections } });
    if (hodDept) or.push({ subject: { departmentId: hodDept.id } });
    return { OR: or };
  }

  async getAssessments(
    tenantId: string,
    query?: { subjectId?: string; cohortName?: string; kind?: string; sectionId?: string },
    user?: any,
  ) {
    const where: any = { tenantId };
    if (user) {
      const base = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
      const staffDesk = base === 'STAFF' && String(user?.role || '').toUpperCase() === 'CAMPUS_ADMIN' && Boolean(user?.actingAsAdmin);
      const isAdmin = base === 'SUPER_ADMIN' || base === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin) || staffDesk;
      if (!isAdmin) {
        const staff = await this.resolveStaffForUser(tenantId, user);
        if (!staff) return [];
        where.createdByStaffId = staff.id;
      }
    }
    if (query?.sectionId && query.sectionId !== 'ALL') where.sectionId = query.sectionId;
    if (query?.subjectId && query.subjectId !== 'ALL') where.subjectId = query.subjectId;
    if (query?.cohortName && query.cohortName !== 'ALL') where.cohortName = query.cohortName;
    if (query?.kind && query.kind !== 'ALL') where.kind = String(query.kind).toUpperCase();

    return this.prisma.continuousAssessment.findMany({
      where,
      include: {
        subject: { select: { id: true, name: true, code: true, departmentId: true } },
        cohort: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
        createdBy: { select: { id: true, firstName: true, lastName: true } },
        _count: {
          select: {
            marks: true,
            submissions: { where: { status: { not: 'IN_PROGRESS' } } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createAssessment(tenantId: string, dto: any, user?: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    const staff = user ? await this.resolveStaffForUser(tenantId, user) : null;

    const kind =
      String(dto.kind || '').toUpperCase() === 'ASSIGNMENT' ||
      String(dto.examType || dto.type || '').toLowerCase().includes('assignment')
        ? 'ASSIGNMENT'
        : 'INTERNAL';

    let subjectId: string | undefined = dto.subjectId;
    let cohortId: string | null = dto.cohortId || null;
    let sectionId: string | null = dto.sectionId || null;
    let cohortName: string = dto.cohortName || dto.cohort_name || '';
    let createdByStaffId: string | null = staff?.id || null;

    if (dto.allocationId || (!isAdmin && role === 'FACULTY')) {
      if (!staff) {
        throw new ForbiddenException('Staff profile not linked to your account.');
      }
      if (!dto.allocationId && !isAdmin) {
        throw new BadRequestException('Please select a subject-section allocation (allocationId) for this assignment.');
      }
      const alloc = await this.prisma.facultySubjectAllocation.findFirst({
        where: { tenantId, staffId: staff.id, id: dto.allocationId },
        include: { cohort: true, section: true, subject: true },
      });
      if (!alloc) {
        throw new ForbiddenException('You can only create assessments or assignments for your own allocated subject and section.');
      }
      subjectId = alloc.subjectId;
      cohortId = alloc.cohortId;
      sectionId = alloc.sectionId;
      cohortName =
        alloc.cohort && alloc.section
          ? `${alloc.cohort.name} • ${alloc.section.name}`
          : alloc.cohortName || alloc.subject?.name || 'Assigned Section';
      createdByStaffId = staff.id;
    } else {
      if (!subjectId) throw new BadRequestException('Subject is required.');
      const subject = await this.prisma.subject.findFirst({ where: { id: subjectId, tenantId } });
      if (!subject) throw new NotFoundException('Subject not found in this institution.');
      if (sectionId) {
        const sec = await this.prisma.section.findFirst({
          where: { id: sectionId, tenantId },
          include: { cohort: true },
        });
        if (!sec) throw new NotFoundException('Selected section not found in this institution.');
        cohortId = sec.cohortId;
        if (!cohortName) cohortName = sec.cohort ? `${sec.cohort.name} • ${sec.name}` : sec.name;
      } else if (cohortId) {
        const coh = await this.prisma.cohort.findFirst({ where: { id: cohortId, tenantId } });
        if (!coh) throw new NotFoundException('Selected batch not found in this institution.');
        if (!cohortName) cohortName = coh.name;
      }
      if (!cohortName) cohortName = subject.name;
    }

    const rawDue = dto.dueAt || dto.dueDate || dto.assessmentDate;
    const dueAt = rawDue ? new Date(rawDue) : null;
    if (dueAt && Number.isNaN(dueAt.getTime())) {
      throw new BadRequestException('Invalid due date format.');
    }

    const rawSubType = String(dto.submissionType || 'BOTH').toUpperCase();
    const submissionType = (ALLOWED_ASSESSMENT_SUBMISSION_TYPES as readonly string[]).includes(rawSubType)
      ? rawSubType
      : 'BOTH';
    const quizConfigJson = normalizeQuizConfig(
      dto.quizConfigJson ?? dto.questions ?? dto.checkpoints,
      submissionType,
    );
    const videoUrl = normalizeAssessmentVideoUrl(dto.videoUrl ?? dto.video_url, submissionType);
    const durationMinutes =
      submissionType === 'CBT_QUIZ' && dto.durationMinutes !== undefined && dto.durationMinutes !== '' && dto.durationMinutes !== null
        ? Math.max(1, parseInt(String(dto.durationMinutes), 10) || 1)
        : null;

    const normalizeCoCodes = (raw: any): string[] => {
      if (Array.isArray(raw)) {
        return Array.from(new Set(raw.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean)));
      }
      if (typeof raw === 'string' && raw.trim()) {
        return Array.from(new Set(raw.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean)));
      }
      return [];
    };
    const coCodes = normalizeCoCodes(dto.coCodes ?? dto.co_link ?? dto.coLink ?? dto.co_ids);
    const questionCoMap = Array.isArray(dto.questionCoMap ?? dto.questionCoMapJson)
      ? (dto.questionCoMap ?? dto.questionCoMapJson)
          .filter((q: any) => q && q.coCode)
          .map((q: any, idx: number) => ({
            label: String(q.label || `Q${idx + 1}`).trim(),
            coCode: String(q.coCode).trim().toUpperCase(),
            maxMarks: Number(q.maxMarks || 0) || 0,
          }))
      : [];
    const mergedCoCodes = Array.from(new Set([...coCodes, ...questionCoMap.map((q: any) => q.coCode)]));

    let attachmentFileId: string | null = null;
    let attachmentUrl: string | null = null;
    let attachmentName: string | null = null;
    if (dto.attachmentFileId) {
      const file = await this.prisma.storedFile.findFirst({
        where: { id: String(dto.attachmentFileId), tenantId },
        select: { id: true, originalName: true },
      });
      if (!file) throw new BadRequestException('Invalid attachment file.');
      attachmentFileId = file.id;
      attachmentUrl = `/files/${file.id}`;
      attachmentName = file.originalName;
    }

    // Phase 2: group work, rubric and activity type (all optional; old clients send none).
    const maxMarksSent = dto.maxMarks !== undefined && dto.maxMarks !== null && dto.maxMarks !== '';
    const activity: any = this.learning
      ? await this.learning.assignmentFields(tenantId, dto, { subjectId: subjectId!, sectionId, kind, maxMarksSent, maxMarks: Number(dto.maxMarks) })
      : {};
    if (activity.isGroupAssignment && ['CBT_QUIZ', 'INTERACTIVE_VIDEO'].includes(submissionType)) {
      throw new BadRequestException('A group assignment takes a text or file submission, not a quiz or video.');
    }
    const { maxMarks: activityMaxMarks, ...activityData } = activity;
    let resolvedMaxMarks = maxMarksSent ? parseFloat(String(dto.maxMarks)) : 50.0;
    if (activityMaxMarks !== undefined) resolvedMaxMarks = activityMaxMarks;
    else if (activity.activityType === 'SELF_STUDY' && !maxMarksSent) resolvedMaxMarks = 0; // no marks unless the teacher sets them
    if (!Number.isFinite(resolvedMaxMarks) || resolvedMaxMarks < 0 || resolvedMaxMarks > 1000) {
      throw new BadRequestException('Max marks must be between 0 and 1000.');
    }

    const created = await this.prisma.continuousAssessment.create({
      data: {
        tenantId,
        subjectId: subjectId!,
        cohortId,
        sectionId,
        createdByStaffId,
        ...activityData,
        name: dto.name || dto.title || 'Course Assignment',
        cohortName,
        kind,
        examType: dto.examType || dto.type || (kind === 'ASSIGNMENT' ? 'Assignment' : 'Internal Assessment'),
        description: dto.description || null,
        maxMarks: resolvedMaxMarks,
        weightage: dto.weightage ? parseFloat(String(dto.weightage)) : 20.0,
        attachmentFileId,
        attachmentUrl,
        attachmentName,
        assessmentDate: dueAt || new Date(),
        dueAt,
        allowLateSubmission: Boolean(dto.allowLateSubmission),
        submissionType,
        videoUrl,
        durationMinutes,
        quizConfigJson: quizConfigJson.length > 0 ? (quizConfigJson as any) : undefined,
        coCodesJson: mergedCoCodes.length > 0 ? (mergedCoCodes as any) : undefined,
        questionCoMapJson: questionCoMap.length > 0 ? (questionCoMap as any) : undefined,
        resultsPublished: Boolean(dto.resultsPublished),
        academicYear: (await getActiveAcademicYear(this.prisma, tenantId, true))?.name ?? null,
        status: dto.status || 'ACTIVE',
      },
      include: {
        subject: true,
        cohort: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: kind === 'ASSIGNMENT' ? 'Assignments' : 'Assessments',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${kind === 'ASSIGNMENT' ? 'Assignment' : 'Assessment'}: ${created.name} (${created.subject?.code || ''})`,
    });
    if (kind === 'ASSIGNMENT' && created.status === 'ACTIVE' && dto.notifyStudents !== false) {
      try {
        const studentWhere: any = { tenantId, status: { in: ['active', 'Active', 'ACTIVE'] } };
        if (sectionId) studentWhere.sectionId = sectionId;
        else if (cohortId) studentWhere.cohortId = cohortId;
        if (sectionId || cohortId) {
          const targetStudents = await this.prisma.studentProfile.findMany({
            where: studentWhere,
            select: { userId: true },
          });
          const notifRows = targetStudents
            .filter((st) => st.userId)
            .map((st) => ({
              tenantId,
              userId: st.userId!,
              title: `New Assignment: ${created.name}`,
              message: `${created.subject?.code || ''} ${created.subject?.name || ''} — Max ${created.maxMarks} marks${created.dueAt ? `, due ${new Date(created.dueAt).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' })}` : ''}.`.trim(),
              type: 'info',
            }));
          if (notifRows.length > 0) {
            await this.prisma.notification.createMany({ data: notifRows });
          }
        }
      } catch {
        // non-fatal notification error
      }
    }
    return created;
  }

  async updateAssessment(tenantId: string, id: string, dto: any, user?: any) {
    const existing = await this.prisma.continuousAssessment.findFirst({
      where: { id, tenantId },
      include: { subject: { select: { departmentId: true } } },
    });
    if (!existing) throw new NotFoundException('Assessment not found.');
    if (user) {
      await this.assertCanManageAcademicItem(tenantId, user, existing, true);
    }

    const rawDue = dto.dueAt !== undefined ? dto.dueAt : dto.dueDate;
    const dueAt = rawDue ? new Date(rawDue) : rawDue === null ? null : existing.dueAt;

    const rawSubType = dto.submissionType ? String(dto.submissionType).toUpperCase() : existing.submissionType;
    const nextSubmissionType = (ALLOWED_ASSESSMENT_SUBMISSION_TYPES as readonly string[]).includes(rawSubType)
      ? rawSubType
      : existing.submissionType;

    const hasQuizPayload =
      dto.quizConfigJson !== undefined || dto.questions !== undefined || dto.checkpoints !== undefined;
    const nextQuizConfig =
      nextSubmissionType === 'CBT_QUIZ' || nextSubmissionType === 'INTERACTIVE_VIDEO'
        ? normalizeQuizConfig(
            hasQuizPayload ? (dto.quizConfigJson ?? dto.questions ?? dto.checkpoints) : existing.quizConfigJson,
            nextSubmissionType,
          )
        : [];

    const hasVideoPayload = dto.videoUrl !== undefined || dto.video_url !== undefined;
    const nextVideoUrl =
      nextSubmissionType === 'INTERACTIVE_VIDEO'
        ? normalizeAssessmentVideoUrl(
            hasVideoPayload ? (dto.videoUrl ?? dto.video_url) : existing.videoUrl,
            nextSubmissionType,
          )
        : null;

    const nextDuration =
      nextSubmissionType === 'CBT_QUIZ'
        ? dto.durationMinutes !== undefined
          ? dto.durationMinutes === '' || dto.durationMinutes === null
            ? null
            : Math.max(1, parseInt(String(dto.durationMinutes), 10) || 1)
          : existing.durationMinutes
        : null;

    const hasCoPayload =
      dto.coCodes !== undefined ||
      dto.coCodesJson !== undefined ||
      dto.co_link !== undefined ||
      dto.coLink !== undefined ||
      dto.co_ids !== undefined;
    const rawCoInput = dto.coCodes ?? dto.coCodesJson ?? dto.co_link ?? dto.coLink ?? dto.co_ids;
    const nextCoCodes = hasCoPayload
      ? Array.isArray(rawCoInput)
        ? Array.from(new Set(rawCoInput.map((c: any) => String(c || '').trim().toUpperCase()).filter(Boolean)))
        : typeof rawCoInput === 'string'
        ? Array.from(new Set(rawCoInput.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean)))
        : []
      : undefined;

    const hasQMapPayload = dto.questionCoMap !== undefined || dto.questionCoMapJson !== undefined;
    const rawQMapInput = dto.questionCoMap ?? dto.questionCoMapJson;
    const nextQMap = hasQMapPayload
      ? Array.isArray(rawQMapInput)
        ? rawQMapInput
            .filter((q: any) => q && q.coCode)
            .map((q: any, idx: number) => ({
              label: String(q.label || `Q${idx + 1}`).trim(),
              coCode: String(q.coCode).trim().toUpperCase(),
              maxMarks: Number(q.maxMarks || 0) || 0,
            }))
        : []
      : undefined;

    let nextAttachmentFileId: string | null | undefined = undefined;
    let nextAttachmentUrl: string | null | undefined = undefined;
    let nextAttachmentName: string | null | undefined = undefined;
    if (dto.attachmentFileId !== undefined) {
      if (dto.attachmentFileId) {
        const file = await this.prisma.storedFile.findFirst({
          where: { id: String(dto.attachmentFileId), tenantId },
          select: { id: true, originalName: true },
        });
        if (!file) throw new BadRequestException('Invalid attachment file.');
        nextAttachmentFileId = file.id;
        nextAttachmentUrl = `/files/${file.id}`;
        nextAttachmentName = file.originalName;
      } else {
        nextAttachmentFileId = null;
        nextAttachmentUrl = null;
        nextAttachmentName = null;
      }
    }

    // Phase 2 settings: group settings are fixed once students have submitted.
    const updMaxMarksSent = dto.maxMarks !== undefined && dto.maxMarks !== null && dto.maxMarks !== '';
    const hasSubmissions = (await this.prisma.assignmentSubmission.count({ where: { tenantId, assessmentId: id } })) > 0;
    const updActivity: any = this.learning
      ? await this.learning.assignmentFields(tenantId, dto, {
          subjectId: existing.subjectId,
          sectionId: existing.sectionId,
          kind: existing.kind,
          existing,
          hasSubmissions,
          maxMarksSent: updMaxMarksSent,
          maxMarks: updMaxMarksSent ? Number(dto.maxMarks) : Number(existing.maxMarks),
        })
      : {};
    const { maxMarks: updActivityMax, ...updActivityData } = updActivity;
    const groupAfter = updActivity.isGroupAssignment !== undefined ? updActivity.isGroupAssignment : existing.isGroupAssignment;
    if (groupAfter && ['CBT_QUIZ', 'INTERACTIVE_VIDEO'].includes(nextSubmissionType)) {
      throw new BadRequestException('A group assignment takes a text or file submission, not a quiz or video.');
    }
    if (!updActivity.rubricJson && Array.isArray(existing.rubricJson) && (existing.rubricJson as any[]).length && updMaxMarksSent) {
      const total = (existing.rubricJson as any[]).reduce((t: number, c: any) => t + Number(c.max || 0), 0);
      if (Math.abs(total - Number(dto.maxMarks)) > 0.001 && updActivity.rubricJson !== null) {
        throw new BadRequestException(`The rubric adds up to ${total}, but Max marks is ${dto.maxMarks}. Make them match.`);
      }
    }

    const updated = await this.prisma.continuousAssessment.update({
      where: { id },
      data: {
        ...updActivityData,
        name: dto.name || dto.title || existing.name,
        cohortName: dto.cohortName || dto.cohort_name || existing.cohortName,
        examType: dto.examType || dto.type || existing.examType,
        description: dto.description !== undefined ? dto.description : existing.description,
        maxMarks: updActivityMax !== undefined ? updActivityMax : updMaxMarksSent ? parseFloat(String(dto.maxMarks)) : existing.maxMarks,
        weightage: dto.weightage ? parseFloat(String(dto.weightage)) : existing.weightage,
        ...(nextAttachmentFileId !== undefined ? { attachmentFileId: nextAttachmentFileId } : {}),
        ...(nextAttachmentUrl !== undefined ? { attachmentUrl: nextAttachmentUrl } : {}),
        ...(nextAttachmentName !== undefined ? { attachmentName: nextAttachmentName } : {}),
        assessmentDate: dto.assessmentDate || dto.dueDate ? new Date(dto.assessmentDate || dto.dueDate) : existing.assessmentDate,
        dueAt,
        allowLateSubmission: dto.allowLateSubmission !== undefined ? Boolean(dto.allowLateSubmission) : existing.allowLateSubmission,
        submissionType: nextSubmissionType,
        videoUrl: nextVideoUrl,
        durationMinutes: nextDuration,
        quizConfigJson: nextQuizConfig.length > 0 ? (nextQuizConfig as any) : null,
        coCodesJson: nextCoCodes !== undefined ? (nextCoCodes.length > 0 ? (nextCoCodes as any) : null) : undefined,
        questionCoMapJson: nextQMap !== undefined ? (nextQMap.length > 0 ? (nextQMap as any) : null) : undefined,
        resultsPublished:
          dto.resultsPublished !== undefined ? Boolean(dto.resultsPublished) : existing.resultsPublished,
        status: dto.status || existing.status,
      },
      include: { subject: true, cohort: true, section: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Assessments',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Assessment: ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'cohortName', 'examType', 'maxMarks', 'weightage', 'status'],
    });
    return updated;
  }

  async deleteAssessment(tenantId: string, id: string, user?: any) {
    const existing = await this.prisma.continuousAssessment.findFirst({
      where: { id, tenantId },
      include: { subject: { select: { departmentId: true } } },
    });
    if (!existing) throw new NotFoundException('Assessment not found.');
    if (user) {
      await this.assertCanManageAcademicItem(tenantId, user, existing, true);
    }
    const [subCount, markCount] = await Promise.all([
      this.prisma.assignmentSubmission.count({ where: { tenantId, assessmentId: id } }),
      this.prisma.continuousAssessmentMark.count({ where: { tenantId, assessmentId: id } }),
    ]);
    if (subCount > 0 || markCount > 0) {
      throw new BadRequestException(
        'Cannot delete an assessment or assignment that already has student submissions or marks. Close it instead.',
      );
    }
    await this.prisma.continuousAssessment.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Assessments',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Assessment deleted: ${existing.name}`,
      oldValue: existing.name,
    });
    return { success: true, message: `Assessment "${existing.name}" deleted.` };
  }

  async getAssessmentMarks(tenantId: string, assessmentId: string, studentId?: string) {
    if (studentId) {
      const assessment = await this.prisma.continuousAssessment.findFirst({
        where: { id: assessmentId, tenantId },
        select: { submissionType: true, resultsPublished: true },
      });
      if (
        assessment &&
        (assessment.submissionType === 'CBT_QUIZ' || assessment.submissionType === 'INTERACTIVE_VIDEO') &&
        !assessment.resultsPublished
      ) {
        return [];
      }
    }
    return this.prisma.continuousAssessmentMark.findMany({
      where: {
        tenantId,
        assessmentId,
        ...(studentId ? { studentId } : {}),
      },
      include: {
        student: {
          select: {
            id: true,
            rollNumber: true,
            firstName: true,
            lastName: true,
            program: { select: { name: true, code: true } },
          },
        },
      },
      orderBy: { student: { rollNumber: 'asc' } },
    });
  }

  async saveAssessmentMarks(
    tenantId: string,
    assessmentId: string,
    marks: Array<{
      studentId: string;
      score: number;
      remarks?: string;
      questionScores?: Record<string, number>;
      questionScoresJson?: Record<string, number>;
    }>,
    user?: any,
  ) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
      include: { subject: { select: { departmentId: true } } },
    });
    if (!assessment) throw new NotFoundException('Assessment not found.');
    if (user) {
      await this.assertCanManageAcademicItem(tenantId, user, assessment, false);
    }

    const maxMarks = Number(assessment.maxMarks || 100);
    const studentIds = Array.from(new Set(marks.map((m) => m.studentId).filter(Boolean)));
    if (!assessment.sectionId && !assessment.cohortId) {
      throw new BadRequestException('Assessment has no section or batch assigned.');
    }

    if (studentIds.length > 0) {
      const allowedStudents = await this.prisma.studentProfile.findMany({
        where: {
          tenantId,
          id: { in: studentIds },
          ...(assessment.sectionId
            ? { sectionId: assessment.sectionId }
            : assessment.cohortId
            ? { cohortId: assessment.cohortId }
            : {}),
        },
        select: { id: true },
      });
      if (allowedStudents.length !== studentIds.length) {
        throw new ForbiddenException('Marks can only be saved for students enrolled in this assessment section.');
      }
    }

    const ops = marks.map((m) => {
      const scoreVal = Number(m.score) || 0;
      if (!Number.isFinite(scoreVal) || scoreVal < 0 || scoreVal > maxMarks) {
        throw new BadRequestException(`Score must be between 0 and ${maxMarks}.`);
      }
      const qScores = m.questionScores ?? m.questionScoresJson;
      return this.prisma.continuousAssessmentMark.upsert({
        where: {
          tenantId_assessmentId_studentId: {
            tenantId,
            assessmentId,
            studentId: m.studentId,
          },
        },
        update: {
          score: scoreVal,
          questionScoresJson: qScores && typeof qScores === 'object' ? (qScores as any) : undefined,
          remarks: m.remarks || null,
        },
        create: {
          tenantId,
          assessmentId,
          studentId: m.studentId,
          score: scoreVal,
          questionScoresJson: qScores && typeof qScores === 'object' ? (qScores as any) : undefined,
          remarks: m.remarks || null,
        },
      });
    });

    await this.prisma.$transaction(ops);
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Assessments',
      action: 'UPDATE',
      recordId: assessmentId,
      recordLabel: `Saved assessment marks for ${marks.length} student(s)`,
      fieldChanged: 'marks',
      newValue: `${marks.length} records updated`,
    });
    return { success: true, count: marks.length };
  }

  async getAssessmentSubmissions(tenantId: string, assessmentId: string, user: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
      include: {
        subject: { select: { id: true, code: true, name: true, departmentId: true } },
        cohort: { select: { id: true, name: true } },
        section: { select: { id: true, name: true } },
      },
    });
    if (!assessment) throw new NotFoundException('Assignment not found.');

    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);

    if (!isAdmin) {
      const staff = await this.resolveStaffForUser(tenantId, user);
      if (!staff) throw new ForbiddenException('Staff profile required.');
      const ownsCreation = assessment.createdByStaffId === staff.id;
      const hasAlloc = await this.prisma.facultySubjectAllocation.findFirst({
        where: {
          tenantId,
          staffId: staff.id,
          subjectId: assessment.subjectId,
          ...(assessment.sectionId ? { sectionId: assessment.sectionId } : {}),
        },
        select: { id: true },
      });
      const isHod = await this.isHodForDepartment(tenantId, user, assessment.subject?.departmentId);
      if (!ownsCreation && !hasAlloc && !isHod) {
        throw new ForbiddenException('Only the allocated faculty member, department HOD, or administrator can view submissions.');
      }
    }

    const studentWhere: any = { tenantId, status: { in: ['Active', 'active'] } };
    if (assessment.sectionId) {
      studentWhere.sectionId = assessment.sectionId;
    } else if (assessment.cohortId) {
      studentWhere.cohortId = assessment.cohortId;
    } else {
      studentWhere.id = '__none__';
    }

    const [students, submissions] = await Promise.all([
      this.prisma.studentProfile.findMany({
        where: studentWhere,
        select: { id: true, rollNumber: true, firstName: true, lastName: true, email: true },
        orderBy: { rollNumber: 'asc' },
      }),
      this.prisma.assignmentSubmission.findMany({
        where: { tenantId, assessmentId },
        include: {
          file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
          gradedBy: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
    ]);

    const subMap = new Map(submissions.map((s) => [s.studentId, s]));
    // Phase 2: group, who submitted for the group, and peer-rating averages.
    const extras = this.learning ? await this.learning.submissionExtras(tenantId, assessment) : null;
    const nameById = new Map(students.map((st) => [st.id, `${st.firstName} ${st.lastName || ''}`.trim()]));
    const rows = students.map((st) => {
      const sub = subMap.get(st.id) || null;
      let displayStatus = 'Not submitted';
      if (sub) {
        if (sub.status === 'IN_PROGRESS') displayStatus = 'In progress';
        else if (sub.status === 'GRADED') displayStatus = 'Graded';
        else if (sub.status === 'RETURNED') displayStatus = 'Returned';
        else displayStatus = sub.isLate ? 'Late' : 'Submitted';
      }
      return {
        studentId: st.id,
        rollNumber: st.rollNumber,
        studentName: `${st.firstName} ${st.lastName || ''}`.trim(),
        email: st.email,
        submissionId: sub?.id || null,
        status: sub?.status || 'NOT_SUBMITTED',
        displayStatus,
        isLate: sub?.isLate || false,
        text: sub?.text || null,
        file: sub?.file || null,
        answersJson: sub?.answersJson || null,
        submittedAt: sub?.submittedAt || null,
        score: sub?.score !== null && sub?.score !== undefined ? Number(sub.score) : null,
        feedback: sub?.feedback || null,
        gradedAt: sub?.gradedAt || null,
        rubricScores: (sub as any)?.rubricScoresJson || null,
        ...(extras
          ? {
              groupId: extras.groupOf.get(st.id)?.id || null,
              groupName: extras.groupOf.get(st.id)?.name || null,
              submittedBy: (sub as any)?.submittedByStudentId ? nameById.get((sub as any).submittedByStudentId) || null : null,
              peerRating: extras.avg.get(st.id) || null,
            }
          : {}),
      };
    });

    return { assessment, submissions: rows, ...(extras ? { groups: extras.groups.map((g) => ({ id: g.id, name: g.name, memberIds: g.memberIds })) } : {}) };
  }

  async gradeSubmission(tenantId: string, submissionId: string, dto: any, user: any) {
    const submission = await this.prisma.assignmentSubmission.findFirst({
      where: { id: submissionId, tenantId },
      include: {
        assessment: {
          include: { subject: { select: { id: true, departmentId: true } } },
        },
      },
    });
    if (!submission) throw new NotFoundException('Submission not found.');

    const staff = await this.resolveStaffForUser(tenantId, user);
    const role = String(user?.role || '').toUpperCase();
    // College admin (or a user acting with exam / academic permissions) may grade any submission.
    const isAdmin = role === 'CAMPUS_ADMIN' || role === 'SUPER_ADMIN' || Boolean(user?.isOrgAdmin) || Boolean(user?.actingAsAdmin);
    if (!staff && !isAdmin) {
      throw new ForbiddenException('Only the allocated faculty member can grade this submission.');
    }

    if (!isAdmin) {
      const ownsCreation = submission.assessment.createdByStaffId === staff.id;
      const ownsAllocation = await this.prisma.facultySubjectAllocation.findFirst({
        where: {
          tenantId,
          staffId: staff.id,
          subjectId: submission.assessment.subjectId,
          ...(submission.assessment.sectionId ? { sectionId: submission.assessment.sectionId } : {}),
        },
        select: { id: true },
      });
      if (!ownsCreation && !ownsAllocation) {
        throw new ForbiddenException('Only the faculty member whose allocation owns this assignment can grade it.');
      }
    }

    // Phase 2: with a rubric, the ticked marks per criterion make the score.
    let rubricScores: any = undefined;
    let numericScore = Number(dto.score);
    if ((dto as any).rubricScores !== undefined && this.learning && Array.isArray(submission.assessment.rubricJson) && (submission.assessment.rubricJson as any[]).length) {
      const r = this.learning.scoreFromRubric(submission.assessment.rubricJson, (dto as any).rubricScores);
      numericScore = r.score;
      rubricScores = r.scores;
    }
    const maxMarks = Number(submission.assessment.maxMarks || 100);
    if (!Number.isFinite(numericScore) || numericScore < 0 || numericScore > maxMarks) {
      throw new BadRequestException(`Score must be between 0 and ${maxMarks}.`);
    }
    const feedback = dto.feedback !== undefined ? String(dto.feedback || '').trim() : submission.feedback;
    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const graded = await tx.assignmentSubmission.update({
        where: { id: submission.id },
        data: {
          score: numericScore,
          feedback: feedback || null,
          status: 'GRADED',
          gradedByStaffId: staff?.id || null,
          gradedAt: now,
          ...(rubricScores ? { rubricScoresJson: rubricScores } : {}),
        },
        include: {
          file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
        },
      });

      await tx.continuousAssessmentMark.upsert({
        where: {
          tenantId_assessmentId_studentId: {
            tenantId,
            assessmentId: submission.assessmentId,
            studentId: submission.studentId,
          },
        },
        update: {
          score: numericScore,
          remarks: feedback || 'Graded',
        },
        create: {
          tenantId,
          assessmentId: submission.assessmentId,
          studentId: submission.studentId,
          score: numericScore,
          remarks: feedback || 'Graded',
        },
      });

      return graded;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Assignment Grading',
      action: 'UPDATE',
      recordId: submission.id,
      recordLabel: `Graded assignment ${submission.assessment.name}: ${numericScore}/${maxMarks}`,
      fieldChanged: 'score',
      newValue: String(numericScore),
    });

    return updated;
  }

  async publishAssessmentResults(
    tenantId: string,
    assessmentId: string,
    published: boolean,
    user?: any,
  ) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
      include: { subject: { select: { departmentId: true } } },
    });
    if (!assessment) throw new NotFoundException('Assessment not found.');
    if (user) {
      await this.assertCanManageAcademicItem(tenantId, user, assessment, false);
    }

    const now = new Date();
    const nextPublished = Boolean(published);
    const isQuizOrVideo =
      assessment.submissionType === 'CBT_QUIZ' ||
      assessment.submissionType === 'INTERACTIVE_VIDEO';

    const updated = await this.prisma.$transaction(async (tx) => {
      const updatedAssessment = await tx.continuousAssessment.update({
        where: { id: assessmentId },
        data: { resultsPublished: nextPublished },
      });

      if (isQuizOrVideo) {
        if (nextPublished) {
          const subsToRelease = await tx.assignmentSubmission.findMany({
            where: {
              tenantId,
              assessmentId,
              status: { in: ['SUBMITTED', 'GRADED'] },
            },
          });

          if (subsToRelease.length > 0) {
            await tx.assignmentSubmission.updateMany({
              where: {
                tenantId,
                assessmentId,
                status: 'SUBMITTED',
              },
              data: {
                status: 'GRADED',
                gradedAt: now,
              },
            });

            for (const sub of subsToRelease) {
              if (sub.score !== null && sub.score !== undefined) {
                await tx.continuousAssessmentMark.upsert({
                  where: {
                    tenantId_assessmentId_studentId: {
                      tenantId,
                      assessmentId,
                      studentId: sub.studentId,
                    },
                  },
                  update: {
                    score: Number(sub.score),
                    remarks: sub.feedback || 'Results Published',
                  },
                  create: {
                    tenantId,
                    assessmentId,
                    studentId: sub.studentId,
                    score: Number(sub.score),
                    remarks: sub.feedback || 'Results Published',
                  },
                });
              }
            }
          }
        } else {
          await tx.assignmentSubmission.updateMany({
            where: {
              tenantId,
              assessmentId,
              status: 'GRADED',
            },
            data: {
              status: 'SUBMITTED',
              gradedAt: null,
            },
          });
        }
      }

      return updatedAssessment;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Assessments',
      action: 'UPDATE',
      recordId: assessmentId,
      recordLabel: `${nextPublished ? 'Published' : 'Hidden'} results for ${assessment.name}`,
      fieldChanged: 'resultsPublished',
      newValue: String(nextPublished),
    });

    return {
      success: true,
      resultsPublished: updated.resultsPublished,
    };
  }

  private async assertStudentAssessmentEligibility(
    tenantId: string,
    assessment: any,
    studentId: string,
  ) {
    const { student, subjects } = await getStudentCurrentSubjects(this.prisma, tenantId, studentId);
    if (!student) {
      throw new ForbiddenException('Student profile not found.');
    }
    const allowedSubjectIds = new Set(subjects.map((s) => s.id));
    if (!allowedSubjectIds.has(assessment.subjectId)) {
      throw new ForbiddenException('This assignment is not part of your current subjects.');
    }
    if (assessment.sectionId && assessment.sectionId !== student.sectionId) {
      throw new ForbiddenException('This assignment belongs to a different class section.');
    }
    if (!assessment.sectionId && assessment.cohortId && assessment.cohortId !== student.cohortId) {
      throw new ForbiddenException('This assignment belongs to a different batch.');
    }
    return student;
  }

  private async finalizeQuizAttempt(
    tenantId: string,
    assessment: any,
    studentId: string,
    rawAnswers: any,
    opts: {
      isLate: boolean;
      watchedSeconds?: number;
      timedOut?: boolean;
      now?: Date;
    },
  ) {
    const now = opts.now || new Date();
    const myAnswers = extractStudentAnswerMap(rawAnswers);
    const graded = gradeAssessmentQuizAnswers(
      assessment.quizConfigJson,
      myAnswers,
      Number(assessment.maxMarks || 50),
    );
    const summaryText = `${graded.correctCount}/${graded.totalCount} correct (${graded.score}/${Number(assessment.maxMarks || 50)} marks)${opts.timedOut ? ' [Timed Out]' : ''}`;
    const watched = Math.max(0, Math.floor(Number(opts.watchedSeconds || 0)));
    const answersJson = {
      myAnswers,
      answers: graded.breakdown,
      correctCount: graded.correctCount,
      totalCount: graded.totalCount,
      videoWatchedSeconds: watched,
      timedOut: Boolean(opts.timedOut),
    };
    const feedbackMsg = `Auto-graded: ${graded.correctCount} of ${graded.totalCount} correct${opts.timedOut ? ' (Time Expired)' : ''}`;
    const isPublished = Boolean(assessment.resultsPublished);
    const nextStatus = isPublished ? 'GRADED' : 'SUBMITTED';

    const submission = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.assignmentSubmission.upsert({
        where: { assessmentId_studentId: { assessmentId: assessment.id, studentId } },
        update: {
          text: summaryText,
          fileId: null,
          answersJson: answersJson as any,
          videoWatchedSeconds: watched,
          lastHeartbeatAt: now,
          submittedAt: now,
          isLate: opts.isLate,
          status: nextStatus,
          score: graded.score,
          feedback: feedbackMsg,
          gradedAt: isPublished ? now : null,
        },
        create: {
          tenantId,
          assessmentId: assessment.id,
          studentId,
          text: summaryText,
          fileId: null,
          answersJson: answersJson as any,
          startedAt: now,
          videoWatchedSeconds: watched,
          lastHeartbeatAt: now,
          submittedAt: now,
          isLate: opts.isLate,
          status: nextStatus,
          score: graded.score,
          feedback: feedbackMsg,
          gradedAt: isPublished ? now : null,
        },
        include: {
          file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
        },
      });

      if (isPublished) {
        await tx.continuousAssessmentMark.upsert({
          where: {
            tenantId_assessmentId_studentId: {
              tenantId,
              assessmentId: assessment.id,
              studentId,
            },
          },
          update: {
            score: graded.score,
            remarks: feedbackMsg,
          },
          create: {
            tenantId,
            assessmentId: assessment.id,
            studentId,
            score: graded.score,
            remarks: feedbackMsg,
          },
        });
      }

      return sub;
    });

    const sanitizedSub = sanitizeStudentSubmission(assessment, submission);
    if (!isPublished) {
      return {
        success: true,
        submitted: true,
        resultsPublished: false,
        timedOut: Boolean(opts.timedOut),
        submission: sanitizedSub,
      };
    }

    return {
      success: true,
      submitted: true,
      resultsPublished: true,
      timedOut: Boolean(opts.timedOut),
      submission: sanitizedSub,
      autoGraded: graded,
    };
  }

  async saveAssessmentProgress(
    tenantId: string,
    assessmentId: string,
    studentId: string,
    dto: { answers?: any; deltaSeconds?: number },
  ) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
    });
    if (!assessment) throw new NotFoundException('Assignment not found.');
    if (
      assessment.submissionType !== 'CBT_QUIZ' &&
      assessment.submissionType !== 'INTERACTIVE_VIDEO'
    ) {
      throw new BadRequestException('Progress tracking is only supported for MCQ Quiz and Interactive Video assessments.');
    }

    await this.assertStudentAssessmentEligibility(tenantId, assessment, studentId);

    const now = new Date();
    let existing = await this.prisma.assignmentSubmission.findUnique({
      where: { assessmentId_studentId: { assessmentId, studentId } },
    });

    if (existing && existing.status !== 'IN_PROGRESS') {
      return {
        alreadySubmitted: true,
        resultsPublished: Boolean(assessment.resultsPublished),
        submission: sanitizeStudentSubmission(assessment, existing),
      };
    }

    if (!existing) {
      existing = await this.prisma.assignmentSubmission.create({
        data: {
          tenantId,
          assessmentId,
          studentId,
          status: 'IN_PROGRESS',
          startedAt: now,
          lastHeartbeatAt: now,
          videoWatchedSeconds: 0,
          answersJson: { myAnswers: {} } as any,
        },
      });
    }

    const mergedAnswers = {
      ...extractStudentAnswerMap(existing.answersJson),
      ...(dto.answers ? extractStudentAnswerMap(dto.answers) : {}),
    };

    // Check server-side timer expiration for CBT_QUIZ
    if (
      assessment.submissionType === 'CBT_QUIZ' &&
      assessment.durationMinutes &&
      existing.startedAt
    ) {
      const deadlineMs =
        new Date(existing.startedAt).getTime() +
        Number(assessment.durationMinutes) * 60 * 1000;
      const remainingSeconds = Math.max(
        0,
        Math.floor((deadlineMs - now.getTime()) / 1000),
      );
      if (remainingSeconds <= 0) {
        const isLate = Boolean(assessment.dueAt && now > assessment.dueAt);
        const finalized = await this.finalizeQuizAttempt(
          tenantId,
          assessment,
          studentId,
          mergedAnswers,
          { isLate, timedOut: true, now },
        );
        return {
          ...finalized,
          expired: true,
          remainingSeconds: 0,
        };
      }
    }

    // Cap video watch delta using elapsed real wall-clock time since last heartbeat
    let nextWatched = Number(existing.videoWatchedSeconds || 0);
    if (assessment.submissionType === 'INTERACTIVE_VIDEO' && dto.deltaSeconds !== undefined) {
      const elapsedSec = existing.lastHeartbeatAt
        ? Math.max(0, Math.floor((now.getTime() - new Date(existing.lastHeartbeatAt).getTime()) / 1000))
        : 0;
      const requestedDelta = Math.max(0, Math.floor(Number(dto.deltaSeconds || 0)));
      const boundedDelta = Math.min(requestedDelta, elapsedSec + 3);
      nextWatched += boundedDelta;
    }

    const updated = await this.prisma.assignmentSubmission.update({
      where: { id: existing.id },
      data: {
        answersJson: {
          ...(existing.answersJson && typeof existing.answersJson === 'object' ? existing.answersJson : {}),
          myAnswers: mergedAnswers,
          videoWatchedSeconds: nextWatched,
        } as any,
        videoWatchedSeconds: nextWatched,
        lastHeartbeatAt: now,
      },
    });

    let remainingSeconds: number | null = null;
    if (assessment.submissionType === 'CBT_QUIZ' && assessment.durationMinutes && updated.startedAt) {
      const deadlineMs =
        new Date(updated.startedAt).getTime() +
        Number(assessment.durationMinutes) * 60 * 1000;
      remainingSeconds = Math.max(0, Math.floor((deadlineMs - now.getTime()) / 1000));
    }

    return {
      success: true,
      remainingSeconds,
      videoWatchedSeconds: updated.videoWatchedSeconds,
      myAnswers: mergedAnswers,
    };
  }

  async submitAssessment(tenantId: string, assessmentId: string, studentId: string, dto: any, user?: any) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
      include: { subject: { select: { id: true, code: true, name: true } } },
    });
    if (!assessment) {
      throw new NotFoundException('Assignment not found.');
    }
    if (assessment.kind !== 'ASSIGNMENT') {
      throw new BadRequestException('Submissions are only accepted for assignments.');
    }
    if (String(assessment.status || '').toUpperCase() !== 'ACTIVE') {
      throw new BadRequestException('This assignment is no longer accepting submissions.');
    }

    await this.assertStudentAssessmentEligibility(tenantId, assessment, studentId);

    const existing = await this.prisma.assignmentSubmission.findUnique({
      where: { assessmentId_studentId: { assessmentId, studentId } },
    });
    if (existing?.status === 'GRADED') {
      throw new BadRequestException('This assignment has already been graded and cannot be resubmitted.');
    }
    if (
      (assessment.submissionType === 'CBT_QUIZ' || assessment.submissionType === 'INTERACTIVE_VIDEO') &&
      existing?.status === 'SUBMITTED'
    ) {
      throw new BadRequestException('You have already submitted this assessment.');
    }

    const now = new Date();
    let isLate = false;
    if (assessment.dueAt && now > assessment.dueAt) {
      if (!assessment.allowLateSubmission) {
        throw new BadRequestException('The due date for this assignment has passed.');
      }
      isLate = true;
    }

    if (assessment.submissionType === 'CBT_QUIZ' || assessment.submissionType === 'INTERACTIVE_VIDEO') {
      let submittedAnswers = dto.answers;
      let timedOut = false;

      if (assessment.submissionType === 'CBT_QUIZ' && assessment.durationMinutes) {
        if (!existing?.startedAt) {
          throw new BadRequestException('Quiz session was not initialized. Please reload and try again.');
        }
        const deadlineMs =
          new Date(existing.startedAt).getTime() +
          Number(assessment.durationMinutes) * 60 * 1000;
        // 15-second grace buffer for automatic submission in transit; beyond that lock to saved server draft
        if (now.getTime() > deadlineMs + 15_000) {
          timedOut = true;
          submittedAnswers = extractStudentAnswerMap(existing.answersJson);
        }
      }

      let serverWatchedSeconds = Number(existing?.videoWatchedSeconds || 0);
      if (assessment.submissionType === 'INTERACTIVE_VIDEO') {
        const elapsedSinceBeat = existing?.lastHeartbeatAt
          ? Math.max(0, Math.floor((now.getTime() - new Date(existing.lastHeartbeatAt).getTime()) / 1000))
          : 0;
        const clientClaim = Math.max(0, Math.floor(Number(dto.videoWatchedSeconds || 0)));
        const tailDelta = Math.min(Math.max(0, clientClaim - serverWatchedSeconds), elapsedSinceBeat + 4);
        serverWatchedSeconds += tailDelta;

        const answerMap = extractStudentAnswerMap(submittedAnswers);
        const checkpoints = Array.isArray(assessment.quizConfigJson) ? assessment.quizConfigJson : [];
        let maxAnsweredPauseSec = 0;
        checkpoints.forEach((cp: any, idx: number) => {
          const cpId = String(cp?.id || `q-${idx + 1}`);
          if (answerMap[cpId] !== undefined) {
            maxAnsweredPauseSec = Math.max(maxAnsweredPauseSec, Number(cp?.pauseAtSeconds || 0));
          }
        });
        if (maxAnsweredPauseSec > 0 && serverWatchedSeconds + 5 < maxAnsweredPauseSec) {
          throw new BadRequestException(
            'Please watch the video through each checkpoint without skipping ahead before submitting.',
          );
        }
      }

      return this.finalizeQuizAttempt(
        tenantId,
        assessment,
        studentId,
        submittedAnswers,
        {
          isLate,
          watchedSeconds: serverWatchedSeconds,
          timedOut,
          now,
        },
      );
    }

    const text = dto.text !== undefined ? String(dto.text || '').trim() : (dto.essayText ? String(dto.essayText).trim() : null);
    const fileId = dto.fileId || null;

    if (assessment.submissionType === 'TEXT' && !text) {
      throw new BadRequestException('Text response is required for this assignment.');
    }
    if (assessment.submissionType === 'FILE' && !fileId) {
      throw new BadRequestException('A file upload is required for this assignment.');
    }
    if (!text && !fileId) {
      throw new BadRequestException('Please provide text or upload a file to submit.');
    }

    if (fileId) {
      const userId = user?.id || user?.userId || user?.sub;
      const stored = await this.prisma.storedFile.findFirst({
        where: { id: fileId, tenantId, purpose: 'submission' },
      });
      if (!stored) {
        throw new BadRequestException('Uploaded submission file not found.');
      }
      if (userId && stored.uploadedByUserId !== userId) {
        throw new ForbiddenException('You can only attach files that you uploaded.');
      }
    }

    // Phase 2: any member submits for the whole group (saved once per member).
    if (assessment.isGroupAssignment && assessment.groupSetId && this.learning) {
      return this.learning.submitForGroup(tenantId, assessment, studentId, { text: text || null, fileId: fileId || null, isLate, now });
    }

    const submission = await this.prisma.assignmentSubmission.upsert({
      where: { assessmentId_studentId: { assessmentId, studentId } },
      update: {
        text: text || null,
        fileId: fileId || null,
        submittedAt: now,
        isLate,
        status: 'SUBMITTED',
      },
      create: {
        tenantId,
        assessmentId,
        studentId,
        text: text || null,
        fileId: fileId || null,
        submittedAt: now,
        isLate,
        status: 'SUBMITTED',
      },
      include: {
        file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
      },
    });

    return {
      success: true,
      submission,
    };
  }

  async getStudentSubmission(tenantId: string, assessmentId: string, studentId: string) {
    const assessment = await this.prisma.continuousAssessment.findFirst({
      where: { id: assessmentId, tenantId },
      include: {
        subject: { select: { id: true, code: true, name: true } },
        section: { select: { id: true, name: true } },
        cohort: { select: { id: true, name: true } },
      },
    });
    if (!assessment) throw new NotFoundException('Assignment not found.');

    let submission = await this.prisma.assignmentSubmission.findUnique({
      where: { assessmentId_studentId: { assessmentId, studentId } },
      include: {
        file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
      },
    });

    const isQuizOrVideo =
      assessment.submissionType === 'CBT_QUIZ' ||
      assessment.submissionType === 'INTERACTIVE_VIDEO';
    const now = new Date();
    let remainingSeconds: number | null = null;

    if (isQuizOrVideo) {
      await this.assertStudentAssessmentEligibility(tenantId, assessment, studentId);

      const canStartAttempt =
        !submission &&
        String(assessment.status || '').toUpperCase() === 'ACTIVE' &&
        (!assessment.dueAt || now <= assessment.dueAt || Boolean(assessment.allowLateSubmission));

      if (canStartAttempt) {
        submission = await this.prisma.assignmentSubmission.create({
          data: {
            tenantId,
            assessmentId,
            studentId,
            status: 'IN_PROGRESS',
            startedAt: now,
            lastHeartbeatAt: now,
            videoWatchedSeconds: 0,
            answersJson: { myAnswers: {} } as any,
          },
          include: {
            file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
          },
        });
      }

      if (
        submission &&
        submission.status === 'IN_PROGRESS' &&
        assessment.submissionType === 'CBT_QUIZ' &&
        assessment.durationMinutes &&
        submission.startedAt
      ) {
        const deadlineMs =
          new Date(submission.startedAt).getTime() +
          Number(assessment.durationMinutes) * 60 * 1000;
        remainingSeconds = Math.max(0, Math.floor((deadlineMs - now.getTime()) / 1000));

        if (remainingSeconds <= 0) {
          const isLate = Boolean(assessment.dueAt && now > assessment.dueAt);
          const finalized = await this.finalizeQuizAttempt(
            tenantId,
            assessment,
            studentId,
            extractStudentAnswerMap(submission.answersJson),
            { isLate, timedOut: true, now },
          );
          submission = finalized.submission;
          remainingSeconds = 0;
        }
      }
    }

    const canSeeResults = canStudentViewQuizResults(assessment, submission?.status);
    const sanitizedAssessment = {
      ...assessment,
      quizConfigJson: sanitizeQuizConfigForStudent(assessment.quizConfigJson, canSeeResults),
    };

    // Phase 2: the student's group (with names) and who submitted for it.
    let group: any = null;
    let submittedBy: string | null = null;
    if (assessment.isGroupAssignment && assessment.groupSetId && this.learning) {
      const g = await this.learning.findStudentGroup(tenantId, assessment.groupSetId, studentId);
      if (g) {
        const people = await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: g.memberIds } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } });
        group = { id: g.id, name: g.name, members: people.map((p) => ({ id: p.id, rollNumber: p.rollNumber, name: `${p.firstName} ${p.lastName || ''}`.trim(), isMe: p.id === studentId })) };
      }
      const byId = (submission as any)?.submittedByStudentId;
      if (byId) {
        const p = await this.prisma.studentProfile.findFirst({ where: { tenantId, id: byId }, select: { firstName: true, lastName: true } });
        submittedBy = p ? `${p.firstName} ${p.lastName || ''}`.trim() : null;
      }
    }

    return {
      assessment: sanitizedAssessment,
      submission: sanitizeStudentSubmission(assessment, submission),
      remainingSeconds,
      resultsPublished: Boolean(assessment.resultsPublished),
      ...(assessment.isGroupAssignment ? { group, submittedBy } : {}),
    };
  }
}
