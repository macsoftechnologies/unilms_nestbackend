import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';

export const STANDARD_ENGINEERING_OUTCOMES = [
  { code: 'PO1', title: 'Engineering Knowledge', description: 'Apply mathematics, natural sciences, and engineering fundamentals to solve complex engineering problems.' },
  { code: 'PO2', title: 'Problem Analysis', description: 'Identify, formulate, review research literature, and analyze complex engineering problems reaching substantiated conclusions.' },
  { code: 'PO3', title: 'Design & Development', description: 'Design solutions for complex problems and design system components or processes that meet specified public and safety needs.' },
  { code: 'PO4', title: 'Complex Investigations', description: 'Use research-based knowledge and research methods including design of experiments and data analysis to synthesize conclusions.' },
  { code: 'PO5', title: 'Modern Tool Usage', description: 'Create, select, and apply appropriate techniques, resources, and modern engineering and IT tools to complex activities.' },
  { code: 'PO6', title: 'The Engineer and Society', description: 'Apply reasoning informed by contextual knowledge to assess societal, health, safety, legal, and cultural responsibilities.' },
  { code: 'PO7', title: 'Environment & Sustainability', description: 'Understand the impact of professional engineering solutions in societal and environmental contexts, and demonstrate knowledge of sustainable development.' },
  { code: 'PO8', title: 'Ethics & Professionalism', description: 'Apply ethical principles and commit to professional ethics, responsibilities, and norms of engineering practice.' },
  { code: 'PO9', title: 'Individual and Team Work', description: 'Function effectively as an individual, and as a member or leader in diverse teams, and in multidisciplinary settings.' },
  { code: 'PO10', title: 'Communication', description: 'Communicate effectively on complex engineering activities through technical reports, documentation, and presentations.' },
  { code: 'PO11', title: 'Project Management & Finance', description: 'Demonstrate knowledge and understanding of engineering and management principles and apply them to manage projects.' },
  { code: 'PO12', title: 'Life-long Learning', description: 'Recognize the need for, and have the preparation and ability to engage in independent and life-long learning.' },
  { code: 'PSO1', title: 'Core Technical Competency', description: 'Formulate algorithms, data models, and scalable architectures for production computing environments.' },
  { code: 'PSO2', title: 'Applied Innovation & Cloud Systems', description: 'Apply modern cloud platforms, distributed systems, and intelligent tooling to deliver real-world software solutions.' }
];

export const STANDARD_MANAGEMENT_OUTCOMES = [
  { code: 'PO1', title: 'Business Domain Knowledge', description: 'Apply fundamental concepts, principles, and theories of management, economics, finance, marketing, and organizational dynamics to solve enterprise challenges.' },
  { code: 'PO2', title: 'Critical Thinking & Business Analytics', description: 'Evaluate complex business scenarios and formulate data-driven decisions using quantitative methods, business intelligence, and analytical acumen.' },
  { code: 'PO3', title: 'Leadership & Team Dynamics', description: 'Demonstrate collaborative competencies, emotional intelligence, and leadership agility in managing multi-disciplinary and culturally diverse teams.' },
  { code: 'PO4', title: 'Strategic & Global Perspective', description: 'Analyze changing socio-economic environments and formulate competitive business strategies across domestic and international markets.' },
  { code: 'PO5', title: 'Business Communication & Negotiation', description: 'Communicate complex managerial concepts persuasively through professional corporate reports, executive presentations, and cross-functional negotiations.' },
  { code: 'PO6', title: 'Ethics, Governance & CSR', description: 'Practice ethical decision-making, adhere to corporate governance principles, and champion social responsibility and environmental sustainability in business.' },
  { code: 'PO7', title: 'Innovation & Entrepreneurship', description: 'Identify emerging market opportunities, conceptualize scalable business models, and foster corporate intrapreneurship and new venture creation.' },
  { code: 'PO8', title: 'Life-long Learning & Executive Agility', description: 'Commit to continuous professional development, executive learning, and adaptability in rapidly evolving global industry landscapes.' },
  { code: 'PSO1', title: 'Financial & Strategic Acumen', description: 'Formulate capital budgeting decisions, corporate valuations, investment portfolios, risk hedges, and regulatory compliance strategies.' },
  { code: 'PSO2', title: 'Digital Transformation & Supply Chain Operations', description: 'Leverage enterprise cloud ecosystems (ERP/CRM), digital marketing, and lean logistics to optimize end-to-end organizational operations.' }
];

