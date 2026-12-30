import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';

/**
 * Engineering Program Outcomes — NBA SAR 2025 (Graduate Attributes and Professional Competencies, GAPC 4.0).
 * NBA replaced the earlier 12 POs with these 11. Titles follow NBA; descriptions are short summaries.
 * Colleges should keep NBA's exact published wording: edit each PO on the "POs & PSOs" page if needed.
 *
 * PSOs are NOT seeded for any program: they are specific to each program and are written by its department.
 */
export const STANDARD_ENGINEERING_OUTCOMES = [
  { code: 'PO1', title: 'Engineering Knowledge', description: 'Use mathematics, natural science, computing, engineering fundamentals and specialist knowledge to solve complex engineering problems.' },
  { code: 'PO2', title: 'Problem Analysis', description: 'Identify, formulate, research and analyse complex engineering problems and reach substantiated conclusions, keeping sustainable development in view.' },
  { code: 'PO3', title: 'Design/Development of Solutions', description: 'Design creative solutions to complex engineering problems, and systems, components or processes that meet identified needs with due regard to public health and safety, culture, society and the environment.' },
  { code: 'PO4', title: 'Conduct Investigations of Complex Problems', description: 'Investigate complex engineering problems with research-based methods, including design of experiments, analysis and interpretation of data and synthesis of information, to reach valid conclusions.' },
  { code: 'PO5', title: 'Engineering Tool Usage', description: 'Create, select and apply suitable techniques, resources and modern engineering and IT tools, including prediction and modelling, understanding their limitations.' },
  { code: 'PO6', title: 'The Engineer and The World', description: 'Analyse and evaluate societal and environmental aspects — health, safety, legal, cultural, economic and sustainability — while solving complex engineering problems.' },
  { code: 'PO7', title: 'Ethics', description: 'Apply ethical principles, commit to professional ethics and the norms of engineering practice, and respect diversity, inclusion and applicable national and international laws.' },
  { code: 'PO8', title: 'Individual and Collaborative Team work', description: 'Work effectively as an individual and as a member or leader of diverse and multidisciplinary teams.' },
  { code: 'PO9', title: 'Communication', description: 'Communicate effectively and inclusively about complex engineering activities with the engineering community and society, through reports, design documentation and presentations.' },
  { code: 'PO10', title: 'Project Management and Finance', description: 'Apply engineering management principles and economic decision-making to manage projects, as a member or leader, in multidisciplinary settings.' },
  { code: 'PO11', title: 'Life-Long Learning', description: 'Recognise the need for, and engage in, independent life-long learning, adapting to new and emerging technologies with critical thinking.' },
];

/** The previous (pre-2025) NBA engineering set, kept only to recognise programs seeded with it. */
export const LEGACY_ENGINEERING_PO_CODES = ['PO1', 'PO2', 'PO3', 'PO4', 'PO5', 'PO6', 'PO7', 'PO8', 'PO9', 'PO10', 'PO11', 'PO12'];
/** PSO titles the old templates used to seed; removed by scripts/update-outcomes-nba-2025.ts when unchanged and unmapped. */
export const LEGACY_SEEDED_PSO_TITLES = [
  'Core Technical Competency', 'Applied Innovation & Cloud Systems',
  'Financial & Strategic Acumen', 'Digital Transformation & Supply Chain Operations',
  'Hospital & Clinical Pharmacy Care', 'Drug Regulatory Affairs & Industrial QC',
  'Applied Domain Investigation', 'Professional Practical Skill',
];

export const STANDARD_MANAGEMENT_OUTCOMES = [
  { code: 'PO1', title: 'Business Domain Knowledge', description: 'Apply fundamental concepts, principles, and theories of management, economics, finance, marketing, and organizational dynamics to solve enterprise challenges.' },
  { code: 'PO2', title: 'Critical Thinking & Business Analytics', description: 'Evaluate complex business scenarios and formulate data-driven decisions using quantitative methods, business intelligence, and analytical acumen.' },
  { code: 'PO3', title: 'Leadership & Team Dynamics', description: 'Demonstrate collaborative competencies, emotional intelligence, and leadership agility in managing multi-disciplinary and culturally diverse teams.' },
  { code: 'PO4', title: 'Strategic & Global Perspective', description: 'Analyze changing socio-economic environments and formulate competitive business strategies across domestic and international markets.' },
  { code: 'PO5', title: 'Business Communication & Negotiation', description: 'Communicate complex managerial concepts persuasively through professional corporate reports, executive presentations, and cross-functional negotiations.' },
  { code: 'PO6', title: 'Ethics, Governance & CSR', description: 'Practice ethical decision-making, adhere to corporate governance principles, and champion social responsibility and environmental sustainability in business.' },
  { code: 'PO7', title: 'Innovation & Entrepreneurship', description: 'Identify emerging market opportunities, conceptualize scalable business models, and foster corporate intrapreneurship and new venture creation.' },
  { code: 'PO8', title: 'Life-long Learning & Executive Agility', description: 'Commit to continuous professional development, executive learning, and adaptability in rapidly evolving global industry landscapes.' }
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
  { code: 'PO11', title: 'Life-long Learning', description: 'Keep abreast of advances in clinical therapeutics, biopharmaceutics, and global regulatory compliance.' }
];

export const STANDARD_GENERAL_OUTCOMES = [
  { code: 'PO1', title: 'Disciplinary Knowledge', description: 'Demonstrate comprehensive knowledge and coherent understanding of the chosen academic discipline.' },
  { code: 'PO2', title: 'Critical Thinking & Inquiry', description: 'Apply critical evaluation, rational skepticism, and evidence-based argument to complex issues.' },
  { code: 'PO3', title: 'Analytical & Quantitative Reasoning', description: 'Interpret empirical data, scientific literature, and quantitative trends to substantiate conclusions.' },
  { code: 'PO4', title: 'Digital Literacy & Communication', description: 'Present complex information effectively across digital media, formal reports, and public discourse.' },
  { code: 'PO5', title: 'Ethics & Social Values', description: 'Uphold integrity, cultural empathy, and civic responsibility in scholarly and community endeavors.' },
  { code: 'PO6', title: 'Self-Directed & Life-long Learning', description: 'Demonstrate the capacity for independent research and lifelong intellectual development.' }
];

export const STANDARD_PROGRAM_OUTCOMES = STANDARD_ENGINEERING_OUTCOMES;

/** What a program is accredited as. Decides which standard outcome list it gets. */
export const ACCREDITATION_TYPES = ['ENGINEERING', 'MANAGEMENT', 'PHARMACY', 'COMPUTER_APPLICATIONS', 'ARCHITECTURE', 'GENERAL'] as const;
export type AccreditationType = (typeof ACCREDITATION_TYPES)[number];
export type OutcomeRow = { code: string; title: string; description: string };

/**
 * Built-in lists, used until the Super Admin saves the official wording
 * (Super Admin → Settings → Master Data → Outcome Templates, platform setting `outcome_templates`).
 * Only the engineering titles are NBA's exact titles; all descriptions here are summaries.
 * COMPUTER_APPLICATIONS and ARCHITECTURE have no built-in list.
 */
