import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { seedStandardAccessGroups } from '../../common/constants/standard-access-groups';
import { AccessService } from '../../common/access/access.service';
import { ALL_PERMISSION_IDS, sanitizePermissions } from '../../common/access/permission-catalog';
import { STANDARD_PROGRAM_OUTCOMES, getStandardOutcomesForProgram } from '../obe/obe.service';
import { AuditService } from '../../common/audit/audit.service';
import { assertSameTenant } from '../../common/tenant-scope';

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

    const created = await this.prisma.department.create({
      data: {
        tenantId,
        code,
        name: dto.name,
        headOfDepartment: dto.headOfDepartment || null,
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
    const updated = await this.prisma.department.update({
      where: { id },
      data: {
        name: dto.name,
        code: dto.code ? dto.code.toUpperCase().trim() : undefined,
        headOfDepartment: dto.headOfDepartment,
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

    const program = await this.prisma.program.create({
      data: {
        tenantId,
        departmentId: dto.departmentId,
        code,
        name: dto.name,
        type: dto.type || 'UG',
        durationYears: dto.durationYears ? Number(dto.durationYears) : 4,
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
    const updated = await this.prisma.program.update({
      where: { id },
      data: {
        departmentId: dto.departmentId || program.departmentId,
        code: dto.code ? dto.code.toUpperCase().trim() : program.code,
        name: dto.name || program.name,
        type: dto.type || program.type,
        durationYears: dto.durationYears ? Number(dto.durationYears) : program.durationYears,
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
      fields: ['departmentId', 'code', 'name', 'type', 'durationYears'],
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

    const created = await this.prisma.academicYear.create({
      data: {
        tenantId,
        name: dto.name.trim(),
        startDate: new Date(dto.startDate),
        endDate: new Date(dto.endDate),
        status: dto.status || 'active',
      },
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
    const updated = await this.prisma.academicYear.update({
      where: { id },
      data: {
        name: dto.name ? dto.name.trim() : year.name,
        startDate: dto.startDate ? new Date(dto.startDate) : year.startDate,
        endDate: dto.endDate ? new Date(dto.endDate) : year.endDate,
        status: dto.status || year.status,
      },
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
        sections: true,
      },
      orderBy: { createdAt: 'desc' },
    });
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

    const cohort = await this.prisma.cohort.create({
      data: {
        tenantId,
        programId: dto.programId,
        academicYearId: dto.academicYearId || null,
        name: dto.name,
        semesterName: dto.semesterName || 'Semester 1',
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
      include: { sections: true, program: true },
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
    const updated = await this.prisma.cohort.update({
      where: { id },
      data: {
        name: dto.name !== undefined ? dto.name : cohort.name,
        programId: dto.programId !== undefined ? dto.programId : cohort.programId,
        academicYearId: dto.academicYearId !== undefined ? dto.academicYearId : cohort.academicYearId,
        semesterName: dto.semesterName !== undefined ? dto.semesterName : cohort.semesterName,
        status: dto.status !== undefined ? dto.status : cohort.status,
      },
      include: { sections: true, program: true, academicYear: true },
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
    return this.prisma.section.findMany({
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
    });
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
        description: dto.description || '',
        status: dto.status || 'active',
      },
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
        description: dto.description !== undefined ? dto.description : reg.description,
        status: dto.status || reg.status,
      },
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
    const count = await this.prisma.timetableSlot.count({ where: { tenantId } });
    if (count === 0) {
      // Ensure periods exist first
      await this.getTimetablePeriods(tenantId);
      const [periods, cohort, section, subject, staff] = await Promise.all([
        this.prisma.timetablePeriod.findMany({ where: { tenantId }, orderBy: { periodNumber: 'asc' } }),
        this.prisma.cohort.findFirst({ where: { tenantId } }),
        this.prisma.section.findFirst({ where: { tenantId } }),
        this.prisma.subject.findFirst({ where: { tenantId } }),
        this.prisma.staffProfile.findFirst({ where: { tenantId } }),
      ]);

      const teachingPeriods = periods.filter((p) => !p.isBreak);
      if (teachingPeriods.length > 0 && subject) {
        const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const slotsToCreate = [];
        for (let i = 0; i < days.length; i++) {
          const day = days[i];
          const p1 = teachingPeriods[i % teachingPeriods.length];
          const p2 = teachingPeriods[(i + 2) % teachingPeriods.length];
          slotsToCreate.push({
            tenantId,
            day,
            periodId: p1.id,
            cohortId: cohort?.id || null,
            sectionId: section?.id || null,
            subjectId: subject.id,
            staffId: staff?.id || null,
            room: `Lecture Hall ${101 + i}`,
          });
          if (p2 && p2.id !== p1.id) {
            slotsToCreate.push({
              tenantId,
              day,
              periodId: p2.id,
              cohortId: cohort?.id || null,
              sectionId: section?.id || null,
              subjectId: subject.id,
              staffId: staff?.id || null,
              room: `Lab Room ${201 + i}`,
            });
          }
        }
        await this.prisma.timetableSlot.createMany({ data: slotsToCreate });
      }
    }

    const where: any = { tenantId };
    if (query?.sectionId) where.sectionId = query.sectionId;
    if (query?.cohortId) where.cohortId = query.cohortId;

    return this.prisma.timetableSlot.findMany({
      where,
      include: {
        period: true,
        subject: true,
        staff: true,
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

  // --- STUDY MATERIALS ---
  async getStudyMaterials(tenantId: string, query?: { subjectId?: string }) {
    const where: any = { tenantId };
    if (query?.subjectId) where.subjectId = query.subjectId;
    return this.prisma.studyMaterial.findMany({
      where,
      include: { subject: true, cohort: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createStudyMaterial(tenantId: string, dto: any) {
    const created = await this.prisma.studyMaterial.create({
      data: {
        tenantId,
        subjectId: dto.subjectId,
        cohortId: dto.cohortId || null,
        title: dto.title,
        description: dto.description || '',
        type: dto.type || 'PDF',
        fileUrl: dto.fileUrl || dto.url || '',
        fileName: dto.fileName || dto.file_name || '',
        uploadedBy: dto.uploadedBy || 'Academic Faculty',
        status: dto.status || 'active',
      },
      include: { subject: true },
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

  async deleteStudyMaterial(tenantId: string, id: string) {
    const mat = await this.prisma.studyMaterial.findFirst({ where: { id, tenantId } });
    if (!mat) throw new NotFoundException('Material not found.');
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

  async updateStudyMaterial(tenantId: string, id: string, dto: any) {
    const mat = await this.prisma.studyMaterial.findFirst({ where: { id, tenantId } });
    if (!mat) throw new NotFoundException('Material not found.');
    const updated = await this.prisma.studyMaterial.update({
      where: { id },
      data: {
        ...(dto.subjectId && { subjectId: dto.subjectId }),
        ...(dto.cohortId !== undefined && { cohortId: dto.cohortId }),
        ...(dto.title && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.type && { type: dto.type }),
        ...(dto.fileUrl !== undefined && { fileUrl: dto.fileUrl || dto.url }),
        ...(dto.fileName !== undefined && { fileName: dto.fileName || dto.file_name }),
        ...(dto.status && { status: dto.status }),
      },
      include: { subject: true },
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
  async getAssessments(tenantId: string, query?: { subjectId?: string; cohortName?: string }) {
    const where: any = { tenantId };
    if (query?.subjectId && query.subjectId !== 'ALL') where.subjectId = query.subjectId;
    if (query?.cohortName && query.cohortName !== 'ALL') where.cohortName = query.cohortName;

    return this.prisma.continuousAssessment.findMany({
      where,
      include: {
        subject: { select: { id: true, name: true, code: true, departmentId: true } },
        _count: { select: { marks: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createAssessment(tenantId: string, dto: any) {
    const created = await this.prisma.continuousAssessment.create({
      data: {
        tenantId,
        subjectId: dto.subjectId,
        name: dto.name || dto.title || 'Course Assignment',
        cohortName: dto.cohortName || dto.cohort_name || 'General Batch',
        examType: dto.examType || dto.type || 'Assignment',
        maxMarks: dto.maxMarks ? parseFloat(String(dto.maxMarks)) : 50.0,
        weightage: dto.weightage ? parseFloat(String(dto.weightage)) : 20.0,
        assessmentDate: dto.assessmentDate || dto.dueDate ? new Date(dto.assessmentDate || dto.dueDate) : new Date(),
        status: dto.status || 'ACTIVE',
      },
      include: { subject: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'Assessments',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Assessment: ${created.name} (${created.subject?.code || ''})`,
    });
    return created;
  }

  async updateAssessment(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.continuousAssessment.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Assessment not found.');

    const updated = await this.prisma.continuousAssessment.update({
      where: { id },
      data: {
        name: dto.name || dto.title || existing.name,
        cohortName: dto.cohortName || dto.cohort_name || existing.cohortName,
        examType: dto.examType || dto.type || existing.examType,
        maxMarks: dto.maxMarks ? parseFloat(String(dto.maxMarks)) : existing.maxMarks,
        weightage: dto.weightage ? parseFloat(String(dto.weightage)) : existing.weightage,
        assessmentDate: dto.assessmentDate || dto.dueDate ? new Date(dto.assessmentDate || dto.dueDate) : existing.assessmentDate,
        status: dto.status || existing.status,
      },
      include: { subject: true },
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

  async deleteAssessment(tenantId: string, id: string) {
    const existing = await this.prisma.continuousAssessment.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Assessment not found.');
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

  async saveAssessmentMarks(tenantId: string, assessmentId: string, marks: Array<{
    studentId: string;
    score: number;
    remarks?: string;
  }>) {
    const ops = marks.map((m) => {
      const scoreVal = Number(m.score) || 0;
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
          remarks: m.remarks || null,
        },
        create: {
          tenantId,
          assessmentId,
          studentId: m.studentId,
          score: scoreVal,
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

  async submitAssessment(tenantId: string, assessmentId: string, studentId: string, dto: any, userRole?: string) {
    let isDbAssessment = false;
    try {
      const assessment = await this.prisma.continuousAssessment.findFirst({
        where: { id: assessmentId, tenantId },
      });
      isDbAssessment = !!assessment;
    } catch {}

    const isStudent = (userRole || '').toUpperCase() === 'STUDENT';
    const submissionRemarks = dto.remarks || (dto.essayText ? `Submitted essay (${dto.essayText.length} chars). ${dto.fileName || ''}` : `Uploaded deliverable: ${dto.fileName || 'Archive'}`);

    if (isDbAssessment) {
      const existing = await this.prisma.continuousAssessmentMark.findUnique({
        where: {
          tenantId_assessmentId_studentId: {
            tenantId,
            assessmentId,
            studentId,
          },
        },
      });

      // Students cannot self-grade; marks are assigned by faculty
      const assignedScore = isStudent ? (existing?.score ?? null) : (dto.score !== undefined ? Number(dto.score) : null);

      return this.prisma.continuousAssessmentMark.upsert({
        where: {
          tenantId_assessmentId_studentId: {
            tenantId,
            assessmentId,
            studentId,
          },
        },
        update: {
          score: assignedScore,
          remarks: submissionRemarks,
        },
        create: {
          tenantId,
          assessmentId,
          studentId,
          score: assignedScore,
          remarks: submissionRemarks,
        },
      });
    }

    const key = `${tenantId}:assessment_submission:${studentId}:${assessmentId}`;
    const payload = {
      tenantId,
      studentId,
      assessmentId,
      submittedAt: new Date().toISOString(),
      fileName: dto.fileName || null,
      essayText: dto.essayText || null,
      remarks: submissionRemarks,
      score: isStudent ? null : (dto.score !== undefined ? Number(dto.score) : null),
      status: 'Submitted',
    };

    await this.prisma.platformSetting.upsert({
      where: { key },
      update: { value: payload },
      create: { key, value: payload },
    });

    return {
      success: true,
      submission: payload,
    };
  }

  async getStudentSubmission(tenantId: string, assessmentId: string, studentId: string) {
    try {
      const mark = await this.prisma.continuousAssessmentMark.findFirst({
        where: { tenantId, assessmentId, studentId },
      });
      if (mark) return mark;
    } catch {}

    const key = `${tenantId}:assessment_submission:${studentId}:${assessmentId}`;
    const setting = await this.prisma.platformSetting.findUnique({
      where: { key },
    });
    return setting?.value || null;
  }
}
