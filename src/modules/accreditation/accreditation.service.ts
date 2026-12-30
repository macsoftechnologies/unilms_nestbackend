import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as XLSX from 'xlsx';
import { PrismaService } from '../../prisma/prisma.service';
import { computeAutoMetric } from './metrics/auto-metrics';

@Injectable()
export class AccreditationService {
  constructor(private readonly prisma: PrismaService) {}

  async loadBundledFrameworks() {
    const dir = path.join(__dirname, 'frameworks');
    const fallbackDir = path.join(process.cwd(), 'src', 'modules', 'accreditation', 'frameworks');
    const targetDir = fs.existsSync(dir) ? dir : fallbackDir;

    if (!fs.existsSync(targetDir)) {
      throw new NotFoundException('Framework definitions directory not found.');
    }

    const files = fs.readdirSync(targetDir).filter((f) => f.endsWith('.json'));
    const loaded: any[] = [];

    for (const f of files) {
      const raw = JSON.parse(fs.readFileSync(path.join(targetDir, f), 'utf8'));
      const fw = await this.prisma.accreditationFramework.upsert({
        where: { code_version: { code: raw.code, version: raw.version } },
        update: { name: raw.name, active: true },
        create: { code: raw.code, version: raw.version, name: raw.name, active: true },
      });

      for (const m of raw.metrics || []) {
        await this.prisma.accreditationMetric.upsert({
          where: { frameworkId_code: { frameworkId: fw.id, code: m.code } },
          update: {
            criterion: m.criterion,
            title: m.title,
            type: m.type || 'QUANTITATIVE',
            source: m.source || 'MANUAL',
            unit: m.unit || null,
            order: Number(m.order) || 1,
          },
          create: {
            frameworkId: fw.id,
            criterion: m.criterion,
            code: m.code,
            title: m.title,
            type: m.type || 'QUANTITATIVE',
            source: m.source || 'MANUAL',
            unit: m.unit || null,
            order: Number(m.order) || 1,
          },
        });
      }

      loaded.push({ id: fw.id, code: fw.code, version: fw.version, metricsCount: (raw.metrics || []).length });
    }

    return { loaded };
  }

  async listFrameworks() {
    const count = await this.prisma.accreditationFramework.count();
    if (count === 0) {
      await this.loadBundledFrameworks();
    }
    return this.prisma.accreditationFramework.findMany({
      where: { active: true },
      include: { _count: { select: { metrics: true } } },
      orderBy: [{ code: 'asc' }, { version: 'desc' }],
    });
  }

  async getDashboard(tenantId: string, frameworkId?: string, academicYear = '2026-27') {
    const frameworks = await this.listFrameworks();
    const targetFramework = frameworkId
      ? frameworks.find((f) => f.id === frameworkId) || frameworks[0]
      : frameworks[0];

    if (!targetFramework) {
      return { framework: null, academicYear, criteria: [], totals: { total: 0, final: 0, reviewed: 0, draft: 0 } };
    }

    const metrics = await this.prisma.accreditationMetric.findMany({
      where: { frameworkId: targetFramework.id },
      include: {
        evidences: {
          where: { tenantId, academicYear },
          take: 1,
        },
      },
      orderBy: { order: 'asc' },
    });

    const critMap = new Map<string, { criterion: string; total: number; final: number; reviewed: number; draft: number }>();
    let finalCount = 0;
    let reviewedCount = 0;
    let draftCount = 0;

    for (const m of metrics) {
      const ev = m.evidences[0] || null;
      const st = ev?.status || 'DRAFT';
      if (st === 'FINAL') finalCount += 1;
      else if (st === 'REVIEWED') reviewedCount += 1;
      else draftCount += 1;

      const c = critMap.get(m.criterion) || {
        criterion: m.criterion,
        total: 0,
        final: 0,
        reviewed: 0,
        draft: 0,
      };
      c.total += 1;
      if (st === 'FINAL') c.final += 1;
      else if (st === 'REVIEWED') c.reviewed += 1;
      else c.draft += 1;
      critMap.set(m.criterion, c);
    }

    return {
      framework: targetFramework,
      academicYear,
      criteria: Array.from(critMap.values()),
      totals: {
        total: metrics.length,
        final: finalCount,
        reviewed: reviewedCount,
        draft: draftCount,
      },
    };
  }