export const BUILT_IN_OUTCOME_TEMPLATES: Record<AccreditationType, OutcomeRow[]> = {
  ENGINEERING: STANDARD_ENGINEERING_OUTCOMES,
  MANAGEMENT: STANDARD_MANAGEMENT_OUTCOMES,
  PHARMACY: STANDARD_PHARMACY_OUTCOMES,
  COMPUTER_APPLICATIONS: [],
  ARCHITECTURE: [],
  GENERAL: STANDARD_GENERAL_OUTCOMES,
};

export const OUTCOME_TEMPLATES_SETTING_KEY = 'outcome_templates';

/** Version names of the built-in lists (stored on each program as outcomeVersion). */
export const BUILT_IN_OUTCOME_VERSIONS: Record<AccreditationType, string | null> = {
  ENGINEERING: 'NBA-ENG-2025',
  MANAGEMENT: 'BUILTIN-MGMT-1',
  PHARMACY: 'BUILTIN-PHARM-1',
  COMPUTER_APPLICATIONS: null,
  ARCHITECTURE: null,
  GENERAL: 'BUILTIN-GEN-1',
};

export function normaliseAccreditationType(v: any): AccreditationType | null {
  const t = String(v || '').trim().toUpperCase();
  return (ACCREDITATION_TYPES as readonly string[]).includes(t) ? (t as AccreditationType) : null;
}

/** Old name-based guess. Used only for programs created before accreditationType existed. */
export function guessAccreditationType(program?: {
  code?: string; name?: string; type?: string; department?: { code?: string; name?: string } | null;
}): AccreditationType {
  if (!program) return 'ENGINEERING';
  const text = ` ${program.code || ''} ${program.name || ''} ${program.department?.name || ''} ${program.department?.code || ''} `.toUpperCase();
  if (/MBA|PGDM|MANAGEMENT|\bBBA\b|BUSINESS ADMIN/.test(text)) return 'MANAGEMENT';
  if (/PHARM/.test(text)) return 'PHARMACY';
  if (/\bMCA\b|COMPUTER APPLICATION/.test(text)) return 'COMPUTER_APPLICATIONS';
  if (/B\.?\s?ARCH\b|ARCHITECTURE/.test(text)) return 'ARCHITECTURE';
  if (/B\.?\s?COM\b|M\.?\s?COM\b|COMMERCE|\bARTS\b|\bB\.A\.?\s|\bB\.?\s?SC\b|\bM\.?\s?SC\b/.test(text)) return 'GENERAL';
  return 'ENGINEERING';
}

function cleanRows(rows: any): OutcomeRow[] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: OutcomeRow[] = [];
  for (const r of rows) {
    const code = String(r?.code || '').trim().toUpperCase();
    const title = String(r?.title || '').trim();
    const description = String(r?.description || '').trim();
    if (!code || !title || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, title, description: description || title });
  }
  return out;
}

/** Saved official lists (platform setting), cleaned. */
export async function getSavedOutcomeTemplates(prisma: PrismaService): Promise<Partial<Record<AccreditationType, OutcomeRow[]>>> {
  const row = await prisma.platformSetting.findUnique({ where: { key: OUTCOME_TEMPLATES_SETTING_KEY } }).catch(() => null);
  const raw: any = row?.value && typeof row.value === 'object' ? row.value : {};
  const out: Partial<Record<AccreditationType, OutcomeRow[]>> = {};
  for (const t of ACCREDITATION_TYPES) {
    const rows = cleanRows(raw[t]);
    if (rows.length > 0) out[t] = rows;
  }
  return out;
}

/** The standard list for a program: the Super Admin's saved list for its type, else the built-in one. */
export async function resolveOutcomeTemplate(
  prisma: PrismaService,
  program: { accreditationType?: string | null; code?: string; name?: string; type?: string; department?: any },
): Promise<{ type: AccreditationType; source: 'PLATFORM' | 'BUILT_IN'; outcomes: OutcomeRow[]; version: string | null }> {
  const type = normaliseAccreditationType(program?.accreditationType) || guessAccreditationType(program);
  const saved = await getSavedOutcomeTemplates(prisma);
  if (saved[type]?.length) {
    const row = await prisma.platformSetting.findUnique({ where: { key: OUTCOME_TEMPLATES_SETTING_KEY } }).catch(() => null);
    const stamp = row?.updatedAt ? new Date(row.updatedAt).toISOString().slice(0, 10) : 'saved';
    return { type, source: 'PLATFORM', outcomes: saved[type]!, version: `${type}-OFFICIAL-${stamp}` };
  }
  return { type, source: 'BUILT_IN', outcomes: BUILT_IN_OUTCOME_TEMPLATES[type], version: BUILT_IN_OUTCOME_VERSIONS[type] };
}

