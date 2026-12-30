import { BadRequestException } from '@nestjs/common';
import { Response } from 'express';
import * as XLSX from 'xlsx';

export const EXPORT_ROW_CAP = 50_000;

export interface ExportColumn<T = any> {
  header: string;
  value: (row: T) => string | number | boolean | Date | null | undefined;
}

const IST_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export function formatDateDDMMYYYY(d?: Date | string | null): string {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return String(d);
  return IST_DATE_FORMATTER.format(dt);
}

/**
 * Convert a Date or strict dd/mm/yyyy string into a UTC-midnight Date representing
 * the Asia/Kolkata calendar date so SheetJS writes a true Excel date cell (`t: 'd'`)
 * with `dd/mm/yyyy` formatting.
 */
function toExcelDateCell(v: unknown): Date | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const parts = IST_DATE_FORMATTER.format(v).split('/');
    if (parts.length === 3) {
      return new Date(Date.UTC(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0])));
    }
  }
  if (typeof v === 'string') {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v.trim());
    if (m) {
      const dd = Number(m[1]);
      const mm = Number(m[2]);
      const yyyy = Number(m[3]);
      const probe = new Date(Date.UTC(yyyy, mm - 1, dd));
      if (probe.getUTCFullYear() === yyyy && probe.getUTCMonth() === mm - 1 && probe.getUTCDate() === dd) {
        return probe;
      }
    }
  }
  return null;
}

/**
 * Parse an imported date cell/string strictly as dd/mm/yyyy (or Excel serial / Date object).
 * Rejects yyyy-mm-dd, mm/dd/yyyy, or invalid dates, naming the bad row.
 */
export function parseImportDateDDMMYYYY(
  raw: unknown,
  rowNum: number,
  fieldLabel = 'Date',
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, '0');
    const d = String(raw.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1) {
    const utcDays = Math.floor(raw - 25569);
    const dt = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toISOString().split('T')[0];
    }
  }
  const s = String(raw).trim();
  if (!s) return undefined;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (!m) {
    throw new BadRequestException(
      `Row ${rowNum}: ${fieldLabel} "${s}" must be in dd/mm/yyyy format (e.g. 14/12/2026).`,
    );
  }
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  const yyyy = Number(m[3]);
  const probe = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (probe.getUTCFullYear() !== yyyy || probe.getUTCMonth() !== mm - 1 || probe.getUTCDate() !== dd) {
    throw new BadRequestException(`Row ${rowNum}: ${fieldLabel} "${s}" is not a valid calendar date.`);
  }
  return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

/**
 * Parse YYYY-MM-DD (or ISO) filter bounds in Asia/Kolkata (+05:30)
 * so UTC servers do not shift midnight/end-of-day by a day.
 */
export function istDateRangeBounds(from?: string, to?: string): { gte?: Date; lte?: Date } | undefined {
  if (!from && !to) return undefined;
  const bounds: { gte?: Date; lte?: Date } = {};
  if (from) {
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(String(from).trim())
      ? `${String(from).trim()}T00:00:00.000+05:30`
      : String(from).trim();
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) bounds.gte = d;
  }
  if (to) {
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(String(to).trim())
      ? `${String(to).trim()}T23:59:59.999+05:30`
      : String(to).trim();
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) bounds.lte = d;
  }
  return Object.keys(bounds).length > 0 ? bounds : undefined;
}

export function sendTabularExport<T>(
  res: Response,
  opts: {
    filename: string;
    sheetName?: string;
    format?: string;
    columns: ExportColumn<T>[];
    rows: T[];
  },
) {
  const safeName = opts.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const fmt = String(opts.format || 'xlsx').toLowerCase() === 'csv' ? 'csv' : 'xlsx';
  const truncated = opts.rows.length > EXPORT_ROW_CAP;
  const capped = opts.rows.slice(0, EXPORT_ROW_CAP);

  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Disposition, X-Export-Truncated, X-Export-Limit',
  );
  if (truncated) {
    res.setHeader('X-Export-Truncated', 'true');
    res.setHeader('X-Export-Limit', String(EXPORT_ROW_CAP));
  }

  const headers = opts.columns.map((c) => c.header);
  const aoa: any[][] = [
    headers,
    ...capped.map((row) =>
      opts.columns.map((c) => {
        const v = c.value(row);
        if (v === null || v === undefined) return '';
        if (fmt === 'xlsx') {
          const excelDate = toExcelDateCell(v);
          if (excelDate) return excelDate;
        }
        if (v instanceof Date) return formatDateDDMMYYYY(v);
        return v;
      }),
    ),
  ];

  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: fmt === 'xlsx' });
  if (fmt === 'xlsx') {
    for (const addr of Object.keys(ws)) {
      if (addr.startsWith('!')) continue;
      if (ws[addr]?.t === 'd') {
        ws[addr].z = 'dd/mm/yyyy';
      }
    }
  }

  if (fmt === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.csv"`);
    res.send('\uFEFF' + csv);
    return;
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, (opts.sheetName || 'Export').slice(0, 31));
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}.xlsx"`);
  res.send(buf);
}
