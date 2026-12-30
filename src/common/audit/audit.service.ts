import { Injectable, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { getAuditContext } from './audit-context';
import { AccessService } from '../access/access.service';
import { sendTabularExport, formatDateDDMMYYYY, EXPORT_ROW_CAP } from '../helpers/export.helper';

export type AuditAction =
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'APPROVE'
  | 'REJECT'
  | 'PROVISION'
  | 'RESET'
  | 'LOGIN'
  | string;

export interface AuditLogEntry {
  tenantId?: string | null;
  module: string;
  subModule?: string | null;
  action: AuditAction;
  recordId?: string | number | null;
  recordLabel?: string | null;
  fieldChanged?: string | null;
  oldValue?: any;
  newValue?: any;
  performedBy?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const SENSITIVE_FIELD_PATTERN = /password|secret|token|hash|otp|pin/i;

function serializeValue(val: any, fieldName?: string | null): string | null {
  if (val === undefined || val === null) return null;
  if (fieldName && SENSITIVE_FIELD_PATTERN.test(fieldName)) {
    return 'Hidden for Security';
  }
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val.slice(0, 2000);
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') {
    return String(val);
  }
  try {
    return JSON.stringify(val).slice(0, 2000);
  } catch {
    return String(val).slice(0, 2000);
  }
}

function clamp(str: string | null | undefined, max: number): string | null {
  if (!str) return null;
  const s = String(str).trim();
  return s.length > max ? s.slice(0, max) : s;
}

@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly access?: AccessService,
  ) {}

  private resolvePerformer(explicit?: string | null): string {
    const ctx = getAuditContext();
    const raw = explicit || ctx?.performedBy || 'System';
    return String(raw).slice(0, 255);
  }

  async log(entry: AuditLogEntry): Promise<void> {
    try {
      const ctx = getAuditContext();
      const tenantId = entry.tenantId ?? ctx?.tenantId ?? null;
      const performedBy = this.resolvePerformer(entry.performedBy);
      const ipAddress = clamp(entry.ipAddress ?? ctx?.ipAddress, 50);
      const userAgent = clamp(entry.userAgent ?? ctx?.userAgent, 500);

      await this.prisma.auditLog.create({
        data: {
          tenantId,
          module: clamp(entry.module, 100) || 'General',
          subModule: clamp(entry.subModule, 100),
          action: clamp(String(entry.action || 'UPDATE').toUpperCase(), 50) || 'UPDATE',
          recordId: clamp(entry.recordId != null ? String(entry.recordId) : null, 255),
          recordLabel: clamp(entry.recordLabel, 500),
          fieldChanged: clamp(entry.fieldChanged, 255),
          oldValue: serializeValue(entry.oldValue, entry.fieldChanged),
          newValue: serializeValue(entry.newValue, entry.fieldChanged),
          performedBy,
          ipAddress,
          userAgent,
        },
      });
    } catch (e: any) {
      // Never allow audit logging failures to break core business transactions
      console.warn('[AuditService] Failed to write audit log:', e?.message || e);
    }
  }

  async logDiff(params: {
    tenantId?: string | null;
    module: string;
    subModule?: string | null;
    action?: AuditAction;
    recordId?: string | number | null;
    recordLabel?: string | null;
    before: Record<string, any> | null | undefined;
    after: Record<string, any> | null | undefined;
    fields?: string[];
    performedBy?: string | null;
    skipIfEmpty?: boolean;
  }): Promise<void> {
    try {
      const { before, after, fields } = params;
      if (!before || !after) {
        if (!params.skipIfEmpty) {
          await this.log({
            tenantId: params.tenantId,
            module: params.module,
            subModule: params.subModule,
            action: params.action || 'UPDATE',
            recordId: params.recordId,
            recordLabel: params.recordLabel,
            performedBy: params.performedBy,
          });
        }
        return;
      }

      const keysToCheck =
        fields && fields.length > 0
          ? fields
          : Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).filter(
              (k) => !['updatedAt', 'createdAt', 'id', 'tenantId'].includes(k),
            );

      const diffs: Array<{ field: string; oldVal: any; newVal: any }> = [];
      for (const field of keysToCheck) {
        const oldVal = before[field];
        const newVal = after[field];
        if (newVal === undefined) continue;
        const oldStr = serializeValue(oldVal, field);
        const newStr = serializeValue(newVal, field);
        if (oldStr !== newStr) {
          diffs.push({ field, oldVal, newVal });
        }
      }

      if (diffs.length === 0) {
        if (!params.skipIfEmpty) {
          await this.log({
            tenantId: params.tenantId,
            module: params.module,
            subModule: params.subModule,
            action: params.action || 'UPDATE',
            recordId: params.recordId,
            recordLabel: params.recordLabel,
            performedBy: params.performedBy,
          });
        }
        return;
      }

      for (const d of diffs.slice(0, 15)) {
        await this.log({
          tenantId: params.tenantId,
          module: params.module,
          subModule: params.subModule,
          action: params.action || 'UPDATE',
          recordId: params.recordId,
          recordLabel: params.recordLabel,
          fieldChanged: d.field,
          oldValue: d.oldVal,
          newValue: d.newVal,
          performedBy: params.performedBy,
        });
      }
    } catch (e: any) {
      console.warn('[AuditService] Failed to log diff:', e?.message || e);
    }
  }

  async assertCanViewAuditLogs(tenantId: string | undefined, user: any): Promise<void> {
    if (!user) {
      throw new ForbiddenException('Authentication required to view audit trails.');
    }
    const roleUpper = String(user.role || '').toUpperCase().replace(/-/g, '_');
    if (roleUpper === 'SUPER_ADMIN' || Boolean(user.isOrgAdmin)) {
      return;
    }
    if (!tenantId) {
      throw new ForbiddenException('Tenant context required to inspect audit trails.');
    }
    const userId = user.userId || user.sub || user.id;
    if (this.access && userId && (await this.access.hasAnyPermission(tenantId, userId, ['sys_audit_logs']))) {
      return;
    }
    throw new ForbiddenException(
      'Access denied: requires an institution administrator or the "Inspect audit trails" permission in one of your access groups.',
    );
  }

  private buildWhereClause(tenantId: string | undefined, query: any) {
    const where: any = {};
    if (tenantId) {
      where.tenantId = tenantId;
    }

    if (query?.module && query.module !== 'ALL') {
      where.module = String(query.module);
    }
    if (query?.subModule && query.subModule !== 'ALL') {
      where.subModule = String(query.subModule);
    }
    if (query?.action && query.action !== 'ALL') {
      where.action = String(query.action).toUpperCase();
    }
    if (query?.performedBy && String(query.performedBy).trim()) {
      where.performedBy = {
        contains: String(query.performedBy).trim(),
        mode: 'insensitive',
      };
    }
    if (query?.recordId && String(query.recordId).trim()) {
      where.recordId = String(query.recordId).trim();
    }
    if (query?.search && String(query.search).trim()) {
      const term = String(query.search).trim();
      where.OR = [
        { recordId: { contains: term, mode: 'insensitive' } },
        { recordLabel: { contains: term, mode: 'insensitive' } },
        { performedBy: { contains: term, mode: 'insensitive' } },
        { fieldChanged: { contains: term, mode: 'insensitive' } },
        { oldValue: { contains: term, mode: 'insensitive' } },
        { newValue: { contains: term, mode: 'insensitive' } },
        { module: { contains: term, mode: 'insensitive' } },
        { subModule: { contains: term, mode: 'insensitive' } },
      ];
    }

    if (query?.startDate || query?.endDate) {
      where.performedAt = {};
      if (query.startDate) {
        const start = new Date(query.startDate);
        if (!isNaN(start.getTime())) where.performedAt.gte = start;
      }
      if (query.endDate) {
        const end = new Date(query.endDate);
        if (!isNaN(end.getTime())) {
          // If date-only YYYY-MM-DD, include entire end day
          if (/^\d{4}-\d{2}-\d{2}$/.test(String(query.endDate))) {
            end.setHours(23, 59, 59, 999);
          }
          where.performedAt.lte = end;
        }
      }
      if (Object.keys(where.performedAt).length === 0) {
        delete where.performedAt;
      }
    }

    return where;
  }

  async getModuleSummary(tenantId: string | undefined, query: any = {}) {
    const baseWhere = this.buildWhereClause(tenantId, {
      startDate: query.startDate,
      endDate: query.endDate,
    });

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [grouped, todayCount, latestRows, totalAll] = await Promise.all([
      this.prisma.auditLog.groupBy({
        by: ['module'],
        where: baseWhere,
        _count: { _all: true },
        _max: { performedAt: true },
      }),
      this.prisma.auditLog.count({
        where: {
          ...(tenantId ? { tenantId } : {}),
          performedAt: { gte: todayStart },
        },
      }),
      this.prisma.auditLog.findMany({
        where: baseWhere,
        orderBy: { performedAt: 'desc' },
        take: 200,
        select: {
          module: true,
          performedBy: true,
          performedAt: true,
          action: true,
          recordLabel: true,
        },
      }),
      this.prisma.auditLog.count({ where: baseWhere }),
    ]);

    const latestByModule = new Map<
      string,
      { performedBy: string; performedAt: Date; action: string; recordLabel: string | null }
    >();
    for (const row of latestRows) {
      if (!latestByModule.has(row.module)) {
        latestByModule.set(row.module, {
          performedBy: row.performedBy,
          performedAt: row.performedAt,
          action: row.action,
          recordLabel: row.recordLabel,
        });
      }
    }

    const modules = grouped
      .map((g) => {
        const latest = latestByModule.get(g.module);
        return {
          module: g.module,
          count: g._count._all,
          lastPerformedAt: g._max.performedAt || latest?.performedAt || null,
          lastPerformedBy: latest?.performedBy || null,
          lastAction: latest?.action || null,
          lastRecordLabel: latest?.recordLabel || null,
        };
      })
      .sort((a, b) => {
        const ta = a.lastPerformedAt ? new Date(a.lastPerformedAt).getTime() : 0;
        const tb = b.lastPerformedAt ? new Date(b.lastPerformedAt).getTime() : 0;
        return tb - ta;
      });

    return {
      totalCount: totalAll,
      todayCount,
      modules,
    };
  }

  async queryLogs(tenantId: string | undefined, query: any = {}) {
    const where = this.buildWhereClause(tenantId, query);
    const page = Math.max(1, parseInt(String(query.page || '1'), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(query.limit || '25'), 10) || 25));
    const skip = (page - 1) * limit;

    // Filter metadata scoped by tenant + module (ignoring subModule/actor filter so options remain selectable)
    const metaWhere: any = {};
    if (tenantId) metaWhere.tenantId = tenantId;
    if (query?.module && query.module !== 'ALL') metaWhere.module = String(query.module);

    const [items, total, subModulesRaw, actorsRaw] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { performedAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where: { ...metaWhere, subModule: { not: null } },
        distinct: ['subModule'],
        select: { subModule: true },
        orderBy: { subModule: 'asc' },
        take: 50,
      }),
      this.prisma.auditLog.findMany({
        where: tenantId ? { tenantId } : {},
        distinct: ['performedBy'],
        select: { performedBy: true },
        orderBy: { performedBy: 'asc' },
        take: 100,
      }),
    ]);

    return {
      items: items.map((item) => ({
        ...item,
        id: item.id.toString(),
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      subModules: subModulesRaw.map((s) => s.subModule).filter(Boolean),
      actors: actorsRaw.map((a) => a.performedBy).filter(Boolean),
    };
  }

  async exportLogs(tenantId: string | undefined, query: any = {}, res: any) {
    const where = this.buildWhereClause(tenantId, query);
    const items = await this.prisma.auditLog.findMany({
      where,
      orderBy: { performedAt: 'desc' },
      take: EXPORT_ROW_CAP + 1,
    });

    const maskRow = (r: any) =>
      String(r?.fieldChanged || '').toLowerCase() === 'password' ||
      String(r?.fieldChanged || '').toLowerCase() === 'account password';

    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'audit-trail-logs',
      sheetName: 'Audit Trail Logs',
      columns: [
        { header: 'Date & Time', value: (r: any) => r.performedAt ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).format(new Date(r.performedAt)) : '' },
        { header: 'Module', value: (r: any) => r.module || '' },
        { header: 'Section', value: (r: any) => r.subModule || '' },
        { header: 'Activity Type', value: (r: any) => r.action || '' },
        { header: 'Record', value: (r: any) => r.recordLabel || r.recordId || '' },
        { header: 'Done By', value: (r: any) => r.performedBy || '' },
        { header: 'What Changed', value: (r: any) => r.fieldChanged || '' },
        { header: 'Previous Value', value: (r: any) => (maskRow(r) ? 'Hidden for privacy' : (r.oldValue ?? '')) },
        { header: 'New Value', value: (r: any) => (maskRow(r) ? 'Updated securely' : (r.newValue ?? '')) },
        { header: 'IP Address', value: (r: any) => r.ipAddress || '' },
      ],
      rows: items,
    });
  }
}
