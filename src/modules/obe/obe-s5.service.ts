import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';

@Injectable()
export class ObeS5Service {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ==========================================
  // 1. INDIRECT PO ATTAINMENT FROM OBE SURVEYS
  // ==========================================
  async getIndirectPoAttainment(tenantId: string, programId: string, academicYear?: string) {
    if (!programId) throw new BadRequestException('programId is required.');

    const [pos, surveys, directPos, targets] = await Promise.all([
      this.prisma.programOutcome.findMany({
        where: { tenantId, programId },
        orderBy: { code: 'asc' },
      }),
      this.prisma.survey.findMany({
        where: {
          tenantId,
          kind: { in: ['PROGRAM_EXIT', 'ALUMNI', 'EMPLOYER', 'PARENT'] },
          ...(academicYear ? { academicYear } : {}),
          OR: [{ programId }, { programId: null }],
        },
        include: {
          questions: true,
          responses: true,
        },
      }),
      this.prisma.poAttainment.findMany({
        where: { tenantId, programId, ...(academicYear ? { academicYear } : {}) },
      }),
      this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:obe_targets` } }),
    ]);

    const tVal: any = targets?.value || {};
    const directWeight = Number(tVal?.poDirectWeightPct ?? 80) / 100;
    const indirectWeight = Number(tVal?.poIndirectWeightPct ?? 20) / 100;

    // Accumulate ratings per outcome code across surveys
    const ratingsByCode = new Map<string, number[]>();
    for (const s of surveys) {
      const qOutcomeMap = new Map<string, string[]>();
      for (const q of s.questions) {
        const codes = Array.isArray(q.outcomeCodesJson) ? (q.outcomeCodesJson as string[]) : [];
        if (codes.length > 0) qOutcomeMap.set(q.id, codes.map((c) => String(c).toUpperCase()));
      }
      for (const resp of s.responses) {
        const answers: any = resp.answers || {};
        const items = Array.isArray(answers)
          ? answers
          : Object.entries(answers).map(([questionId, value]) => ({ questionId, value }));
        for (const item of items) {
          const qId = item.questionId || item.id;
          const val = Number(item.value ?? item.rating ?? item.score);
          if (!qId || !Number.isFinite(val)) continue;
          const codes = qOutcomeMap.get(qId) || [];
          for (const code of codes) {
            const arr = ratingsByCode.get(code) || [];
            arr.push(val);
            ratingsByCode.set(code, arr);
          }
        }
      }
    }

    const directByPo = new Map(directPos.map((d) => [d.poId, Number(d.finalLevel || 0)]));

    return pos.map((po) => {
      const ratings = ratingsByCode.get(po.code.toUpperCase()) || [];
      const avgRating = ratings.length > 0 ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null;
      const indirectLevel = avgRating === null ? null : avgRating >= 4 ? 3 : avgRating >= 3 ? 2 : avgRating >= 2 ? 1 : 0;
      const directLevel = Number(directByPo.get(po.id) ?? 0);
      const finalLevel =
        indirectLevel !== null
          ? Number((directLevel * directWeight + indirectLevel * indirectWeight).toFixed(2))
          : directLevel;
      return {
        poId: po.id,
        code: po.code,
        title: po.title,
        responseCount: ratings.length,
        avgRating: avgRating !== null ? Number(avgRating.toFixed(2)) : null,
        directLevel,
        indirectLevel,
        finalLevel,
        directWeightPct: Math.round(directWeight * 100),
        indirectWeightPct: Math.round(indirectWeight * 100),
      };
    });
  }

  // ==========================================
  // 2. OBE ACTION-TAKEN REPORT
  // ==========================================
  async listActionPlans(tenantId: string, query: any = {}) {
    const where: any = { tenantId };
    if (query.programId) where.programId = query.programId;
    if (query.academicYear) where.academicYear = query.academicYear;
    if (query.level) where.level = String(query.level).toUpperCase();
    if (query.status && query.status !== 'ALL') where.status = String(query.status).toUpperCase();

    return this.prisma.obeActionPlan.findMany({
      where,
      orderBy: [{ academicYear: 'desc' }, { level: 'asc' }, { createdAt: 'desc' }],
    });
  }

  async generateActionPlansFromFrozen(tenantId: string, programId: string, academicYear: string) {
    if (!programId || !academicYear) {
      throw new BadRequestException('programId and academicYear are required.');
    }

    const [coBelow, poBelow] = await Promise.all([
      this.prisma.coAttainment.findMany({
        where: {
          tenantId,
          academicYear,
          attained: false,
          courseOutcome: { subject: { programId } },
        },
        include: { courseOutcome: true },
      }),
      this.prisma.poAttainment.findMany({
        where: { tenantId, programId, academicYear, attained: false },
      }),
    ]);

    let created = 0;
    for (const c of coBelow) {
      const exists = await this.prisma.obeActionPlan.findFirst({
        where: { tenantId, programId, academicYear, level: 'CO', outcomeId: c.coId },
      });
      if (!exists) {
        await this.prisma.obeActionPlan.create({
          data: {
            tenantId,
            programId,
            level: 'CO',
            outcomeId: c.coId,
            subjectId: c.subjectId || c.courseOutcome?.subjectId || null,
            academicYear,
            targetLevel: Number(c.targetPercentage || 60),
            attainedLevel: Number(c.attainedPercentage || 0),
            status: 'PLANNED',
          },
        });
        created++;
      }
    }

    for (const p of poBelow) {
      const exists = await this.prisma.obeActionPlan.findFirst({
        where: { tenantId, programId, academicYear, level: 'PO', outcomeId: p.poId },
      });
      if (!exists) {
        await this.prisma.obeActionPlan.create({
          data: {
            tenantId,
            programId,
            level: 'PO',
            outcomeId: p.poId,
            academicYear,
            targetLevel: 2.0,
            attainedLevel: Number(p.finalLevel || 0),
            status: 'PLANNED',
          },
        });
        created++;
      }
    }

    return { created };
  }

  async updateActionPlan(tenantId: string, id: string, dto: any, user?: any) {
    const existing = await this.prisma.obeActionPlan.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Action plan not found.');
    const nextStatus = dto.status ? String(dto.status).toUpperCase() : existing.status;
    if (!['PLANNED', 'IN_PROGRESS', 'DONE', 'VERIFIED'].includes(nextStatus)) {
      throw new BadRequestException('Invalid status.');
    }
    const updated = await this.prisma.obeActionPlan.update({
      where: { id },
      data: {
        gapReason: dto.gapReason !== undefined ? dto.gapReason : existing.gapReason,
        actionPlanned: dto.actionPlanned !== undefined ? dto.actionPlanned : existing.actionPlanned,
        responsibleStaffId: dto.responsibleStaffId !== undefined ? dto.responsibleStaffId || null : existing.responsibleStaffId,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : existing.dueDate,
        evidenceFileIds: Array.isArray(dto.evidenceFileIds) ? dto.evidenceFileIds : existing.evidenceFileIds,
        status: nextStatus,
        verifiedBy: nextStatus === 'VERIFIED' ? user?.id || user?.userId || user?.sub || null : existing.verifiedBy,
        verifiedAt: nextStatus === 'VERIFIED' ? new Date() : existing.verifiedAt,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'OBE',
      subModule: 'Action Plans',
      action: 'UPDATE',
      recordId: id,
      oldValue: { status: existing.status },
      newValue: { status: nextStatus },
      performedBy: user?.email || user?.name || 'IQAC',
    });
    return updated;
  }

  // ==========================================
  // 3. COURSE ARTICULATION MATRIX
  // ==========================================
  async getCourseArticulationMatrix(tenantId: string, programId: string, regulationId?: string) {
    if (!programId) throw new BadRequestException('programId is required.');

    const [pos, subjects] = await Promise.all([
      this.prisma.programOutcome.findMany({
        where: { tenantId, programId },
        orderBy: { code: 'asc' },
      }),
      this.prisma.subject.findMany({
        where: {
          tenantId,
          programId,
          ...(regulationId ? { regulationId } : {}),
          status: { equals: 'active', mode: 'insensitive' },
        },
        include: {
          courseOutcomes: {
            include: {
              mappings: true,
            },
            orderBy: { code: 'asc' },
          },
        },
        orderBy: [{ semester: 'asc' }, { code: 'asc' }],
      }),
    ]);

    const rows = subjects.map((subj) => {
      const poAverages: Record<string, number | null> = {};
      for (const po of pos) {
        const vals: number[] = [];
        for (const co of subj.courseOutcomes) {
          const m = co.mappings.find((x) => x.poId === po.id);
          if (m && m.correlationLevel > 0) vals.push(m.correlationLevel);
        }
        poAverages[po.code] = vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : null;
      }
      return {
        subjectId: subj.id,
        subjectCode: subj.code,
        subjectName: subj.name,
        semester: subj.semester,
        poAverages,
        coMatrices: subj.courseOutcomes.map((co) => ({
          coCode: co.code,
          description: co.description,
          mappings: Object.fromEntries(
            pos.map((po) => {
              const m = co.mappings.find((x) => x.poId === po.id);
              return [po.code, m ? m.correlationLevel : null];
            }),
          ),
        })),
      };
    });

    const programAverages: Record<string, number | null> = {};
    for (const po of pos) {
      const vals = rows.map((r) => r.poAverages[po.code]).filter((v): v is number => v !== null);
      programAverages[po.code] = vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : null;
    }

    return {
      outcomes: pos.map((p) => ({ id: p.id, code: p.code, title: p.title })),
      rows,
      programAverages,
    };
  }
}