  async getMetrics(tenantId: string, frameworkId: string, academicYear = '2026-27', criterion?: string) {
    const where: any = { frameworkId };
    if (criterion) where.criterion = criterion;

    const metrics = await this.prisma.accreditationMetric.findMany({
      where,
      include: {
        evidences: {
          where: { tenantId, academicYear },
          include: {
            owner: { select: { id: true, firstName: true, lastName: true, employeeCode: true } },
          },
          take: 1,
        },
      },
      orderBy: { order: 'asc' },
    });

    return metrics.map((m) => ({
      ...m,
      evidence: m.evidences[0] || null,
    }));
  }

  async refreshAutoMetric(tenantId: string, metricId: string, academicYear = '2026-27', user?: any) {
    const metric = await this.prisma.accreditationMetric.findUnique({ where: { id: metricId } });
    if (!metric) throw new NotFoundException('Metric not found.');
    if (!metric.source.startsWith('AUTO:')) {
      throw new BadRequestException('Only AUTO metrics can be refreshed automatically.');
    }

    let result: any;
    try {
      result = await computeAutoMetric(this.prisma, tenantId, metric.source, academicYear);
    } catch (err: any) {
      // Return a readable error instead of letting the request fail without a response.
      throw new BadRequestException(`Could not calculate ${metric.code} for ${academicYear}: ${err?.message || 'unexpected error'}.`);
    }
    // Make sure the result can be stored and sent as JSON (no BigInt or Decimal objects).
    result = JSON.parse(JSON.stringify(result, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
    const userId = user?.id || user?.userId || user?.sub || null;

    const evidence = await this.prisma.accreditationEvidence.upsert({
      where: { tenantId_metricId_academicYear: { tenantId, metricId, academicYear } },
      update: {
        value: result as any,
        updatedBy: userId,
      },
      create: {
        tenantId,
        metricId,
        academicYear,
        value: result as any,
        status: 'DRAFT',
        updatedBy: userId,
      },
    });

    return { metric, evidence, computed: result };
  }

  async saveEvidence(tenantId: string, metricId: string, body: any, user?: any) {
    const metric = await this.prisma.accreditationMetric.findUnique({ where: { id: metricId } });
    if (!metric) throw new NotFoundException('Metric not found.');

    const academicYear = String(body?.academicYear || '2026-27').trim();
    const status = String(body?.status || 'DRAFT').toUpperCase();
    if (!['DRAFT', 'REVIEWED', 'FINAL'].includes(status)) {
      throw new BadRequestException('Status must be DRAFT, REVIEWED or FINAL.');
    }

    const userId = user?.id || user?.userId || user?.sub || null;
    const data: any = {
      status,
      updatedBy: userId,
    };
    if (body?.value !== undefined) data.value = body.value;
    if (body?.narrative !== undefined) data.narrative = body.narrative ? String(body.narrative) : null;
    if (body?.comments !== undefined) data.comments = body.comments ? String(body.comments) : null;
    if (body?.ownerStaffId !== undefined) data.ownerStaffId = body.ownerStaffId || null;
    if (Array.isArray(body?.fileIds)) data.fileIds = body.fileIds.map(String);

    return this.prisma.accreditationEvidence.upsert({
      where: { tenantId_metricId_academicYear: { tenantId, metricId, academicYear } },
      update: data,
      create: {
        tenantId,
        metricId,
        academicYear,
        ...data,
      },
    });
  }

  private async getFrameworkMetricsForExport(tenantId: string, code: string, academicYear: string) {
    await this.listFrameworks();
    const fw = await this.prisma.accreditationFramework.findFirst({
      where: { code, active: true },
      orderBy: { version: 'desc' },
    });
    if (!fw) throw new NotFoundException(`Framework ${code} not found.`);

    const metrics = await this.prisma.accreditationMetric.findMany({
      where: { frameworkId: fw.id },
      include: {
        evidences: { where: { tenantId, academicYear }, take: 1 },
      },
      orderBy: { order: 'asc' },
    });

    return { framework: fw, metrics };
  }

  private buildReportPdfBuffer(lines: string[]): Buffer {
    const esc = (s: string) => String(s || '').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[^\x20-\x7E]/g, ' ');
    const body = lines.slice(0, 48).map((l, idx) => `BT /F1 10 Tf 40 ${760 - idx * 14} Td (${esc(l.slice(0, 95))}) Tj ET`).join('\n');
    const stream = `1 0 0 1 0 0 cm\n${body}`;
    const objects = [
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
      '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
      `5 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (const obj of objects) {
      offsets.push(Buffer.byteLength(pdf, 'utf8'));
      pdf += obj + '\n';
    }
    const xrefStart = Buffer.byteLength(pdf, 'utf8');
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) {
      pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
    return Buffer.from(pdf, 'utf8');
  }

  async exportNaac(tenantId: string, academicYear = '2026-27', format = 'xlsx', res: any) {
    const { framework, metrics } = await this.getFrameworkMetricsForExport(tenantId, 'NAAC', academicYear);

    if (format === 'pdf') {
      const lines: string[] = [
        `${framework.name} -- Academic Year ${academicYear}`,
        '',
        ...metrics.map((m) => {
          const ev = m.evidences[0];
          const v = ev?.value as any;
          const val = !v ? 'Not computed' : v.value === null ? (v.note || 'Not enough data') : v.value ?? JSON.stringify(v);
          return `${m.code} [${ev?.status || 'DRAFT'}] ${m.title}: ${val}`;
        }),
      ];
      const pdfBuf = this.buildReportPdfBuffer(lines);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="naac-${academicYear}.pdf"`);
      return res.send(pdfBuf);
    }

    const wb = XLSX.utils.book_new();
    const summaryRows = metrics.map((m) => {
      const ev = m.evidences[0];
      const valObj = ev?.value as any;
      return {
        Criterion: m.criterion,
        Code: m.code,
        Metric: m.title,
        Type: m.type,
        Source: m.source,
        Value: valObj?.value ?? (valObj?.note || ''),
        Unit: m.unit || valObj?.unit || '',
        Status: ev?.status || 'DRAFT',
        Narrative: ev?.narrative || '',
      };
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'NAAC_Metrics');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="naac-${academicYear}.xlsx"`);
    return res.send(buf);
  }

  async exportNba(tenantId: string, academicYear = '2026-27', res: any) {
    const { metrics } = await this.getFrameworkMetricsForExport(tenantId, 'NBA', academicYear);
    const coAttainments = await this.prisma.coAttainment.findMany({
      where: { tenantId, academicYear },
      include: {
        courseOutcome: {
          select: { code: true, subject: { select: { code: true, name: true, program: { select: { code: true } } } } },
        },
      },
    });

    const wb = XLSX.utils.book_new();
    const sarRows = metrics.map((m) => {
      const ev = m.evidences[0];
      return {
        Criterion: m.criterion,
        Code: m.code,
        Metric: m.title,
        Value: (ev?.value as any)?.value ?? ((ev?.value as any)?.note || ''),
        Status: ev?.status || 'DRAFT',
        Narrative: ev?.narrative || '',
      };
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sarRows), 'NBA_SAR');

    const obeRows = coAttainments.map((c) => ({
      Program: c.courseOutcome?.subject?.program?.code || '—',
      SubjectCode: c.courseOutcome?.subject?.code || '—',
      SubjectName: c.courseOutcome?.subject?.name || '—',
      CO: c.courseOutcome?.code || '—',
      TargetPercentage: Number(c.targetPercentage || 0),
      AttainedPercentage: Number(c.attainedPercentage || 0),
      DirectLevel: c.directLevel !== null && c.directLevel !== undefined ? Number(c.directLevel) : null,
      IndirectLevel: c.indirectLevel !== null && c.indirectLevel !== undefined ? Number(c.indirectLevel) : null,
      FinalLevel: c.finalLevel !== null && c.finalLevel !== undefined ? Number(c.finalLevel) : null,
      Attained: c.attained === true ? 'Yes' : (c.attained === false ? 'No' : 'Pending'),
    }));
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(obeRows.length ? obeRows : [{ Info: 'No OBE attainment rows for this year' }]),
      'CO_PO_Attainment',
    );

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="nba-sar-${academicYear}.xlsx"`);
    return res.send(buf);
  }

  async exportNirf(tenantId: string, academicYear = '2026-27', res: any) {
    const { metrics } = await this.getFrameworkMetricsForExport(tenantId, 'NIRF', academicYear);
    const wb = XLSX.utils.book_new();
    const rows = metrics.map((m) => {
      const ev = m.evidences[0];
      return {
        Parameter: m.criterion,
        NIRF_Code: m.code,
        Description: m.title,
        Value: (ev?.value as any)?.value ?? ((ev?.value as any)?.note || ''),
        Unit: m.unit || '',
        Status: ev?.status || 'DRAFT',
      };
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'NIRF_DCS');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="nirf-dcs-${academicYear}.xlsx"`);
    return res.send(buf);
  }
}
