import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { seedStandardAccessGroups } from '../../common/constants/standard-access-groups';
import { AccessService } from '../../common/access/access.service';
import { ALL_PERMISSION_IDS, sanitizePermissions } from '../../common/access/permission-catalog';
import { STANDARD_PROGRAM_OUTCOMES, getStandardOutcomesForProgram } from '../obe/obe.service';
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

@Injectable()
export class AcademicsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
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
    const code = dto.code.toUpperCase().trim();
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
      },
      orderBy: { code: 'asc' },
    });

    // Auto-heal any mismatched outcomes (e.g. MBA seeded with Engineering outcomes from initial template)
    for (const prog of programs) {
      const isManagement = /MBA|PGDM|MANAGEMENT|BBA|BUSINESS/i.test(`${prog.code} ${prog.name} ${prog.department?.name || ''}`);
      if (isManagement && prog.programOutcomes.some(po => po.title === 'Engineering Knowledge' || po.code === 'PO12')) {
        try {
          await this.prisma.programOutcome.deleteMany({
            where: { tenantId, programId: prog.id },
          });
          const template = getStandardOutcomesForProgram(prog);
          await this.prisma.programOutcome.createMany({
            data: template.map(po => ({
              tenantId,
              programId: prog.id,
              code: po.code,
              title: po.title,
              description: po.description,
            })),
            skipDuplicates: true,
          });
          prog.programOutcomes = await this.prisma.programOutcome.findMany({
            where: { tenantId, programId: prog.id },
            orderBy: { code: 'asc' },
          });
        } catch (e) {
          console.warn('Program outcome auto-heal note:', e);
        }
      }
    }

    return programs;
  }

  async createProgram(tenantId: string, dto: any) {
    const code = dto.code.trim();
    const existing = await this.prisma.program.findUnique({
      where: { tenantId_code: { tenantId, code } },
    });
    if (existing) {
      throw new ConflictException(`Program with code "${code}" already exists.`);
    }
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['department', dto.departmentId, 'Department']]);

    const program = await this.prisma.program.create({
      data: {
        tenantId,
        departmentId: dto.departmentId,
        code,
        name: dto.name,
        type: dto.type || 'UG',
        durationYears: dto.durationYears ? Number(dto.durationYears) : 4,
        termType: String(dto.termType || 'SEMESTER').toUpperCase() === 'ANNUAL' ? 'ANNUAL' : 'SEMESTER',
        pos: dto.pos || null,
        status: 'active',
      },
      include: { department: true },
    });

    // Auto-seed discipline-specific standard accreditation POs & PSOs into database for this new program
    try {
      const template = getStandardOutcomesForProgram(program);
      const outcomesData = template.map((po) => ({
        tenantId,
        programId: program.id,
        code: po.code,
        title: po.title,
        description: po.description,
      }));
      await this.prisma.programOutcome.createMany({
        data: outcomesData,
        skipDuplicates: true,
      });
    } catch (seedErr) {
      console.warn('Program standard PO auto-seed note:', seedErr);
    }

    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Programs',
      action: 'CREATE',
      recordId: program.id,
      recordLabel: `Program: ${program.code} - ${program.name}`,
    });

    return program;
  }

  async updateProgram(tenantId: string, id: string, dto: any) {
    const program = await this.prisma.program.findFirst({ where: { id, tenantId } });
    if (!program) throw new NotFoundException(`Program not found.`);
    // Linked records must belong to this institution.
    await assertSameTenant(this.prisma, tenantId, [['department', dto.departmentId || program.departmentId, 'Department']]);
    const updated = await this.prisma.program.update({
      where: { id },
      data: {
        departmentId: dto.departmentId || program.departmentId,
        code: dto.code ? dto.code.toUpperCase().trim() : program.code,
        name: dto.name || program.name,
        type: dto.type || program.type,
        durationYears: dto.durationYears ? Number(dto.durationYears) : program.durationYears,
        termType: dto.termType
          ? (String(dto.termType).toUpperCase() === 'ANNUAL' ? 'ANNUAL' : 'SEMESTER')
          : (program as any).termType || 'SEMESTER',
      },
      include: { department: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Academics',
      subModule: 'Programs',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Program: ${updated.code} - ${updated.name}`,
      before: program,
      after: updated,
      fields: ['departmentId', 'code', 'name', 'type', 'durationYears', 'termType'],
    });
    return updated;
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
    return sections.map((s) => ({
      ...s,
      _count: { students: countMap.get(s.id) || 0 },
    }));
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
    const existingSection = await this.prisma.section.findFirst({
      where: {
        tenantId,
        cohortId,
        name: { equals: sectionName, mode: 'insensitive' },
      },
    });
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
      const duplicate = await this.prisma.section.findFirst({
        where: {
          tenantId,
          cohortId: targetCohortId,
          name: { equals: sectionName, mode: 'insensitive' },
          id: { not: id },
        },
      });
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
        startYear: dto.startYear ? Number(dto.startYear) : 2026,
        totalCredits: dto.totalCredits ? Number(dto.totalCredits) : 160,
        passPercentage: dto.passPercentage ? Number(dto.passPercentage) : 40.0,
        yearEndCreditRulePct: dto.yearEndCreditRulePct !== undefined && dto.yearEndCreditRulePct !== '' && dto.yearEndCreditRulePct !== null ? Number(dto.yearEndCreditRulePct) : null,
        maxBacklogsToPromote: dto.maxBacklogsToPromote !== undefined && dto.maxBacklogsToPromote !== '' && dto.maxBacklogsToPromote !== null ? Number(dto.maxBacklogsToPromote) : null,
        detainedPolicy: dto.detainedPolicy || 'JUNIOR_BATCH',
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
      fields: ['code', 'name', 'startYear', 'totalCredits', 'passPercentage', 'status'],
    });
    return updated;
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

  async getTimetableSlots(tenantId: string, query?: { sectionId?: string; cohortId?: string }) {
    // Ensure periods exist first, without fabricating fake timetable slots or rooms
    await this.getTimetablePeriods(tenantId);

    const where: any = { tenantId };
    if (query?.sectionId) where.sectionId = query.sectionId;
    if (query?.cohortId) where.cohortId = query.cohortId;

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

    if (dto.id) {
      const existingSlot = await this.prisma.timetableSlot.findFirst({ where: { id: dto.id, tenantId } });
      if (!existingSlot) {
        throw new NotFoundException('Timetable slot not found in your institution.');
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

    const created = await this.prisma.continuousAssessment.create({
      data: {
        tenantId,
        subjectId: subjectId!,
        cohortId,
        sectionId,
        createdByStaffId,
        name: dto.name || dto.title || 'Course Assignment',
        cohortName,
        kind,
        examType: dto.examType || dto.type || (kind === 'ASSIGNMENT' ? 'Assignment' : 'Internal Assessment'),
        description: dto.description || null,
        maxMarks: dto.maxMarks ? parseFloat(String(dto.maxMarks)) : 50.0,
        weightage: dto.weightage ? parseFloat(String(dto.weightage)) : 20.0,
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

    const updated = await this.prisma.continuousAssessment.update({
      where: { id },
      data: {
        name: dto.name || dto.title || existing.name,
        cohortName: dto.cohortName || dto.cohort_name || existing.cohortName,
        examType: dto.examType || dto.type || existing.examType,
        description: dto.description !== undefined ? dto.description : existing.description,
        maxMarks: dto.maxMarks ? parseFloat(String(dto.maxMarks)) : existing.maxMarks,
        weightage: dto.weightage ? parseFloat(String(dto.weightage)) : existing.weightage,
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
      };
    });

    return { assessment, submissions: rows };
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
    if (!staff) {
      throw new ForbiddenException('Only the allocated faculty member can grade this submission.');
    }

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

    const numericScore = Number(dto.score);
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
          gradedByStaffId: staff.id,
          gradedAt: now,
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

    return {
      assessment: sanitizedAssessment,
      submission: sanitizeStudentSubmission(assessment, submission),
      remainingSeconds,
      resultsPublished: Boolean(assessment.resultsPublished),
    };
  }
}