export const STANDARD_PHARMACY_OUTCOMES = [
  { code: 'PO1', title: 'Pharmacy Knowledge', description: 'Possess knowledge and comprehension of core pharmaceutical sciences, pharmacology, medicinal chemistry, and pharmaceutics.' },
  { code: 'PO2', title: 'Planning Abilities & Formulation Design', description: 'Design, formulate, and manufacture drug delivery systems meeting quality and regulatory specifications.' },
  { code: 'PO3', title: 'Problem Analysis', description: 'Utilize analytical thinking to evaluate dosage calculations, drug incompatibilities, and drug interactions.' },
  { code: 'PO4', title: 'Modern Tool Usage', description: 'Select and apply modern analytical instrumentation (HPLC, GC-MS, spectroscopy) for pharmaceutical quality testing.' },
  { code: 'PO5', title: 'Leadership & Teamwork', description: 'Demonstrate team leadership in pharmacy operations, clinical trial teams, and industrial production units.' },
  { code: 'PO6', title: 'Professional Identity', description: 'Understand, analyze, and communicate the value of the pharmacy profession in healthcare delivery systems.' },
  { code: 'PO7', title: 'Pharmaceutical Ethics', description: 'Honor human dignity and apply ethical principles in dispensing, clinical research, and pharmacy practice.' },
  { code: 'PO8', title: 'Communication Skills', description: 'Counsel patients and liaise with healthcare professionals regarding drug regimens and therapeutic outcomes.' },
  { code: 'PO9', title: 'The Pharmacist and Society', description: 'Apply contextual reasoning to assess public health issues, pharmacovigilance, and patient safety.' },
  { code: 'PO10', title: 'Environment & Sustainability', description: 'Understand the impact of pharmaceutical manufacturing waste and practice green chemistry principles.' },
  { code: 'PO11', title: 'Life-long Learning', description: 'Keep abreast of advances in clinical therapeutics, biopharmaceutics, and global regulatory compliance.' },
  { code: 'PSO1', title: 'Hospital & Clinical Pharmacy Care', description: 'Deliver evidence-based clinical pharmacy care, pharmacotherapy reviews, and therapeutic drug monitoring.' },
  { code: 'PSO2', title: 'Drug Regulatory Affairs & Industrial QC', description: 'Prepare regulatory dossiers (CTD/eCTD) and oversee cGMP compliance in industrial formulation units.' }
];

export const STANDARD_GENERAL_OUTCOMES = [
  { code: 'PO1', title: 'Disciplinary Knowledge', description: 'Demonstrate comprehensive knowledge and coherent understanding of the chosen academic discipline.' },
  { code: 'PO2', title: 'Critical Thinking & Inquiry', description: 'Apply critical evaluation, rational skepticism, and evidence-based argument to complex issues.' },
  { code: 'PO3', title: 'Analytical & Quantitative Reasoning', description: 'Interpret empirical data, scientific literature, and quantitative trends to substantiate conclusions.' },
  { code: 'PO4', title: 'Digital Literacy & Communication', description: 'Present complex information effectively across digital media, formal reports, and public discourse.' },
  { code: 'PO5', title: 'Ethics & Social Values', description: 'Uphold integrity, cultural empathy, and civic responsibility in scholarly and community endeavors.' },
  { code: 'PO6', title: 'Self-Directed & Life-long Learning', description: 'Demonstrate the capacity for independent research and lifelong intellectual development.' },
  { code: 'PSO1', title: 'Applied Domain Investigation', description: 'Execute rigorous domain-specific research methodologies to address societal and market needs.' },
  { code: 'PSO2', title: 'Professional Practical Skill', description: 'Apply practical skills, specialized software, and professional practices for career readiness.' }
];