/** Sync helper kept for old callers: built-in list for the program's type. */
export function getStandardOutcomesForProgram(program?: {
  accreditationType?: string | null; code?: string; name?: string; type?: string; department?: { code?: string; name?: string } | null;
}): OutcomeRow[] {
  const type = normaliseAccreditationType(program?.accreditationType) || guessAccreditationType(program);
  return BUILT_IN_OUTCOME_TEMPLATES[type];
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
    const [deptPrograms, hodSubjects, hodAllocs] = await Promise.all([
      deptIds.length > 0
        ? this.prisma.program.findMany({ where: { tenantId, departmentId: { in: deptIds } }, select: { id: true } })
        : Promise.resolve([]),
      hodDept?.id
        ? this.prisma.subject.findMany({
            where: {
              tenantId,
              OR: [{ departmentId: hodDept.id }, { program: { departmentId: hodDept.id } }],
            },
            select: { id: true },
          })
        : Promise.resolve([]),
      hodDept?.id
        ? this.prisma.facultySubjectAllocation.findMany({
            where: {
              tenantId,
              OR: [{ subject: { departmentId: hodDept.id } }, { staff: { departmentId: hodDept.id } }],
            },
            select: { subjectId: true },
          })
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
        ...hodAllocs.map((a) => a.subjectId),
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
    targetPercent?: number;
    targetPercentage?: number;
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

    const rawTarget = dto.targetPercentage ?? dto.targetPercent;
    const targetPercentage =
      rawTarget !== undefined && rawTarget !== null && String(rawTarget) !== ''
        ? Math.max(1, Math.min(100, Number(rawTarget) || 60))
        : 60.0;

    const created = await this.prisma.courseOutcome.create({
      data: {
        tenantId,
        subjectId: dto.subjectId,
        code: dto.code.toUpperCase().trim(),
        description: dto.description.trim(),
        bloomLevel: dto.bloomLevel || 'Understand',
        targetPercentage,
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

  async updateCo(tenantId: string, id: string, dto: {
    code?: string;
    description?: string;
    bloomLevel?: string;
    targetPercent?: number;
    targetPercentage?: number;
  }, user?: any) {
    const existing = await this.prisma.courseOutcome.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Course outcome not found in this institution.');
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.subjectIds.includes(existing.subjectId)) {
      throw new ForbiddenException('You can only update Course Outcomes for your assigned subjects.');
    }
    const rawTarget = dto.targetPercentage ?? dto.targetPercent;
    const targetPercentage =
      rawTarget !== undefined && rawTarget !== null && String(rawTarget) !== ''
        ? Math.max(1, Math.min(100, Number(rawTarget) || 60))
        : undefined;

    const updated = await this.prisma.courseOutcome.update({
      where: { id },
      data: {
        code: dto.code ? dto.code.toUpperCase().trim() : undefined,
        description: dto.description ? dto.description.trim() : undefined,
        bloomLevel: dto.bloomLevel ? dto.bloomLevel.trim() : undefined,
        targetPercentage,
      },
      include: { subject: true },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'OBE',
      subModule: 'Course Outcomes',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `${updated.code} (${updated.subject?.code || ''})`,
      before: existing,
      after: updated,
      fields: ['code', 'description', 'bloomLevel', 'targetPercentage'],
    });
    return updated;
  }

  async deleteCo(tenantId: string, id: string, user?: any) {
    const existing = await this.prisma.courseOutcome.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Course outcome not found in this institution.');
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.subjectIds.includes(existing.subjectId)) {
      throw new ForbiddenException('You can only delete Course Outcomes for your assigned subjects.');
    }
    await this.prisma.courseOutcome.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'OBE',
      subModule: 'Course Outcomes',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Course Outcome deleted: ${existing.code}`,
      oldValue: existing.description,
    });
    return { success: true, message: `Course outcome ${existing.code} deleted successfully.` };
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
      // Replace only the POs; the department's own PSOs are kept. Never delete POs that have CO–PO
      // mappings (deleting them would silently wipe the mappings and every attainment built on them).
      const existingPos = await this.prisma.programOutcome.findMany({
        where: { tenantId, programId, NOT: { code: { startsWith: 'PSO', mode: 'insensitive' } } },
        select: { id: true, code: true, _count: { select: { mappings: true } } },
      });
      const mapped = existingPos.filter((p) => p._count.mappings > 0);
      if (mapped.length > 0) {
        throw new BadRequestException(
          `CO–PO mappings exist for ${mapped.map((p) => p.code).join(', ')}. Remove or re-map them first, or edit those POs one by one.`,
        );
      }
      await this.prisma.programOutcome.deleteMany({
        where: { tenantId, programId, id: { in: existingPos.map((p) => p.id) } },
      });
    }

    const resolved = await resolveOutcomeTemplate(this.prisma, program);
    if (resolved.outcomes.length === 0) {
      return {
        seeded: 0,
        message: `No standard outcome list is set for ${resolved.type.replace('_', ' ').toLowerCase()} programs. Ask the Super Admin to add it (Settings → Master Data → Outcome Templates), or add the POs here.`,
      };
    }
    const template = resolved.outcomes;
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

    await this.prisma.program.update({ where: { id: programId }, data: { outcomeVersion: resolved.version } }).catch(() => null);
    return { seeded: data.length, version: resolved.version, message: `${data.length} standard program outcomes provisioned for ${program.name}${resolved.version ? ` (${resolved.version})` : ''}. Add the department's PSOs on this page.` };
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

    const pos = subject?.programId
      ? await this.findPos(tenantId, subject.programId, user)
      : await this.findPos(tenantId, undefined, user);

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

    return { subject, cos, pos, mappings, approvalStatus: hasMappings ? 'Saved' : 'Draft' };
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

  private async getObeTargets(tenantId: string) {
    const defaults = {
      cie: { target_percentage: 60, level_1: 50, level_2: 65, level_3: 80 },
      see: { target_percentage: 50, level_1: 50, level_2: 60, level_3: 75 },
      weights: { direct_weight: 80, indirect_weight: 20, cie_weight: 40, see_weight: 60 },
      levels: { co_target: 2, po_target: 2 },
    };
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: `${tenantId}:obe_attainment_targets` },
    });
    const rawVal = row?.value as any;
    const val = rawVal?.value && typeof rawVal.value === 'object' ? rawVal.value : rawVal;
    if (!val || typeof val !== 'object') return defaults;
    return {
      cie: { ...defaults.cie, ...(val.cie || {}) },
      see: { ...defaults.see, ...(val.see || {}) },
      weights: { ...defaults.weights, ...(val.weights || {}) },
      levels: { ...defaults.levels, ...(val.levels || {}) },
    };
  }

  private pctMeetingTarget(
    scores: Array<{ obtained: number; max: number }>,
    targetPct: number,
  ): { count: number; pctStudents: number } | null {
    const valid = scores.filter((s) => Number(s.max) > 0);
    if (valid.length === 0) return null;
    const met = valid.filter((s) => (Number(s.obtained) / Number(s.max)) * 100 >= targetPct).length;
    return { count: valid.length, pctStudents: (met / valid.length) * 100 };
  }

  private toNbaLevel(pctStudents: number, thresh: { level_1: number; level_2: number; level_3: number }): number {
    const l1 = Number(thresh.level_1 ?? 50);
    const l2 = Number(thresh.level_2 ?? 65);
    const l3 = Number(thresh.level_3 ?? 80);
    if (pctStudents >= l3) return 3;
    if (pctStudents >= l2) return 2;
    if (pctStudents >= l1) return 1;
    return 0;
  }

  /** Start / end dates of a named academic year (falls back to 1 June – 31 May). */
  private async yearBounds(tenantId: string, academicYear: string): Promise<{ start: Date; end: Date }> {
    const ay = await this.prisma.academicYear.findFirst({ where: { tenantId, name: academicYear } });
    if (ay) return { start: ay.startDate, end: ay.endDate };
    const m = /^(\d{4})/.exec(academicYear || '');
    const y = m ? Number(m[1]) : new Date().getFullYear();
    return { start: new Date(Date.UTC(y, 5, 1)), end: new Date(Date.UTC(y + 1, 4, 31, 23, 59, 59)) };
  }

  /**
   * CO attainment of one subject for one academic year.
   *  1. Internal tests / assignments of that year tagged with the CO: % of students at or above the
   *     CO target marks % -> level 0–3 (CIE thresholds).
   *  2. University exam (REGULAR exams of that year; absent = did not reach target): % of students at
   *     or above the SEE target -> level 0–3 (SEE thresholds).
   *  3. Direct = CIE level x CIE weight + SEE level x SEE weight.
   *  4. Indirect = course exit survey: average rating of the CO's question / 5 x 3.
   *  5. Final = Direct x direct weight + Indirect x indirect weight (Direct only when no survey answers).
   *  6. Attained when Final >= CO target level.
   */
  private async computeSubjectAttainment(
    tenantId: string,
    subjectId: string,
    targets: Awaited<ReturnType<ObeService['getObeTargets']>>,
    academicYear: string,
  ) {
    const bounds = await this.yearBounds(tenantId, academicYear);
    const [cos, assessments, examMarks, exitSurvey] = await Promise.all([
      this.prisma.courseOutcome.findMany({
        where: { tenantId, subjectId },
        orderBy: { code: 'asc' },
        include: { mappings: { include: { programOutcome: true } } },
      }),
      this.prisma.continuousAssessment.findMany({
        where: {
          tenantId,
          subjectId,
          status: { notIn: ['DELETED', 'ARCHIVED', 'CANCELLED', 'deleted', 'archived', 'cancelled'] },
          OR: [
            { academicYear },
            // rows created before the academicYear column existed and not back-filled
            { academicYear: null, assessmentDate: { gte: bounds.start, lte: bounds.end } },
          ],
        },
        include: {
          marks: { select: { studentId: true, score: true, questionScoresJson: true } },
          submissions: {
            where: { score: { not: null } },
            select: { studentId: true, score: true },
          },
        },
      }),
      this.prisma.examMark.findMany({
        where: {
          tenantId,
          schedule: { subjectId, exam: { academicYear, examType: 'REGULAR' } },
        },
        select: { marksObtained: true, maxMarks: true, isAbsent: true },
      }),
      this.prisma.survey.findFirst({
        where: { tenantId, kind: 'COURSE_EXIT', subjectId, academicYear },
        include: { questions: true, responses: { select: { answers: true } } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    // Absent students count as not reaching the target (obtained 0).
    const seeScores = examMarks
      .filter((m) => Number(m.maxMarks || 0) > 0)
      .map((m) => ({ obtained: m.isAbsent ? 0 : Number(m.marksObtained || 0), max: Number(m.maxMarks || 0) }));
    const seeMeeting = this.pctMeetingTarget(seeScores, Number(targets.see.target_percentage ?? 50));
    const seeInfo = seeMeeting
      ? {
          pctStudents: Number(seeMeeting.pctStudents.toFixed(1)),
          level: this.toNbaLevel(seeMeeting.pctStudents, targets.see),
        }
      : null;

    const cieWeight = Number(targets.weights.cie_weight ?? 40);
    const seeWeight = Number(targets.weights.see_weight ?? 60);
    const splitTotal = cieWeight + seeWeight > 0 ? cieWeight + seeWeight : 100;
    const directWeight = Number(targets.weights.direct_weight ?? 80);
    const indirectWeight = Number(targets.weights.indirect_weight ?? 20);
    const diTotal = directWeight + indirectWeight > 0 ? directWeight + indirectWeight : 100;
    const coTargetLevel = Number(targets.levels?.co_target ?? 2);

    // Indirect: average rating per CO question of the exit survey
    const indirectByCo = new Map<string, { avg: number; count: number }>();
    if (exitSurvey) {
      for (const q of exitSurvey.questions) {
        const code = String(q.coCode || '').toUpperCase().trim();
        if (!code || q.type !== 'RATING_5') continue;
        const ratings = exitSurvey.responses
          .map((r) => Number((r.answers as any)?.[q.id]))
          .filter((v) => Number.isFinite(v) && v >= 1 && v <= 5);
        if (ratings.length) {
          indirectByCo.set(code, { avg: ratings.reduce((a, b) => a + b, 0) / ratings.length, count: ratings.length });
        }
      }
    }

    const coAttainments = cos.map((co) => {
      const coCode = co.code.toUpperCase().trim();
      const coTarget = Number(co.targetPercentage || targets.cie.target_percentage || 60);

      const cieResults: Array<{ pctStudents: number; level: number }> = [];
      let mappedAssessmentsCount = 0;

      for (const assess of assessments) {
        const coList = Array.isArray(assess.coCodesJson)
          ? (assess.coCodesJson as any[]).map((c) => String(c).toUpperCase().trim())
          : [];
        const qMap = Array.isArray(assess.questionCoMapJson) ? (assess.questionCoMapJson as any[]) : [];
        const matchingParts = qMap.filter((q) => String(q?.coCode || '').toUpperCase().trim() === coCode);

        const isUnmappedGeneral = coList.length === 0 && qMap.length === 0;
        const isMapped = coList.includes(coCode) || matchingParts.length > 0 || isUnmappedGeneral;
        if (!isMapped) continue;
        mappedAssessmentsCount += 1;

        const studentScores = new Map<string, { obtained: number; max: number }>();
        const assessMax = Number(assess.maxMarks || 0);

        for (const m of assess.marks || []) {
          if (matchingParts.length > 0 && m.questionScoresJson && typeof m.questionScoresJson === 'object') {
            const qScores = m.questionScoresJson as Record<string, any>;
            let partObtained = 0;
            let partMax = 0;
            let foundPart = false;
            for (const part of matchingParts) {
              const label = String(part.label || '');
              const pMax = Number(part.maxMarks || 0);
              if (label && qScores[label] !== undefined && qScores[label] !== null && pMax > 0) {
                partObtained += Number(qScores[label] || 0);
                partMax += pMax;
                foundPart = true;
              }
            }
            if (foundPart && partMax > 0) {
              studentScores.set(m.studentId, { obtained: partObtained, max: partMax });
              continue;
            }
          }
          if (assessMax > 0) {
            studentScores.set(m.studentId, { obtained: Number(m.score || 0), max: assessMax });
          }
        }

        for (const sub of assess.submissions || []) {
          if (!studentScores.has(sub.studentId) && sub.score !== null && assessMax > 0) {
            studentScores.set(sub.studentId, { obtained: Number(sub.score || 0), max: assessMax });
          }
        }

        const res = this.pctMeetingTarget(Array.from(studentScores.values()), coTarget);
        if (res) {
          cieResults.push({
            pctStudents: res.pctStudents,
            level: this.toNbaLevel(res.pctStudents, targets.cie),
          });
        }
      }

      const indirect = indirectByCo.get(coCode) || null;
      const indirectLevel = indirect ? Number(((indirect.avg / 5) * 3).toFixed(2)) : null;
      const base = {
        coId: co.id,
        code: co.code,
        description: co.description,
        bloomLevel: co.bloomLevel,
        target: coTarget,
        seePct: seeInfo?.pctStudents ?? null,
        seeLevel: seeInfo?.level ?? null,
        indirectAvgRating: indirect ? Number(indirect.avg.toFixed(2)) : null,
        indirectResponses: indirect?.count ?? 0,
        indirectLevel,
        mappedAssessmentsCount,
        mappedPos: co.mappings.map((m) => ({
          poId: m.poId,
          poCode: m.programOutcome.code,
          correlation: m.correlationLevel,
        })),
      };

      if (cieResults.length === 0 && !seeInfo) {
        return {
          ...base,
          ciePct: null,
          cieLevel: null,
          directAttainment: null,
          directLevel: null,
          finalLevel: null,
          level: null,
          status: 'NOT_ASSESSED',
        };
      }

      const ciePct = cieResults.length ? cieResults.reduce((a, b) => a + b.pctStudents, 0) / cieResults.length : null;
      const cieLevel = cieResults.length ? cieResults.reduce((a, b) => a + b.level, 0) / cieResults.length : null;

      let directPct: number;
      let directLevel: number;
      if (ciePct !== null && cieLevel !== null && seeInfo) {
        directPct = (cieWeight * ciePct + seeWeight * seeInfo.pctStudents) / splitTotal;
        directLevel = (cieWeight * cieLevel + seeWeight * seeInfo.level) / splitTotal;
      } else if (ciePct !== null && cieLevel !== null) {
        directPct = ciePct;
        directLevel = cieLevel;
      } else {
        directPct = seeInfo!.pctStudents;
        directLevel = seeInfo!.level;
      }

      const finalLevel = indirectLevel !== null
        ? (directWeight * directLevel + indirectWeight * indirectLevel) / diTotal
        : directLevel;
      const roundedFinal = Number(finalLevel.toFixed(2));

      return {
        ...base,
        ciePct: ciePct !== null ? Number(ciePct.toFixed(1)) : null,
        cieLevel: cieLevel !== null ? Number(cieLevel.toFixed(2)) : null,
        directAttainment: Number(directPct.toFixed(1)),
        directLevel: Number(directLevel.toFixed(2)),
        finalLevel: roundedFinal,
        level: roundedFinal,
        status: roundedFinal >= coTargetLevel ? 'ATTAINED' : 'NOT_ATTAINED',
      };
    });

    const assessedCos = coAttainments.filter((c) => c.level !== null && c.directAttainment !== null);
    const overallAttainment =
      assessedCos.length > 0
        ? Number((assessedCos.reduce((sum, c) => sum + Number(c.directAttainment || 0), 0) / assessedCos.length).toFixed(1))
        : 0;

    return {
      coAttainments,
      assessedCos,
      overallAttainment,
      seeInfo,
      exitSurvey: exitSurvey
        ? { id: exitSurvey.id, status: exitSurvey.status, responses: exitSurvey.responses.length }
        : null,
    };
  }

  private async resolveYear(tenantId: string, academicYear?: string) {
    if (academicYear) return academicYear;
    const active = await getActiveAcademicYear(this.prisma, tenantId, true);
    if (!active) throw new BadRequestException('No active academic year. Create one in Academics → Academic Years.');
    return active.name;
  }

  async calculateAttainmentReport(tenantId: string, subjectId: string, academicYear?: string, user?: any) {
    const resolvedYear = await this.resolveYear(tenantId, academicYear);
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.subjectIds.includes(subjectId)) {
      throw new ForbiddenException('You can only view attainment reports for your assigned subjects.');
    }

    const targets = await this.getObeTargets(tenantId);
    const { coAttainments, assessedCos, overallAttainment, exitSurvey } = await this.computeSubjectAttainment(
      tenantId,
      subjectId,
      targets,
      resolvedYear,
    );

    const attainments = coAttainments.map((c) => ({
      coCode: c.code,
      description: c.description,
      targetPercent: c.target,
      ciePct: c.ciePct,
      cieLevel: c.cieLevel,
      seePct: c.seePct,
      seeLevel: c.seeLevel,
      attainedPercent: c.directAttainment,
      directLevel: c.directLevel,
      indirectLevel: c.indirectLevel,
      indirectResponses: c.indirectResponses,
      finalLevel: c.finalLevel,
      level: c.level,
      status: c.status,
    }));

    const poAcc = new Map<string, { weighted: number; weight: number }>();
    for (const co of assessedCos) {
      for (const mp of co.mappedPos) {
        const w = Number(mp.correlation || 0);
        if (w <= 0) continue;
        const cur = poAcc.get(mp.poCode) || { weighted: 0, weight: 0 };
        cur.weighted += Number(co.level || 0) * w;
        cur.weight += w;
        poAcc.set(mp.poCode, cur);
      }
    }

    const poAttainments: Record<string, number> = {};
    for (const [poCode, val] of poAcc.entries()) {
      if (val.weight > 0) {
        poAttainments[poCode] = Number((val.weighted / val.weight).toFixed(2));
      }
    }

    const saved = await this.prisma.coAttainment.findMany({
      where: { tenantId, academicYear: resolvedYear, coId: { in: coAttainments.map((c) => c.coId) } },
      select: { coId: true, finalLevel: true, attained: true, updatedAt: true, frozenBy: true },
    });
    let savedInfo: any = null;
    if (saved.length > 0) {
      const latest = saved.reduce((a, b) => (a.updatedAt > b.updatedAt ? a : b));
      const by = latest.frozenBy
        ? await this.prisma.user.findFirst({ where: { id: latest.frozenBy }, select: { name: true } })
        : null;
      savedInfo = {
        savedAt: latest.updatedAt,
        savedBy: by?.name || null,
        complete: saved.length === coAttainments.length,
        levels: Object.fromEntries(saved.map((s) => [s.coId, s.finalLevel !== null ? Number(s.finalLevel) : null])),
      };
    }

    return {
      academicYear: resolvedYear,
      overallAttainment,
      totalCos: coAttainments.length,
      assessedCos: assessedCos.length,
      targets,
      coTargetLevel: Number(targets.levels.co_target),
      poTargetLevel: Number(targets.levels.po_target),
      cos: coAttainments,
      attainments,
      poAttainments,
      exitSurvey,
      saved: savedInfo,
      method:
        'Internal tests of the year and the regular university exam give the Direct level (CIE/SEE weights). ' +
        'The course exit survey gives the Indirect level (average rating ÷ 5 × 3). ' +
        'Final = Direct × direct weight + Indirect × indirect weight; a CO is attained when Final ≥ the CO target level.',
    };
  }

  async calculatePoAttainment(tenantId: string, programId?: string, academicYear?: string, user?: any) {
    const resolvedYear = await this.resolveYear(tenantId, academicYear);
    const scope = await this.getFacultyObeScope(tenantId, user);

    const subjectWhere: any = { tenantId };
    if (programId) subjectWhere.programId = programId;
    if (scope) subjectWhere.id = { in: scope.subjectIds };

    const [pos, subjects, targets] = await Promise.all([
      this.prisma.programOutcome.findMany({
        where: { tenantId, ...(programId ? { programId } : {}) },
        orderBy: { code: 'asc' },
      }),
      this.prisma.subject.findMany({
        where: subjectWhere,
        select: { id: true, code: true, name: true },
      }),
      this.getObeTargets(tenantId),
    ]);
    const poTarget = Number(targets.levels.po_target);

    if (pos.length === 0 || subjects.length === 0) {
      return { academicYear: resolvedYear, programId: programId || null, hasData: false, pos: [], poTargetLevel: poTarget };
    }

    const poAccById = new Map<string, { weighted: number; weight: number; subjectIds: Set<string> }>();
    for (const sub of subjects) {
      const { assessedCos } = await this.computeSubjectAttainment(tenantId, sub.id, targets, resolvedYear);
      for (const co of assessedCos) {
        for (const mp of co.mappedPos) {
          const w = Number(mp.correlation || 0);
          if (w <= 0) continue;
          const cur = poAccById.get(mp.poId) || { weighted: 0, weight: 0, subjectIds: new Set<string>() };
          cur.weighted += Number(co.level || 0) * w;
          cur.weight += w;
          cur.subjectIds.add(sub.id);
          poAccById.set(mp.poId, cur);
        }
      }
    }

    const savedRows = programId
      ? await this.prisma.poAttainment.findMany({ where: { tenantId, programId, academicYear: resolvedYear } })
      : [];
    const savedByPo = new Map(savedRows.map((r) => [r.poId, r]));

    const poResults = pos.map((po) => {
      const acc = poAccById.get(po.id);
      const level = acc && acc.weight > 0 ? Number((acc.weighted / acc.weight).toFixed(2)) : null;
      const directPct = level !== null ? Number(((level / 3) * 100).toFixed(1)) : null;
      const saved = savedByPo.get(po.id);
      return {
        poId: po.id,
        code: po.code,
        title: po.title,
        description: po.description,
        direct: level,
        directPct,
        indirect: null,
        total: level,
        target: poTarget,
        attained: level !== null ? level >= poTarget : null,
        subjectCount: acc ? acc.subjectIds.size : 0,
        savedLevel: saved?.finalLevel !== undefined && saved?.finalLevel !== null ? Number(saved.finalLevel) : null,
      };
    });

    const hasData = poResults.some((p) => p.direct !== null);
    const latestSaved = savedRows.length ? savedRows.reduce((a, b) => (a.updatedAt > b.updatedAt ? a : b)) : null;
    return {
      academicYear: resolvedYear,
      programId: programId || null,
      hasData,
      poTargetLevel: poTarget,
      pos: hasData ? poResults : [],
      saved: latestSaved ? { savedAt: latestSaved.updatedAt } : null,
    };
  }

  // ------------------------------------------------------------------
  // Bulk upload: course outcomes and CO–PO mapping (CSV rows sent by the screen)
  // ------------------------------------------------------------------
  private static BLOOM = ['Remember', 'Understand', 'Apply', 'Analyze', 'Evaluate', 'Create'];

  private async resolveImportSubjects(tenantId: string, programId: string, regulationId: string | undefined, user: any) {
    if (!programId) throw new BadRequestException('Choose the program.');
    const program = await this.prisma.program.findFirst({ where: { id: programId, tenantId }, select: { id: true, code: true } });
    if (!program) throw new NotFoundException('Program not found.');
    const scope = await this.getFacultyObeScope(tenantId, user);
    const subjects = await this.prisma.subject.findMany({
      where: { tenantId, programId, ...(regulationId ? { regulationId } : {}), ...(scope ? { id: { in: scope.subjectIds } } : {}) },
      select: { id: true, code: true, regulationId: true },
    });
    const byCode = new Map<string, Array<{ id: string; code: string }>>();
    for (const s of subjects) {
      const k = s.code.toUpperCase().trim();
      byCode.set(k, [...(byCode.get(k) || []), s]);
    }
    return { program, byCode, restricted: Boolean(scope) };
  }

  async importCourseOutcomes(tenantId: string, dto: any, user?: any) {
    const rows: any[] = Array.isArray(dto?.rows) ? dto.rows : [];
    if (rows.length === 0) throw new BadRequestException('The file has no rows.');
    if (rows.length > 5000) throw new BadRequestException('At most 5000 rows per upload.');
    const { program, byCode, restricted } = await this.resolveImportSubjects(tenantId, dto?.programId, dto?.regulationId || undefined, user);
    const subjectIds = Array.from(new Set(Array.from(byCode.values()).flat().map((s) => s.id)));
    const existing = await this.prisma.courseOutcome.findMany({ where: { tenantId, subjectId: { in: subjectIds } } });
    const existingKey = new Map(existing.map((c) => [`${c.subjectId}:${c.code.toUpperCase()}`, c]));

    const seen = new Set<string>();
    const result = rows.map((r, i) => {
      const rowNo = i + 2; // row 1 is the header
      const subjectCode = String(r?.subject_code || '').trim().toUpperCase();
      const coCode = String(r?.co_code || '').trim().toUpperCase();
      const statement = String(r?.statement || '').trim();
      const bloomRaw = String(r?.bloom_level || '').trim();
      const target = r?.target_pct === undefined || r?.target_pct === '' ? null : Number(r.target_pct);
      const base = { row: rowNo, subject_code: subjectCode, co_code: coCode };
      if (!subjectCode || !coCode || !statement) return { ...base, status: 'error', message: 'subject_code, co_code and statement are required.' };
      if (!/^CO\d{1,2}$/.test(coCode)) return { ...base, status: 'error', message: 'co_code must look like CO1.' };
      const matches = byCode.get(subjectCode) || [];
      if (matches.length === 0) return { ...base, status: 'error', message: restricted ? `Subject ${subjectCode} is not one of your subjects in ${program.code}.` : `Subject ${subjectCode} not found in ${program.code}.` };
      if (matches.length > 1) return { ...base, status: 'error', message: `Subject ${subjectCode} exists in more than one regulation: choose the regulation.` };
      const bloom = bloomRaw
        ? ObeService.BLOOM.find((b) => b.toLowerCase() === bloomRaw.toLowerCase().replace('analyse', 'analyze'))
        : 'Understand';
      if (!bloom) return { ...base, status: 'error', message: `bloom_level must be one of ${ObeService.BLOOM.join(', ')}.` };
      if (target !== null && (!Number.isFinite(target) || target < 1 || target > 100)) return { ...base, status: 'error', message: 'target_pct must be 1 to 100.' };
      const subjectId = matches[0].id;
      const key = `${subjectId}:${coCode}`;
      if (seen.has(key)) return { ...base, status: 'error', message: `${subjectCode} ${coCode} is listed twice in the file.` };
      seen.add(key);
      const cur = existingKey.get(key);
      const data = { description: statement, bloomLevel: bloom, ...(target !== null ? { targetPercentage: target } : {}) };
      if (!cur) return { ...base, status: 'create', subjectId, data };
      const same = cur.description === statement && cur.bloomLevel === bloom && (target === null || Number(cur.targetPercentage) === target);
      return { ...base, status: same ? 'unchanged' : 'update', subjectId, id: cur.id, data };
    });

    const summary = {
      create: result.filter((r) => r.status === 'create').length,
      update: result.filter((r) => r.status === 'update').length,
      unchanged: result.filter((r) => r.status === 'unchanged').length,
      error: result.filter((r) => r.status === 'error').length,
    };
    const view = result.map(({ data, subjectId, id, ...rest }: any) => rest);
    if (dto?.preview !== false) return { preview: true, summary, rows: view };
    if (summary.error > 0) throw new BadRequestException(`Fix the ${summary.error} row(s) with errors first.`);

    await this.prisma.$transaction(
      result
        .filter((r: any) => r.status === 'create' || r.status === 'update')
        .map((r: any) =>
          r.status === 'create'
            ? this.prisma.courseOutcome.create({ data: { tenantId, subjectId: r.subjectId, code: r.co_code, ...r.data } })
            : this.prisma.courseOutcome.update({ where: { id: r.id }, data: r.data }),
        ),
    );
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'OBE',
      action: 'CREATE',
      recordId: program.id,
      recordLabel: `Course outcomes uploaded for ${program.code}: ${summary.create} new, ${summary.update} updated`,
    });
    return { preview: false, summary, rows: view };
  }

  async importCoPoMappings(tenantId: string, dto: any, user?: any) {
    const rows: any[] = Array.isArray(dto?.rows) ? dto.rows : [];
    if (rows.length === 0) throw new BadRequestException('The file has no rows.');
    if (rows.length > 20000) throw new BadRequestException('At most 20000 rows per upload.');
    const { program, byCode, restricted } = await this.resolveImportSubjects(tenantId, dto?.programId, dto?.regulationId || undefined, user);
    const subjectIds = Array.from(new Set(Array.from(byCode.values()).flat().map((s) => s.id)));
    const [cos, pos] = await Promise.all([
      this.prisma.courseOutcome.findMany({ where: { tenantId, subjectId: { in: subjectIds } }, include: { mappings: true } }),
      this.prisma.programOutcome.findMany({ where: { tenantId, programId: program.id } }),
    ]);
    const coByKey = new Map(cos.map((c) => [`${c.subjectId}:${c.code.toUpperCase()}`, c]));
    const poByCode = new Map(pos.map((p) => [p.code.toUpperCase().trim(), p]));

    const seen = new Set<string>();
    const result = rows.map((r, i) => {
      const rowNo = i + 2;
      const subjectCode = String(r?.subject_code || '').trim().toUpperCase();
      const coCode = String(r?.co_code || '').trim().toUpperCase();
      const poCode = String(r?.po_code || '').trim().toUpperCase();
      const strengthRaw = String(r?.strength ?? '').trim();
      const strength = strengthRaw === '' || strengthRaw === '-' ? 0 : Number(strengthRaw);
      const base = { row: rowNo, subject_code: subjectCode, co_code: coCode, po_code: poCode, strength };
      if (!subjectCode || !coCode || !poCode) return { ...base, status: 'error', message: 'subject_code, co_code and po_code are required.' };
      if (![0, 1, 2, 3].includes(strength)) return { ...base, status: 'error', message: 'strength must be 1, 2 or 3 (0 or blank removes the mapping).' };
      const matches = byCode.get(subjectCode) || [];
      if (matches.length === 0) return { ...base, status: 'error', message: restricted ? `Subject ${subjectCode} is not one of your subjects in ${program.code}.` : `Subject ${subjectCode} not found in ${program.code}.` };
      if (matches.length > 1) return { ...base, status: 'error', message: `Subject ${subjectCode} exists in more than one regulation: choose the regulation.` };
      const co = coByKey.get(`${matches[0].id}:${coCode}`);
      if (!co) return { ...base, status: 'error', message: `${subjectCode} has no ${coCode}. Upload the course outcomes first.` };
      const po = poByCode.get(poCode);
      if (!po) return { ...base, status: 'error', message: `${program.code} has no ${poCode}.` };
      const key = `${co.id}:${po.id}`;
      if (seen.has(key)) return { ...base, status: 'error', message: `${subjectCode} ${coCode}–${poCode} is listed twice in the file.` };
      seen.add(key);
      const cur = co.mappings.find((m) => m.poId === po.id);
      if (strength === 0) return { ...base, status: cur ? 'remove' : 'unchanged', coId: co.id, poId: po.id, id: cur?.id };
      if (!cur) return { ...base, status: 'create', coId: co.id, poId: po.id };
      return { ...base, status: cur.correlationLevel === strength ? 'unchanged' : 'update', coId: co.id, poId: po.id, id: cur.id };
    });

    const count = (s: string) => result.filter((r: any) => r.status === s).length;
    const summary = { create: count('create'), update: count('update'), remove: count('remove'), unchanged: count('unchanged'), error: count('error') };
    const view = result.map(({ coId, poId, id, ...rest }: any) => rest);
    if (dto?.preview !== false) return { preview: true, summary, rows: view };
    if (summary.error > 0) throw new BadRequestException(`Fix the ${summary.error} row(s) with errors first.`);

    const ops: any[] = [];
    for (const r of result as any[]) {
      if (r.status === 'create') ops.push(this.prisma.coPoMapping.create({ data: { tenantId, coId: r.coId, poId: r.poId, correlationLevel: r.strength } }));
      if (r.status === 'update') ops.push(this.prisma.coPoMapping.update({ where: { id: r.id }, data: { correlationLevel: r.strength } }));
      if (r.status === 'remove') ops.push(this.prisma.coPoMapping.delete({ where: { id: r.id } }));
    }
    if (ops.length) await this.prisma.$transaction(ops);
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'OBE',
      action: 'UPDATE',
      recordId: program.id,
      recordLabel: `CO–PO mapping uploaded for ${program.code}: ${summary.create} new, ${summary.update} changed, ${summary.remove} removed`,
    });
    return { preview: false, summary, rows: view };
  }

  // ------------------------------------------------------------------
  // OB4: course exit survey (indirect attainment)
  // ------------------------------------------------------------------
  async createExitSurvey(tenantId: string, subjectId: string, academicYear: string | undefined, user?: any) {
    const year = await this.resolveYear(tenantId, academicYear);
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (scope && !scope.subjectIds.includes(subjectId)) {
      throw new ForbiddenException('You can only create the exit survey for your own subjects.');
    }
    const existing = await this.prisma.survey.findFirst({
      where: { tenantId, kind: 'COURSE_EXIT', subjectId, academicYear: year },
      include: { _count: { select: { responses: true } } },
    });
    if (existing) {
      return { created: false, surveyId: existing.id, status: existing.status, responses: existing._count.responses };
    }
    const subject = await this.prisma.subject.findFirst({ where: { id: subjectId, tenantId }, select: { code: true, name: true } });
    if (!subject) throw new NotFoundException('Subject not found.');
    const cos = await this.prisma.courseOutcome.findMany({ where: { tenantId, subjectId }, orderBy: { code: 'asc' } });
    if (cos.length === 0) throw new BadRequestException('Add the course outcomes (COs) of this subject first.');
    const allocs = await this.prisma.facultySubjectAllocation.findMany({
      where: { tenantId, subjectId, academicYear: year, sectionId: { not: null } },
      select: { sectionId: true },
    });
    const sectionIds = Array.from(new Set(allocs.map((a) => a.sectionId).filter(Boolean) as string[]));
    if (sectionIds.length === 0) {
      throw new BadRequestException(`No section studied ${subject.code} in ${year} (no faculty allocation), so there is nobody to ask.`);
    }
    const survey = await this.prisma.survey.create({
      data: {
        tenantId,
        title: `Course exit survey — ${subject.code} ${subject.name} (${year})`,
        description: 'Rate how well you can now do each of the following (1 = not at all, 5 = very well). Your answers are anonymous.',
        audience: 'STUDENT',
        kind: 'COURSE_EXIT',
        subjectId,
        targetJson: { sectionIds } as any,
        academicYear: year,
        anonymous: true,
        status: 'OPEN',
        opensAt: new Date(),
        questions: {
          create: cos.map((co, i) => ({
            order: i + 1,
            text: `${co.code}: How well can you now — ${String(co.description || co.code).slice(0, 400)}`,
            type: 'RATING_5',
            coCode: co.code.toUpperCase().trim(),
            subjectWise: false,
          })),
        },
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'OBE',
      action: 'CREATE',
      recordId: survey.id,
      recordLabel: `Course exit survey: ${subject.code} (${year})`,
    });
    return { created: true, surveyId: survey.id, status: survey.status, responses: 0 };
  }

  // ------------------------------------------------------------------
  // OB6: save (freeze) attainment for the year
  // ------------------------------------------------------------------
  private async assertCanSave(tenantId: string, user: any, departmentId: string | null | undefined) {
    const scope = await this.getFacultyObeScope(tenantId, user);
    if (!scope) return; // college admin / OBE desk permission
    const userId = user?.id || user?.userId || user?.sub;
    const staff = await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } });
    const hodDept = staff
      ? await this.prisma.department.findFirst({ where: { tenantId, headStaffId: staff.id }, select: { id: true } })
      : null;
    if (!hodDept || !departmentId || hodDept.id !== departmentId) {
      throw new ForbiddenException('Only the college admin or the Head of the Department can save attainment.');
    }
  }

  async freezeSubjectAttainment(tenantId: string, subjectId: string, academicYear: string | undefined, user?: any) {
    const year = await this.resolveYear(tenantId, academicYear);
    const subject = await this.prisma.subject.findFirst({ where: { id: subjectId, tenantId }, select: { code: true, departmentId: true } });
    if (!subject) throw new NotFoundException('Subject not found.');
    await this.assertCanSave(tenantId, user, subject.departmentId);
    const targets = await this.getObeTargets(tenantId);
    const { coAttainments } = await this.computeSubjectAttainment(tenantId, subjectId, targets, year);
    const notAssessed = coAttainments.filter((c) => c.level === null).map((c) => c.code);
    if (coAttainments.length === 0) throw new BadRequestException('This subject has no course outcomes.');
    if (notAssessed.length === coAttainments.length) {
      throw new BadRequestException(`No marks for ${year} yet: nothing to save.`);
    }
    const userId = user?.id || user?.userId || user?.sub || null;
    const before = await this.prisma.coAttainment.findMany({
      where: { tenantId, academicYear: year, coId: { in: coAttainments.map((c) => c.coId) } },
      select: { coId: true, finalLevel: true },
    });
    const dec = (v: number | null) => (v === null || v === undefined ? null : v);
    await this.prisma.$transaction(
      coAttainments.map((c) =>
        this.prisma.coAttainment.upsert({
          where: { coId_academicYear: { coId: c.coId, academicYear: year } },
          create: {
            tenantId, coId: c.coId, subjectId, academicYear: year,
            targetPercentage: c.target,
            attainedPercentage: c.directAttainment ?? 0,
            cieLevel: dec(c.cieLevel), seeLevel: dec(c.seeLevel), directLevel: dec(c.directLevel),
            indirectLevel: dec(c.indirectLevel), finalLevel: dec(c.finalLevel),
            attained: c.status === 'NOT_ASSESSED' ? null : c.status === 'ATTAINED',
            frozenBy: userId,
          },
          update: {
            subjectId,
            targetPercentage: c.target,
            attainedPercentage: c.directAttainment ?? 0,
            cieLevel: dec(c.cieLevel), seeLevel: dec(c.seeLevel), directLevel: dec(c.directLevel),
            indirectLevel: dec(c.indirectLevel), finalLevel: dec(c.finalLevel),
            attained: c.status === 'NOT_ASSESSED' ? null : c.status === 'ATTAINED',
            frozenBy: userId,
          },
        }),
      ),
    );
    const beforeMap = new Map(before.map((b) => [b.coId, b.finalLevel !== null ? Number(b.finalLevel) : null]));
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'OBE',
      action: before.length ? 'UPDATE' : 'CREATE',
      recordId: subjectId,
      recordLabel: `CO attainment saved: ${subject.code} (${year})`,
      oldValue: before.length ? coAttainments.map((c) => `${c.code}=${beforeMap.get(c.coId) ?? '-'}`).join(', ') : undefined,
      newValue: coAttainments.map((c) => `${c.code}=${c.finalLevel ?? '-'}`).join(', '),
    });
    return { saved: coAttainments.length, notAssessed, academicYear: year };
  }

  async freezeProgramAttainment(tenantId: string, programId: string, academicYear: string | undefined, user?: any) {
    const year = await this.resolveYear(tenantId, academicYear);
    const program = await this.prisma.program.findFirst({ where: { id: programId, tenantId }, select: { code: true, departmentId: true } });
    if (!program) throw new NotFoundException('Program not found.');
    await this.assertCanSave(tenantId, user, program.departmentId);

    // Subjects of this program taught this year (allocated) that have COs.
    const allocs = await this.prisma.facultySubjectAllocation.findMany({
      where: { tenantId, academicYear: year, subject: { programId } },
      select: { subjectId: true, subject: { select: { code: true } } },
    });
    const taught = new Map(allocs.map((a) => [a.subjectId, a.subject?.code || a.subjectId]));
    const withCos = await this.prisma.courseOutcome.findMany({
      where: { tenantId, subjectId: { in: Array.from(taught.keys()) } },
      select: { id: true, subjectId: true },
    });
    const subjectsWithCos = new Set(withCos.map((c) => c.subjectId));
    if (subjectsWithCos.size === 0) throw new BadRequestException(`No subject of ${program.code} taught in ${year} has course outcomes.`);
    const saved = await this.prisma.coAttainment.findMany({
      where: { tenantId, academicYear: year, coId: { in: withCos.map((c) => c.id) } },
      select: { coId: true, finalLevel: true },
    });
    const savedCoIds = new Set(saved.map((s) => s.coId));
    const unsaved = Array.from(subjectsWithCos).filter((sid) => withCos.some((c) => c.subjectId === sid && !savedCoIds.has(c.id)));
    if (unsaved.length > 0) {
      throw new BadRequestException(
        `Save the CO attainment of these subjects first: ${unsaved.map((sid) => taught.get(sid)).join(', ')}.`,
      );
    }

    const targets = await this.getObeTargets(tenantId);
    const poTarget = Number(targets.levels.po_target);
    const levelByCo = new Map(saved.map((s) => [s.coId, s.finalLevel !== null ? Number(s.finalLevel) : null]));
    const mappings = await this.prisma.coPoMapping.findMany({
      where: { tenantId, coId: { in: withCos.map((c) => c.id) }, programOutcome: { programId } },
      select: { coId: true, poId: true, correlationLevel: true, courseOutcome: { select: { subjectId: true } } },
    });
    const acc = new Map<string, { weighted: number; weight: number; subjects: Set<string> }>();
    for (const m of mappings) {
      const lvl = levelByCo.get(m.coId);
      const w = Number(m.correlationLevel || 0);
      if (lvl === null || lvl === undefined || w <= 0) continue;
      const cur = acc.get(m.poId) || { weighted: 0, weight: 0, subjects: new Set<string>() };
      cur.weighted += lvl * w;
      cur.weight += w;
      cur.subjects.add(m.courseOutcome.subjectId);
      acc.set(m.poId, cur);
    }
    const pos = await this.prisma.programOutcome.findMany({ where: { tenantId, programId }, select: { id: true, code: true } });
    const userId = user?.id || user?.userId || user?.sub || null;
    await this.prisma.$transaction(
      pos.map((po) => {
        const a = acc.get(po.id);
        const level = a && a.weight > 0 ? Number((a.weighted / a.weight).toFixed(2)) : null;
        const data = {
          finalLevel: level,
          attained: level === null ? null : level >= poTarget,
          subjectCount: a ? a.subjects.size : 0,
          frozenBy: userId,
        };
        return this.prisma.poAttainment.upsert({
          where: { poId_academicYear: { poId: po.id, academicYear: year } },
          create: { tenantId, programId, poId: po.id, academicYear: year, ...data },
          update: data,
        });
      }),
    );
    await this.auditService?.log({
      tenantId,
      module: 'Academics',
      subModule: 'OBE',
      action: 'UPDATE',
      recordId: programId,
      recordLabel: `PO attainment saved: ${program.code} (${year})`,
    });
    return { saved: pos.length, academicYear: year };
  }
}