export const STANDARD_PROGRAM_OUTCOMES = STANDARD_ENGINEERING_OUTCOMES;

export function getStandardOutcomesForProgram(program?: {
  code?: string;
  name?: string;
  type?: string;
  department?: { code?: string; name?: string };
}) {
  if (!program) return STANDARD_ENGINEERING_OUTCOMES;
  const text = `${program.code || ''} ${program.name || ''} ${program.type || ''} ${program.department?.name || ''} ${program.department?.code || ''}`.toUpperCase();

  if (text.includes('MBA') || text.includes('PGDM') || text.includes('MANAGEMENT') || text.includes('BBA') || text.includes('BUSINESS')) {
    return STANDARD_MANAGEMENT_OUTCOMES;
  }
  if (text.includes('PHARM') || text.includes('PHARMA') || text.includes('CLINICAL PHARM')) {
    return STANDARD_PHARMACY_OUTCOMES;
  }
  if (text.includes('B.COM') || text.includes('BCOM') || text.includes('M.COM') || text.includes('MCOM') || text.includes('B.A') || text.includes('ARTS') || text.includes('COMMERCE')) {
    return STANDARD_GENERAL_OUTCOMES;
  }
  return STANDARD_ENGINEERING_OUTCOMES;
}

@Injectable()
export class ObeService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  private async getFacultyObeScope(tenantId: string, user?: any): Promise<{
    programIds: string[];
    subjectIds: string[];
  } | null> {
    if (!user) return null;
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin)) {
      return null;
    }

    const userId = user?.id || user?.userId || user?.sub;
    if (role === 'STUDENT' || role === 'PARENT') {
      // Students (and parents) may read the outcomes of their own program only.
      const profiles = await this.prisma.studentProfile.findMany({
        where: role === 'STUDENT' ? { tenantId, userId } : { tenantId, parentProfiles: { some: { userId } } },
        select: { programId: true },
      });
      const programIds = Array.from(new Set(profiles.map((p) => p.programId).filter(Boolean) as string[]));
      const subjects = programIds.length
        ? await this.prisma.subject.findMany({ where: { tenantId, programId: { in: programIds } }, select: { id: true } })
        : [];
      return { programIds, subjectIds: subjects.map((s) => s.id) };
    }
    const staff = await this.prisma.staffProfile.findFirst({
      where: {
        tenantId,
        OR: [
          ...(userId ? [{ userId }] : []),
          ...(user?.staffId ? [{ id: user.staffId }] : []),
          ...(user?.email ? [{ email: user.email }] : []),
        ],
      },
      select: { id: true, departmentId: true },
    });
    if (!staff) return { programIds: [], subjectIds: [] };

    const [allocs, hodDept] = await Promise.all([
      this.prisma.facultySubjectAllocation.findMany({
        where: { tenantId, staffId: staff.id },
        select: {
          subjectId: true,
          cohort: { select: { programId: true } },
        },
      }),
      this.prisma.department.findFirst({
        where: { tenantId, headStaffId: staff.id },
        select: { id: true },
      }),
    ]);

    const deptIds = Array.from(new Set([staff.departmentId, hodDept?.id].filter(Boolean) as string[]));
    const [deptPrograms, hodSubjects] = await Promise.all([
      deptIds.length > 0
        ? this.prisma.program.findMany({ where: { tenantId, departmentId: { in: deptIds } }, select: { id: true } })
        : Promise.resolve([]),
      hodDept?.id
        ? this.prisma.subject.findMany({ where: { tenantId, departmentId: hodDept.id }, select: { id: true } })
        : Promise.resolve([]),
    ]);

    const programIds = Array.from(
      new Set([
        ...deptPrograms.map((p) => p.id),
        ...allocs.map((a) => a.cohort?.programId).filter(Boolean) as string[],
      ]),
    );
    const subjectIds = Array.from(
      new Set([
        ...allocs.map((a) => a.subjectId),
        ...hodSubjects.map((s) => s.id),
      ]),
    );
    return { programIds, subjectIds };
  }

  async findCos(tenantId: string, subjectId?: string, user?: any) {
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && subjectId && !scope.subjectIds.includes(subjectId)) {
      throw new ForbiddenException('You can only access Course Outcomes for your assigned subjects.');
    }
    const where: any = { tenantId };
    if (subjectId) {
      where.subjectId = subjectId;
    } else if (scope) {
      where.subjectId = { in: scope.subjectIds };
    }

    return this.prisma.courseOutcome.findMany({
      where,
      orderBy: { code: 'asc' },
      include: {
        subject: { select: { id: true, name: true, code: true } },
        mappings: { include: { programOutcome: true } },
      },
    });
  }

  async createCo(tenantId: string, dto: {
    subjectId: string;
    code: string;
    description: string;
    bloomLevel?: string;
  }, user?: any) {
    if (!dto.subjectId || !dto.code || !dto.description) {
      throw new BadRequestException('Subject, CO code, and description are required.');
    }
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.subjectIds.includes(dto.subjectId)) {
      throw new ForbiddenException('You can only define Course Outcomes for your assigned subjects.');
    }
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['subject', dto.subjectId, 'Subject']]);

    const created = await this.prisma.courseOutcome.create({
      data: {
        tenantId,
        subjectId: dto.subjectId,
        code: dto.code.toUpperCase().trim(),
        description: dto.description.trim(),
        bloomLevel: dto.bloomLevel || 'Understand',
      },
      include: { subject: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'OBE',
      subModule: 'Course Outcomes',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.code} (${created.subject?.code || dto.subjectId})`,
    });
    return created;
  }

  async seedStandardPosForProgram(tenantId: string, programId: string, force: boolean = false, user?: any) {
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.programIds.includes(programId)) {
      throw new ForbiddenException('You can only manage Program Outcomes for your own programs.');
    }
    const program = await this.prisma.program.findFirst({
      where: { id: programId, tenantId },
      include: { department: true },
    });
    if (!program) return { seeded: 0, message: 'Program not found in this institution.' };

    const existingCount = await this.prisma.programOutcome.count({
      where: { tenantId, programId },
    });
    if (existingCount > 0 && !force) return { seeded: 0, message: 'Program outcomes already exist.' };

    if (force && existingCount > 0) {
      await this.prisma.programOutcome.deleteMany({
        where: { tenantId, programId },
      });
    }

    const template = getStandardOutcomesForProgram(program);
    const data = template.map((po) => ({
      tenantId,
      programId,
      code: po.code,
      title: po.title,
      description: po.description,
    }));

    await this.prisma.programOutcome.createMany({
      data,
      skipDuplicates: true,
    });

    return { seeded: data.length, message: `${data.length} standard accredited outcomes provisioned for ${program.name}.` };
  }

  async findPos(tenantId: string, programId?: string, user?: any) {
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && programId && !scope.programIds.includes(programId)) {
      throw new ForbiddenException('You can only view Program Outcomes for your own programs.');
    }
    let targetProgramId = programId;

    if (!targetProgramId) {
      const defaultProg = await this.prisma.program.findFirst({
        where: {
          tenantId,
          ...(scope ? { id: { in: scope.programIds } } : {}),
        },
        orderBy: { code: 'asc' },
      });
      if (defaultProg) {
        targetProgramId = defaultProg.id;
      } else if (scope) {
        return [];
      }
    }

    if (targetProgramId) {
      const prog = await this.prisma.program.findFirst({
        where: { id: targetProgramId, tenantId },
        include: { department: true },
      });
      if (prog) {
        const isManagement = /MBA|PGDM|MANAGEMENT|BBA|BUSINESS/i.test(`${prog.code} ${prog.name} ${prog.department?.name || ''}`);
        if (isManagement) {
          const hasEngineeringSeed = await this.prisma.programOutcome.findFirst({
            where: { tenantId, programId: targetProgramId, title: 'Engineering Knowledge' },
          });
          if (hasEngineeringSeed) {
            await this.seedStandardPosForProgram(tenantId, targetProgramId, true);
          }
        }
      }
      await this.seedStandardPosForProgram(tenantId, targetProgramId);
    }

    const where: any = { tenantId };
    if (targetProgramId) where.programId = targetProgramId;

    const outcomes = await this.prisma.programOutcome.findMany({
      where,
      include: {
        program: { select: { id: true, name: true, code: true } },
      },
    });

    return outcomes.map(o => ({
      ...o,
      type: o.code.toUpperCase().startsWith('PSO') ? 'PSO' : 'PO'
    })).sort((a, b) => {
      const aPrefix = a.code.toUpperCase().startsWith('PSO') ? 'PSO' : 'PO';
      const bPrefix = b.code.toUpperCase().startsWith('PSO') ? 'PSO' : 'PO';
      if (aPrefix !== bPrefix) return aPrefix === 'PO' ? -1 : 1;
      const aNum = parseInt(a.code.replace(/\D/g, ''), 10) || 0;
      const bNum = parseInt(b.code.replace(/\D/g, ''), 10) || 0;
      return aNum - bNum;
    });
  }

  async createPo(tenantId: string, dto: {
    programId: string;
    code: string;
    title?: string;
    description: string;
  }, user?: any) {
    if (!dto.programId || !dto.code) {
      throw new BadRequestException('Program and PO code are required.');
    }
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.programIds.includes(dto.programId)) {
      throw new ForbiddenException('You can only create Program Outcomes for your own programs.');
    }
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['program', dto.programId, 'Program']]);

    const created = await this.prisma.programOutcome.create({
      data: {
        tenantId,
        programId: dto.programId,
        code: dto.code.toUpperCase().trim(),
        title: (dto.title || dto.description || dto.code).slice(0, 255),
        description: dto.description || dto.title || dto.code,
      },
      include: { program: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'OBE',
      subModule: 'Program Outcomes',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `${created.code}: ${created.title} (${created.program?.code || ''})`,
    });
    return created;
  }

  async updatePo(tenantId: string, id: string, dto: {
    code?: string;
    title?: string;
    description?: string;
  }, user?: any) {
    const existing = await this.prisma.programOutcome.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('Program outcome not found in this institution.');
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.programIds.includes(existing.programId)) {
      throw new ForbiddenException('You can only update Program Outcomes for your own programs.');
    }

    const updated = await this.prisma.programOutcome.update({
      where: { id },
      data: {
        code: dto.code ? dto.code.toUpperCase().trim() : undefined,
        title: dto.title ? dto.title.trim() : (dto.code ? dto.code.toUpperCase().trim() : undefined),
        description: dto.description ? dto.description.trim() : undefined,
      },
      include: { program: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'OBE',
      subModule: 'Program Outcomes',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `${updated.code}: ${updated.title}`,
      before: existing,
      after: updated,
      fields: ['code', 'title', 'description'],
    });
    return updated;
  }

  async deletePo(tenantId: string, id: string, user?: any) {
    const existing = await this.prisma.programOutcome.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('Program outcome not found in this institution.');
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.programIds.includes(existing.programId)) {
      throw new ForbiddenException('You can only delete Program Outcomes for your own programs.');
    }

    await this.prisma.programOutcome.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'OBE',
      subModule: 'Program Outcomes',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Program Outcome deleted: ${existing.code}`,
      oldValue: existing.title,
    });
    return { success: true, message: `Program outcome ${existing.code} deleted successfully.` };
  }

  async findCoPoMatrix(tenantId: string, subjectId: string, user?: any) {
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.subjectIds.includes(subjectId)) {
      throw new ForbiddenException('You can only view CO-PO matrix for your assigned subjects.');
    }
    const cos = await this.prisma.courseOutcome.findMany({
      where: { tenantId, subjectId },
      orderBy: { code: 'asc' },
      include: {
        mappings: {
          include: {
            programOutcome: true,
          },
        },
      },
    });

    const subject = await this.prisma.subject.findFirst({
      where: { tenantId, id: subjectId },
      include: { department: true },
    });

    const mappings: Record<string, Record<string, string>> = {};
    let hasMappings = false;
    for (const co of cos) {
      mappings[co.code] = {};
      for (const m of co.mappings || []) {
        const poCode = m.programOutcome?.code;
        if (poCode) {
          mappings[co.code][poCode] = String(m.correlationLevel);
          hasMappings = true;
        }
      }
    }

    return { subject, cos, mappings, approvalStatus: hasMappings ? 'Saved' : 'Draft' };
  }

  async saveCoPoMapping(tenantId: string, dto: {
    coId?: string;
    poId?: string;
    correlationLevel?: number; // 1, 2, or 3
    subjectId?: string;
    matrix?: Record<string, Record<string, string | number>>;
  }, user?: any) {
    const scope = await this.getFacultyObeScope(tenantId, user);

    if (dto?.subjectId && dto?.matrix && typeof dto.matrix === 'object') {
      if (scope && !scope.subjectIds.includes(dto.subjectId)) {
        throw new ForbiddenException('You can only map Course Outcomes for your assigned subjects.');
      }
      const subject = await this.prisma.subject.findFirst({
        where: { id: dto.subjectId, tenantId },
        select: { id: true, programId: true },
      });
      if (!subject) throw new NotFoundException('Subject not found.');

      const [cos, pos] = await Promise.all([
        this.prisma.courseOutcome.findMany({
          where: { tenantId, subjectId: subject.id },
          select: { id: true, code: true },
        }),
        this.prisma.programOutcome.findMany({
          where: { tenantId, ...(subject.programId ? { programId: subject.programId } : {}) },
          select: { id: true, code: true },
        }),
      ]);

      const coByCode = new Map(cos.map((c) => [c.code.toUpperCase(), c.id]));
      const poByCode = new Map(pos.map((p) => [p.code.toUpperCase(), p.id]));
      const coIds = cos.map((c) => c.id);

      const rowsToInsert: Array<{
        tenantId: string;
        coId: string;
        poId: string;
        correlationLevel: number;
      }> = [];

      for (const [coCode, row] of Object.entries(dto.matrix || {})) {
        const coId = coByCode.get(coCode.toUpperCase());
        if (!coId || !row || typeof row !== 'object') continue;
        for (const [poCode, rawVal] of Object.entries(row)) {
          const poId = poByCode.get(poCode.toUpperCase());
          if (!poId) continue;
          if (rawVal !== '' && rawVal !== null && rawVal !== undefined) {
            const level = Math.max(1, Math.min(3, parseInt(String(rawVal), 10) || 1));
            rowsToInsert.push({ tenantId, coId, poId, correlationLevel: level });
          }
        }
      }

      if (coIds.length > 0) {
        const ops: any[] = [
          this.prisma.coPoMapping.deleteMany({
            where: { tenantId, coId: { in: coIds } },
          }),
        ];
        if (rowsToInsert.length > 0) {
          ops.push(
            this.prisma.coPoMapping.createMany({
              data: rowsToInsert,
              skipDuplicates: true,
            }),
          );
        }
        await this.prisma.$transaction(ops);
      }

      await this.auditService?.log({
        tenantId,
        module: 'OBE & Quality',
        subModule: 'CO-PO Matrix',
        action: 'UPDATE',
        recordId: subject.id,
        recordLabel: `Bulk CO-PO matrix saved (${rowsToInsert.length} mappings)`,
      })?.catch(() => {});

      return { savedCount: rowsToInsert.length, approvalStatus: rowsToInsert.length > 0 ? 'Saved' : 'Draft' };
    }

    if (!dto?.coId || !dto?.poId) {
      throw new BadRequestException('Either (subjectId + matrix) or (coId + poId) is required.');
    }

    if (scope) {
      const co = await this.prisma.courseOutcome.findFirst({ where: { id: dto.coId, tenantId }, select: { subjectId: true } });
      if (!co || !scope.subjectIds.includes(co.subjectId)) {
        throw new ForbiddenException('You can only map Course Outcomes for your assigned subjects.');
      }
    }
    const level = Math.max(1, Math.min(3, parseInt(String(dto.correlationLevel), 10) || 2));
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['courseOutcome', dto.coId, 'Course outcome'], ['programOutcome', dto.poId, 'Program outcome']]);

    const saved = await this.prisma.coPoMapping.upsert({
      where: {
        coId_poId: { coId: dto.coId, poId: dto.poId },
      },
      update: { correlationLevel: level },
      create: {
        tenantId,
        coId: dto.coId,
        poId: dto.poId,
        correlationLevel: level,
      },
      include: { courseOutcome: true, programOutcome: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'OBE',
      subModule: 'CO-PO Matrix',
      action: 'UPDATE',
      recordId: saved.id,
      recordLabel: `CO-PO Mapping: ${saved.courseOutcome?.code || dto.coId} ↔ ${saved.programOutcome?.code || dto.poId} (Level ${level})`,
      fieldChanged: 'correlationLevel',
      newValue: String(level),
    });
    return saved;
  }

  async calculateAttainmentReport(tenantId: string, subjectId: string, academicYear?: string, user?: any) {
    const resolvedYear = academicYear || (await getActiveAcademicYear(this.prisma, tenantId, false))!.name;
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.subjectIds.includes(subjectId)) {
      throw new ForbiddenException('You can only view attainment reports for your assigned subjects.');
    }
    const cos = await this.prisma.courseOutcome.findMany({
      where: { tenantId, subjectId },
      orderBy: { code: 'asc' },
      include: {
        mappings: { include: { programOutcome: true } },
      },
    });

    // Compute real attainment % from both Exam Marks and CIE Assessment Marks
    const [examMarks, cieMarks] = await Promise.all([
      this.prisma.examMark.findMany({
        where: { tenantId, schedule: { subjectId } },
        select: { marksObtained: true, maxMarks: true },
      }),
      this.prisma.continuousAssessmentMark.findMany({
        where: { tenantId, assessment: { subjectId } },
        select: { score: true, assessment: { select: { maxMarks: true } } },
      }),
    ]);

    let totalObtained = 0;
    let totalMax = 0;
    for (const m of examMarks) {
      totalObtained += Number(m.marksObtained || 0);
      totalMax += Number(m.maxMarks || 0);
    }
    for (const m of cieMarks) {
      totalObtained += Number(m.score || 0);
      totalMax += Number(m.assessment?.maxMarks || 0);
    }

    const hasMarks = totalMax > 0;
    const overallAttainment = hasMarks ? Math.round((totalObtained / totalMax) * 1000) / 10 : 0;
    const toNbaLevel = (pct: number) => (pct >= 70 ? 3 : pct >= 60 ? 2 : pct >= 50 ? 1 : 0);

    const coAttainments = cos.map((co) => ({
      coId: co.id,
      code: co.code,
      description: co.description,
      bloomLevel: co.bloomLevel,
      target: 60.0,
      directAttainment: overallAttainment,
      level: hasMarks ? toNbaLevel(overallAttainment) : 0,
      status: hasMarks && overallAttainment >= 60.0 ? 'ATTAINED' : 'NOT_ATTAINED',
      mappedPos: co.mappings.map((m) => ({
        poCode: m.programOutcome.code,
        correlation: m.correlationLevel,
      })),
    }));

    const attainments = hasMarks
      ? coAttainments.map((c) => ({
          coCode: c.code,
          description: c.description,
          targetPercent: c.target,
          attainedPercent: c.directAttainment,
          level: c.level,
        }))
      : [];

    const poAcc = new Map<string, { weighted: number; weight: number }>();
    if (hasMarks) {
      for (const co of coAttainments) {
        for (const mp of co.mappedPos) {
          const cur = poAcc.get(mp.poCode) || { weighted: 0, weight: 0 };
          cur.weighted += co.level * Number(mp.correlation || 0);
          cur.weight += Number(mp.correlation || 0);
          poAcc.set(mp.poCode, cur);
        }
      }
    }
    const poAttainments: Record<string, number> = {};
    for (const [poCode, val] of poAcc.entries()) {
      if (val.weight > 0) {
        poAttainments[poCode] = Math.round((val.weighted / val.weight) * 100) / 100;
      }
    }

    return {
      academicYear: resolvedYear,
      overallAttainment,
      totalCos: cos.length,
      cos: coAttainments,
      attainments,
      poAttainments,
    };
  }

  async calculatePoAttainment(tenantId: string, programId?: string, academicYear?: string, user?: any) {
    const resolvedYear = academicYear || (await getActiveAcademicYear(this.prisma, tenantId, false))!.name;
    const scope = await this.getFacultyObeScope(tenantId, user);

    const subjectWhere: any = { tenantId };
    if (programId) subjectWhere.programId = programId;
    if (scope) subjectWhere.id = { in: scope.subjectIds };

    const [pos, subjects] = await Promise.all([
      this.prisma.programOutcome.findMany({
        where: { tenantId, ...(programId ? { programId } : {}) },
        orderBy: { code: 'asc' },
      }),
      this.prisma.subject.findMany({
        where: subjectWhere,
        select: { id: true, code: true, name: true },
      }),
    ]);

    if (pos.length === 0 || subjects.length === 0) {
      return { academicYear: resolvedYear, programId: programId || null, hasData: false, pos: [] };
    }

    const subjectIds = subjects.map((s) => s.id);
    const [cos, marks] = await Promise.all([
      this.prisma.courseOutcome.findMany({
        where: { tenantId, subjectId: { in: subjectIds } },
        include: { mappings: { include: { programOutcome: true } } },
      }),
      this.prisma.examMark.findMany({
        where: {
          tenantId,
          schedule: {
            subjectId: { in: subjectIds },
            exam: { academicYear: resolvedYear },
          },
        },
        select: {
          marksObtained: true,
          maxMarks: true,
          schedule: { select: { subjectId: true } },
        },
      }),
    ]);

    // Compute real per-subject direct attainment % from ExamMarks (no fake default)
    const marksBySubject = new Map<string, { obtained: number; max: number }>();
    for (const m of marks) {
      const subId = m.schedule?.subjectId;
      if (!subId) continue;
      const cur = marksBySubject.get(subId) || { obtained: 0, max: 0 };
      cur.obtained += Number(m.marksObtained || 0);
      cur.max += Number(m.maxMarks || 0);
      marksBySubject.set(subId, cur);
    }

    // Aggregate CO-PO mapping strength per (subjectId, poId)
    const poStrengthBySubject = new Map<string, Map<string, number>>();
    for (const co of cos) {
      let subMap = poStrengthBySubject.get(co.subjectId);
      if (!subMap) {
        subMap = new Map<string, number>();
        poStrengthBySubject.set(co.subjectId, subMap);
      }
      for (const mp of co.mappings) {
        const cur = subMap.get(mp.poId) || 0;
        subMap.set(mp.poId, cur + Number(mp.correlationLevel || 0));
      }
    }

    const poResults = pos.map((po) => {
      let weightedSum = 0;
      let totalWeight = 0;
      let subjectCount = 0;

      for (const subId of subjectIds) {
        const mAgg = marksBySubject.get(subId);
        if (!mAgg || mAgg.max <= 0) continue;
        const strength = poStrengthBySubject.get(subId)?.get(po.id) || 0;
        if (strength <= 0) continue;

        const subPct = (mAgg.obtained / mAgg.max) * 100;
        const subLevel = (subPct / 100) * 3; // 3-point NBA scale
        weightedSum += subLevel * strength;
        totalWeight += strength;
        subjectCount += 1;
      }

      const direct = totalWeight > 0 ? Number((weightedSum / totalWeight).toFixed(2)) : null;
      const directPct = direct !== null ? Number(((direct / 3) * 100).toFixed(1)) : null;
      const indirect = null;
      const total = direct;

      return {
        poId: po.id,
        code: po.code,
        title: po.title,
        description: po.description,
        direct,
        directPct,
        indirect,
        total,
        target: 2.0,
        subjectCount,
      };
    });

    const hasData = poResults.some((p) => p.direct !== null);
    return {
      academicYear: resolvedYear,
      programId: programId || null,
      hasData,
      pos: hasData ? poResults : [],
    };
  }
}

