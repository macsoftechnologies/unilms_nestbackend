import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as crypto from 'crypto';
import * as XLSX from 'xlsx';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { formatDateDDMMYYYY, sendTabularExport } from '../../common/helpers/export.helper';

const CSV_PRESETS: Record<string, any> = {
  ESSL: {
    preset: 'ESSL',
    idType: 'biometricId',
    idColumn: 'Employee Code',
    dateColumn: 'Date',
    timeColumn: 'Time',
    datetimeColumn: '',
    dateFormat: 'DD/MM/YYYY',
  },
  ZKTECO: {
    preset: 'ZKTECO',
    idType: 'biometricId',
    idColumn: 'AC-No.',
    dateColumn: '',
    timeColumn: '',
    datetimeColumn: 'Time',
    dateFormat: 'YYYY-MM-DD',
  },
};

function hashDeviceKey(rawKey: string): string {
  return crypto.createHash('sha256').update(String(rawKey || '').trim()).digest('hex');
}

function toIstDateStr(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function parseIstDateRange(dateStr: string): { start: Date; end: Date; dbDate: Date } {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) throw new BadRequestException(`Invalid date "${dateStr}". Expected YYYY-MM-DD.`);
  const start = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0) - 330 * 60 * 1000);
  const end = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999) - 330 * 60 * 1000);
  const dbDate = new Date(Date.UTC(y, m - 1, d));
  return { start, end, dbDate };
}

function parseFlexibleDate(val: string, fmt: string): string | null {
  const s = String(val || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parts = s.split(/[\/\-]/).map((p) => p.trim());
  if (parts.length !== 3) return null;
  let day = 0, month = 0, year = 0;
  if (fmt === 'MM/DD/YYYY') {
    month = Number(parts[0]);
    day = Number(parts[1]);
    year = Number(parts[2]);
  } else {
    day = Number(parts[0]);
    month = Number(parts[1]);
    year = Number(parts[2]);
  }
  if (!year || !month || !day || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

@Injectable()
export class StaffAttendanceService {
  private readonly logger = new Logger(StaffAttendanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  // ================= SHIFTS =================
  async listShifts(tenantId: string) {
    return this.prisma.staffShift.findMany({
      where: { tenantId },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
      include: { _count: { select: { staffProfiles: true } } },
    });
  }

  async createShift(tenantId: string, dto: any) {
    if (!dto?.name || !dto?.startTime || !dto?.endTime) {
      throw new BadRequestException('Shift name, startTime and endTime are required.');
    }
    const isDefault = Boolean(dto.isDefault);
    if (isDefault) {
      await this.prisma.staffShift.updateMany({ where: { tenantId }, data: { isDefault: false } });
    }
    return this.prisma.staffShift.create({
      data: {
        tenantId,
        name: String(dto.name).trim(),
        startTime: String(dto.startTime).trim().slice(0, 5),
        endTime: String(dto.endTime).trim().slice(0, 5),
        graceMinutes: Number(dto.graceMinutes ?? 10),
        halfDayAfterMinutes: Number(dto.halfDayAfterMinutes ?? 120),
        minHoursFullDay: Number(dto.minHoursFullDay ?? 6.0),
        weeklyOffDays: Array.isArray(dto.weeklyOffDays) ? dto.weeklyOffDays.map(Number) : [0],
        isDefault,
      },
    });
  }

  async updateShift(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.staffShift.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Shift not found.');
    if (dto.isDefault === true) {
      await this.prisma.staffShift.updateMany({ where: { tenantId, NOT: { id } }, data: { isDefault: false } });
    }
    return this.prisma.staffShift.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: String(dto.name).trim() } : {}),
        ...(dto.startTime !== undefined ? { startTime: String(dto.startTime).trim().slice(0, 5) } : {}),
        ...(dto.endTime !== undefined ? { endTime: String(dto.endTime).trim().slice(0, 5) } : {}),
        ...(dto.graceMinutes !== undefined ? { graceMinutes: Number(dto.graceMinutes) } : {}),
        ...(dto.halfDayAfterMinutes !== undefined ? { halfDayAfterMinutes: Number(dto.halfDayAfterMinutes) } : {}),
        ...(dto.minHoursFullDay !== undefined ? { minHoursFullDay: Number(dto.minHoursFullDay) } : {}),
        ...(Array.isArray(dto.weeklyOffDays) ? { weeklyOffDays: dto.weeklyOffDays.map(Number) } : {}),
        ...(dto.isDefault !== undefined ? { isDefault: Boolean(dto.isDefault) } : {}),
      },
    });
  }

  async deleteShift(tenantId: string, id: string) {
    const existing = await this.prisma.staffShift.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Shift not found.');
    await this.prisma.staffShift.delete({ where: { id } });
    return { deleted: true };
  }

  async assignStaffAttendanceMeta(tenantId: string, staffId: string, dto: { shiftId?: string | null; biometricId?: string | null }) {
    const staff = await this.prisma.staffProfile.findFirst({ where: { id: staffId, tenantId } });
    if (!staff) throw new NotFoundException('Staff member not found.');
    if (dto.shiftId) {
      const shift = await this.prisma.staffShift.findFirst({ where: { id: dto.shiftId, tenantId } });
      if (!shift) throw new BadRequestException('Selected shift does not belong to this institution.');
    }
    const bio = dto.biometricId !== undefined ? (dto.biometricId ? String(dto.biometricId).trim() : null) : undefined;
    if (bio) {
      const clash = await this.prisma.staffProfile.findFirst({
        where: { tenantId, biometricId: bio, NOT: { id: staffId } },
        select: { id: true, firstName: true, lastName: true },
      });
      if (clash) {
        throw new BadRequestException(`Biometric ID "${bio}" is already assigned to ${clash.firstName} ${clash.lastName || ''}.`);
      }
    }
    return this.prisma.staffProfile.update({
      where: { id: staffId },
      data: {
        ...(dto.shiftId !== undefined ? { shiftId: dto.shiftId || null } : {}),
        ...(bio !== undefined ? { biometricId: bio } : {}),
      },
      select: { id: true, employeeCode: true, firstName: true, lastName: true, shiftId: true, biometricId: true },
    });
  }

  // ================= DEVICES =================
  async listDevices(tenantId: string) {
    return this.prisma.attendanceDevice.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, location: true, serialNumber: true, isActive: true, lastSeenAt: true, createdAt: true },
    });
  }

  async createDevice(tenantId: string, dto: any) {
    if (!dto?.name) throw new BadRequestException('Device name is required.');
    const rawKey = `unilms_dev_${crypto.randomBytes(24).toString('hex')}`;
    const apiKeyHash = hashDeviceKey(rawKey);
    const serialNumber = dto.serialNumber ? String(dto.serialNumber).trim() : null;
    const created = await this.prisma.attendanceDevice.create({
      data: {
        tenantId,
        name: String(dto.name).trim(),
        location: dto.location ? String(dto.location).trim() : null,
        serialNumber,
        apiKeyHash,
        isActive: true,
      },
      select: { id: true, name: true, location: true, serialNumber: true, isActive: true, createdAt: true },
    });
    await this.auditService?.log({
      tenantId,
      module: 'HR & Payroll',
      subModule: 'Attendance Devices',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Attendance device created: ${created.name}`,
    });
    // Returned once — never stored or shown again.
    return { ...created, apiKey: rawKey };
  }

  async getAttendanceSettings(tenantId: string) {
    const rec = await this.prisma.platformSetting.findUnique({
      where: { key: `${tenantId}:staff_attendance_enabled` },
    });
    const enabled = rec ? (rec.value as any)?.enabled !== false : true;
    return { enabled };
  }

  async saveAttendanceSettings(tenantId: string, dto: { enabled?: boolean }) {
    const enabled = dto?.enabled !== false;
    await this.prisma.platformSetting.upsert({
      where: { key: `${tenantId}:staff_attendance_enabled` },
      create: { key: `${tenantId}:staff_attendance_enabled`, value: { enabled } },
      update: { value: { enabled } },
    });
    return { enabled };
  }

  async ingestAdmsPunches(serialNumber: string, rawBody: string) {
    const sn = String(serialNumber || '').trim();
    if (!sn) throw new UnauthorizedException('Missing device serial number (SN).');
    const device = await this.prisma.attendanceDevice.findFirst({ where: { serialNumber: sn } });
    if (!device) throw new UnauthorizedException('Unknown device serial number.');
    if (!device.isActive) throw new ForbiddenException('This attendance device is deactivated.');

    const lines = String(rawBody || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const parsed: { biometricId: string; punchAt: string }[] = [];
    for (const line of lines) {
      const parts = line.split('\t');
      if (parts.length >= 2) {
        const bio = parts[0].trim();
        const ts = parts[1].trim().replace(' ', 'T') + '+05:30';
        if (bio && !Number.isNaN(new Date(ts).getTime())) {
          parsed.push({ biometricId: bio, punchAt: ts });
        }
      }
    }
    if (parsed.length === 0) return 'OK: 0';

    const bioIds = Array.from(new Set(parsed.map((p) => p.biometricId)));
    const staffRows = await this.prisma.staffProfile.findMany({
      where: { tenantId: device.tenantId, biometricId: { in: bioIds }, status: { equals: 'active', mode: 'insensitive' } },
      select: { id: true, biometricId: true },
    });
    const staffByBio = new Map<string, string>(staffRows.map((s) => [s.biometricId!, s.id]));
    const toInsert = parsed
      .map((p) => ({
        tenantId: device.tenantId,
        staffId: staffByBio.get(p.biometricId)!,
        punchAt: new Date(p.punchAt),
        source: 'DEVICE',
        deviceId: device.id,
      }))
      .filter((r) => Boolean(r.staffId));

    const res = toInsert.length > 0
      ? await this.prisma.staffPunch.createMany({ data: toInsert, skipDuplicates: true })
      : { count: 0 };
    await this.prisma.attendanceDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date() } });
    return `OK: ${res.count}`;
  }

  async toggleDevice(tenantId: string, id: string, isActive: boolean) {
    const dev = await this.prisma.attendanceDevice.findFirst({ where: { id, tenantId } });
    if (!dev) throw new NotFoundException('Device not found.');
    return this.prisma.attendanceDevice.update({
      where: { id },
      data: { isActive: Boolean(isActive) },
      select: { id: true, name: true, location: true, isActive: true, lastSeenAt: true },
    });
  }

  async deleteDevice(tenantId: string, id: string) {
    const dev = await this.prisma.attendanceDevice.findFirst({ where: { id, tenantId } });
    if (!dev) throw new NotFoundException('Device not found.');
    await this.prisma.attendanceDevice.delete({ where: { id } });
    return { deleted: true };
  }

  // ================= DEVICE PUNCH INGESTION =================
  async ingestDevicePunches(rawApiKey: string, body: any[]) {
    if (!rawApiKey) throw new UnauthorizedException('X-Device-Key header is required.');
    const hash = hashDeviceKey(rawApiKey);
    const device = await this.prisma.attendanceDevice.findUnique({ where: { apiKeyHash: hash } });
    if (!device) throw new UnauthorizedException('Invalid device API key.');
    if (!device.isActive) throw new ForbiddenException('This attendance device is deactivated.');

    if (!Array.isArray(body) || body.length === 0) {
      throw new BadRequestException('Request body must be a non-empty array of { biometricId, punchAt }.');
    }
    if (body.length > 500) {
      throw new BadRequestException('Maximum 500 punches per request.');
    }

    const bioIds = Array.from(new Set(body.map((p) => String(p?.biometricId || '').trim()).filter(Boolean)));
    const staffRows = await this.prisma.staffProfile.findMany({
      where: { tenantId: device.tenantId, biometricId: { in: bioIds }, status: { equals: 'active', mode: 'insensitive' } },
      select: { id: true, biometricId: true },
    });
    const staffByBio = new Map<string, string>(staffRows.map((s) => [s.biometricId!, s.id]));

    const unknownBiometricIds: string[] = [];
    const invalidRows: number[] = [];
    const toInsert: { tenantId: string; staffId: string; punchAt: Date; source: string; deviceId: string }[] = [];

    body.forEach((item, idx) => {
      const bio = String(item?.biometricId || '').trim();
      const dt = item?.punchAt ? new Date(item.punchAt) : null;
      if (!bio || !dt || Number.isNaN(dt.getTime())) {
        invalidRows.push(idx);
        return;
      }
      const staffId = staffByBio.get(bio);
      if (!staffId) {
        if (!unknownBiometricIds.includes(bio)) unknownBiometricIds.push(bio);
        return;
      }
      toInsert.push({
        tenantId: device.tenantId,
        staffId,
        punchAt: dt,
        source: 'DEVICE',
        deviceId: device.id,
      });
    });

    const result = toInsert.length > 0
      ? await this.prisma.staffPunch.createMany({ data: toInsert, skipDuplicates: true })
      : { count: 0 };

    await this.prisma.attendanceDevice.update({
      where: { id: device.id },
      data: { lastSeenAt: new Date() },
    });

    return {
      received: body.length,
      inserted: result.count,
      duplicatesSkipped: toInsert.length - result.count,
      unknownBiometricIds,
      invalidRows,
    };
  }

  // ================= CSV MAPPING & IMPORT =================
  async getCsvMapping(tenantId: string) {
    const rec = await this.prisma.platformSetting.findUnique({
      where: { key: `${tenantId}:staff_punch_csv_mapping` },
    });
    return {
      mapping: (rec?.value as any) || CSV_PRESETS.ESSL,
      presets: CSV_PRESETS,
    };
  }

  async saveCsvMapping(tenantId: string, mapping: any) {
    const saved = {
      preset: mapping?.preset || 'CUSTOM',
      idType: mapping?.idType === 'employeeCode' ? 'employeeCode' : 'biometricId',
      idColumn: String(mapping?.idColumn || 'Employee Code').trim(),
      dateColumn: String(mapping?.dateColumn || '').trim(),
      timeColumn: String(mapping?.timeColumn || '').trim(),
      datetimeColumn: String(mapping?.datetimeColumn || '').trim(),
      dateFormat: ['DD/MM/YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY'].includes(mapping?.dateFormat)
        ? mapping.dateFormat
        : 'DD/MM/YYYY',
    };
    await this.prisma.platformSetting.upsert({
      where: { key: `${tenantId}:staff_punch_csv_mapping` },
      create: { key: `${tenantId}:staff_punch_csv_mapping`, value: saved },
      update: { value: saved },
    });
    return saved;
  }

  private parseCsvRows(buffer: Buffer, mapping: any) {
    const wb = XLSX.read(buffer, { type: 'buffer', raw: false });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    if (!sheet) throw new BadRequestException('Uploaded file has no readable sheet.');
    const rows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet, { defval: '' });
    if (rows.length === 0) throw new BadRequestException('Uploaded file has no data rows.');

    return rows.map((row, idx) => {
      const idVal = String(row[mapping.idColumn] ?? '').trim();
      let punchAt: Date | null = null;
      let dateStr: string | null = null;
      let timeStr = '';

      if (mapping.datetimeColumn && row[mapping.datetimeColumn]) {
        const rawDt = String(row[mapping.datetimeColumn]).trim();
        const [dPart, tPart] = rawDt.split(/\s+/);
        dateStr = parseFlexibleDate(dPart, mapping.dateFormat);
        timeStr = (tPart || '09:00:00').slice(0, 8);
      } else {
        dateStr = parseFlexibleDate(String(row[mapping.dateColumn] ?? ''), mapping.dateFormat);
        timeStr = String(row[mapping.timeColumn] ?? '').trim() || '09:00:00';
      }

      if (dateStr) {
        const normTime = /^\d{1,2}:\d{2}(:\d{2})?$/.test(timeStr)
          ? (timeStr.split(':').length === 2 ? `${timeStr}:00` : timeStr).padStart(8, '0')
          : null;
        if (normTime) {
          const parsed = new Date(`${dateStr}T${normTime}+05:30`);
          if (!Number.isNaN(parsed.getTime())) punchAt = parsed;
        }
      }

      return {
        rowNumber: idx + 2,
        identifier: idVal,
        punchAt,
        displayDate: punchAt ? formatDateDDMMYYYY(punchAt) : '-',
        displayTime: punchAt ? timeStr : '-',
      };
    });
  }

  async validateCsvImport(tenantId: string, fileBuffer: Buffer, customMapping?: any) {
    const mapping = customMapping || (await this.getCsvMapping(tenantId)).mapping;
    const parsed = this.parseCsvRows(fileBuffer, mapping);
    const staffList = await this.prisma.staffProfile.findMany({
      where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
      select: { id: true, employeeCode: true, biometricId: true, firstName: true, lastName: true },
    });
    const byId = new Map<string, any>();
    for (const s of staffList) {
      const key = mapping.idType === 'employeeCode' ? s.employeeCode : s.biometricId;
      if (key) byId.set(String(key).trim().toLowerCase(), s);
    }

    const valid: any[] = [];
    const errors: { row: number; identifier: string; reason: string }[] = [];
    for (const r of parsed) {
      if (!r.identifier) {
        errors.push({ row: r.rowNumber, identifier: '', reason: `Missing "${mapping.idColumn}" value.` });
        continue;
      }
      const staff = byId.get(r.identifier.toLowerCase());
      if (!staff) {
        errors.push({ row: r.rowNumber, identifier: r.identifier, reason: `No active staff matching ${mapping.idType} "${r.identifier}".` });
        continue;
      }
      if (!r.punchAt) {
        errors.push({ row: r.rowNumber, identifier: r.identifier, reason: 'Invalid date or time.' });
        continue;
      }
      valid.push({
        rowNumber: r.rowNumber,
        staffId: staff.id,
        staffName: `${staff.firstName} ${staff.lastName || ''}`.trim(),
        employeeCode: staff.employeeCode,
        punchAt: r.punchAt.toISOString(),
        displayDate: r.displayDate,
        displayTime: r.displayTime,
      });
    }

    return {
      totalRows: parsed.length,
      validCount: valid.length,
      errorCount: errors.length,
      preview: valid.slice(0, 25),
      errors: errors.slice(0, 50),
    };
  }

  async commitCsvImport(tenantId: string, fileBuffer: Buffer, userId: string | null, customMapping?: any) {
    const mapping = customMapping || (await this.getCsvMapping(tenantId)).mapping;
    const check = await this.validateCsvImport(tenantId, fileBuffer, mapping);
    if (check.validCount === 0) {
      throw new BadRequestException('No valid punches found to import.');
    }

    // Re-parse full valid list for commit
    const parsed = this.parseCsvRows(fileBuffer, mapping);
    const staffList = await this.prisma.staffProfile.findMany({
      where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
      select: { id: true, employeeCode: true, biometricId: true },
    });
    const byId = new Map<string, string>();
    for (const s of staffList) {
      const key = mapping.idType === 'employeeCode' ? s.employeeCode : s.biometricId;
      if (key) byId.set(String(key).trim().toLowerCase(), s.id);
    }

    const toInsert: { tenantId: string; staffId: string; punchAt: Date; source: string; createdBy: string | null }[] = [];
    const affectedDates = new Set<string>();
    for (const r of parsed) {
      const staffId = r.identifier ? byId.get(r.identifier.toLowerCase()) : undefined;
      if (!staffId || !r.punchAt) continue;
      toInsert.push({ tenantId, staffId, punchAt: r.punchAt, source: 'CSV', createdBy: userId });
      affectedDates.add(toIstDateStr(r.punchAt));
    }

    const res = toInsert.length > 0
      ? await this.prisma.staffPunch.createMany({ data: toInsert, skipDuplicates: true })
      : { count: 0 };

    for (const d of Array.from(affectedDates).sort()) {
      await this.buildDaily(tenantId, d);
    }

    await this.auditService?.log({
      tenantId,
      module: 'HR & Payroll',
      subModule: 'Staff Attendance',
      action: 'CREATE',
      recordLabel: `Imported ${res.count} staff punches from CSV`,
    });

    return {
      inserted: res.count,
      duplicatesSkipped: toInsert.length - res.count,
      datesRebuilt: Array.from(affectedDates).sort(),
    };
  }

  // ================= DAILY BUILD & CRON =================
  async buildDaily(tenantId: string, dateStr: string) {
    const { start, end, dbDate } = parseIstDateRange(dateStr);
    const istDayOfWeek = new Date(dbDate.getTime()).getUTCDay(); // 0=Sun..6=Sat

    const [staffList, shifts, holidaysRec, leaves, punches, existingRows] = await Promise.all([
      this.prisma.staffProfile.findMany({
        where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
        select: { id: true, shiftId: true },
      }),
      this.prisma.staffShift.findMany({ where: { tenantId } }),
      this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:org_holidays` } }),
      this.prisma.leaveApplication.findMany({
        where: {
          tenantId,
          status: { equals: 'Approved', mode: 'insensitive' },
          startDate: { lte: end },
          endDate: { gte: start },
        },
        select: { staffId: true, leaveType: true },
      }),
      this.prisma.staffPunch.findMany({
        where: { tenantId, punchAt: { gte: start, lte: end } },
        orderBy: { punchAt: 'asc' },
      }),
      this.prisma.staffDailyAttendance.findMany({
        where: { tenantId, date: dbDate },
        select: { id: true, staffId: true, isLocked: true, overriddenBy: true },
      }),
    ]);

    const defaultShift = shifts.find((s) => s.isDefault) || shifts[0] || {
      startTime: '09:00',
      endTime: '16:30',
      graceMinutes: 10,
      halfDayAfterMinutes: 120,
      minHoursFullDay: 6.0,
      weeklyOffDays: [0],
    };
    const shiftById = new Map(shifts.map((s) => [s.id, s]));

    const holidaysRaw = Array.isArray(holidaysRec?.value) ? (holidaysRec!.value as any[]) : [];
    const isHoliday = holidaysRaw.some((h: any) => {
      const hd = String(h?.date || h?.startDate || '').slice(0, 10);
      return hd === dateStr;
    });

    const leaveByStaff = new Map<string, { leaveType: string }>();
    for (const lv of leaves as any[]) {
      leaveByStaff.set(lv.staffId, { leaveType: String(lv.leaveType || '') });
    }

    const punchesByStaff = new Map<string, Date[]>();
    for (const p of punches) {
      const list = punchesByStaff.get(p.staffId) || [];
      list.push(p.punchAt);
      punchesByStaff.set(p.staffId, list);
    }

    const existingMap = new Map(existingRows.map((r) => [r.staffId, r]));

    let updatedCount = 0;
    for (const st of staffList) {
      const ex = existingMap.get(st.id);
      if (ex && (ex.isLocked || ex.overriddenBy)) continue;

      const shift: any = (st.shiftId ? shiftById.get(st.shiftId) : null) || defaultShift;
      const lv = leaveByStaff.get(st.id);
      const staffPunches = punchesByStaff.get(st.id) || [];

      let firstIn: Date | null = staffPunches.length ? staffPunches[0] : null;
      let lastOut: Date | null = staffPunches.length > 1 ? staffPunches[staffPunches.length - 1] : null;
      let workedMinutes = firstIn && lastOut ? Math.max(0, Math.round((lastOut.getTime() - firstIn.getTime()) / 60000)) : 0;
      let lateMinutes = 0;
      let status = 'ABSENT';
      let lopFraction = 0;

      if (lv) {
        status = 'LEAVE';
        const normLeaveType = String(lv.leaveType || '').trim().toUpperCase();
        const isLop = normLeaveType.includes('LOP') || normLeaveType.includes('LOSS OF PAY');
        lopFraction = isLop ? 1 : 0;
      } else if (isHoliday) {
        status = 'HOLIDAY';
        lopFraction = 0;
      } else if (Array.isArray(shift.weeklyOffDays) && shift.weeklyOffDays.includes(istDayOfWeek)) {
        status = 'WEEKLY_OFF';
        lopFraction = 0;
      } else if (staffPunches.length === 0) {
        if (punches.length === 0) {
          // No attendance punches recorded for anyone on this date -> do not mark absent/LOP
          continue;
        }
        status = 'ABSENT';
        lopFraction = 1;
      } else {
        const [shH, shM] = String(shift.startTime || '09:00').split(':').map(Number);
        const shiftStartUtc = new Date(start.getTime() + ((shH || 9) * 60 + (shM || 0)) * 60000);
        lateMinutes = Math.max(0, Math.round((firstIn!.getTime() - shiftStartUtc.getTime()) / 60000));
        const grace = Number(shift.graceMinutes ?? 10);
        const halfAfter = Number(shift.halfDayAfterMinutes ?? 120);
        const minHalfMins = (Number(shift.minHoursFullDay ?? 6) * 60) / 2;

        if (lateMinutes > halfAfter || (staffPunches.length > 1 && workedMinutes < minHalfMins)) {
          status = 'HALF_DAY';
          lopFraction = 0.5;
        } else if (lateMinutes > grace) {
          status = 'LATE';
          lopFraction = 0;
        } else {
          status = 'PRESENT';
          lopFraction = 0;
        }
      }

      await this.prisma.staffDailyAttendance.upsert({
        where: { tenantId_staffId_date: { tenantId, staffId: st.id, date: dbDate } },
        create: {
          tenantId,
          staffId: st.id,
          date: dbDate,
          firstIn,
          lastOut,
          workedMinutes,
          lateMinutes,
          status,
          lopFraction,
        },
        update: {
          firstIn,
          lastOut,
          workedMinutes,
          lateMinutes,
          status,
          lopFraction,
        },
      });
      updatedCount++;
    }

    return { date: formatDateDDMMYYYY(dbDate), processedStaff: updatedCount };
  }

  async rebuildRange(tenantId: string, fromStr: string, toStr: string) {
    const fromDt = new Date(`${fromStr}T00:00:00Z`);
    const toDt = new Date(`${toStr}T00:00:00Z`);
    if (Number.isNaN(fromDt.getTime()) || Number.isNaN(toDt.getTime()) || fromDt > toDt) {
      throw new BadRequestException('Invalid date range. Expected YYYY-MM-DD with from <= to.');
    }
    const diffDays = Math.round((toDt.getTime() - fromDt.getTime()) / 86400000) + 1;
    if (diffDays > 62) throw new BadRequestException('Cannot rebuild more than 62 days at once.');

    const results: any[] = [];
    for (let i = 0; i < diffDays; i++) {
      const cur = new Date(fromDt.getTime() + i * 86400000).toISOString().slice(0, 10);
      results.push(await this.buildDaily(tenantId, cur));
    }
    return { daysRebuilt: results.length, results };
  }

  @Cron('0 1 * * *', { timeZone: 'Asia/Kolkata' })
  async runNightlyDailyBuild() {
    if (process.env.RUN_JOBS === 'false') return;
    const yesterdayIst = toIstDateStr(new Date(Date.now() - 86400000));
    try {
      await this.prisma.jobRun.create({
        data: { jobName: 'staff_attendance_daily_build', runDate: yesterdayIst },
      });
    } catch {
      // Another instance already claimed today's run (unique constraint P2002)
      return;
    }
    const tenants = await this.prisma.tenant.findMany({ where: { deletedAt: null }, select: { id: true } });
    for (const t of tenants) {
      const cfg = await this.getAttendanceSettings(t.id);
      if (!cfg.enabled) continue;
      await this.buildDaily(t.id, yesterdayIst).catch((err) => {
        this.logger.warn(`Nightly staff attendance failed for tenant ${t.id}: ${err?.message}`);
      });
    }
  }

  // ================= OVERRIDE & LOCK =================
  async overrideDaily(tenantId: string, id: string, dto: any, user: any) {
    let row: any = null;
    if (id === 'new') {
      if (!dto?.staffId || !dto?.date) {
        throw new BadRequestException('staffId and date are required to create a daily attendance override.');
      }
      const staffExists = await this.prisma.staffProfile.findFirst({
        where: { id: dto.staffId, tenantId },
        select: { id: true },
      });
      if (!staffExists) {
        throw new NotFoundException('Staff member not found in this institution.');
      }
      const dateObj = new Date(dto.date);
      if (isNaN(dateObj.getTime())) {
        throw new BadRequestException('Invalid attendance date.');
      }
      row = await this.prisma.staffDailyAttendance.findFirst({
        where: { tenantId, staffId: dto.staffId, date: dateObj },
      });
      if (!row) {
        const status = dto?.status || 'PRESENT';
        const lopFraction =
          dto?.lopFraction !== undefined
            ? Number(dto.lopFraction)
            : status === 'ABSENT' || status === 'LOP'
              ? 1
              : status === 'HALF_DAY'
                ? 0.5
                : 0;
        const userId = user?.id || user?.userId || user?.sub || null;
        return this.prisma.staffDailyAttendance.create({
          data: {
            tenantId,
            staffId: dto.staffId,
            date: dateObj,
            status,
            lopFraction,
            overriddenBy: userId,
            overrideReason: dto?.reason?.trim() || 'Manual override',
          },
        });
      }
      id = row.id;
    } else {
      row = await this.prisma.staffDailyAttendance.findFirst({ where: { id, tenantId } });
      if (!row) throw new NotFoundException('Daily attendance record not found.');
    }
    if (row.isLocked) {
      throw new BadRequestException('This attendance record is locked because payroll for that month is approved.');
    }
    const reason = String(dto?.overrideReason || dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('An override reason is required.');

    const validStatuses = ['PRESENT', 'LATE', 'HALF_DAY', 'ABSENT', 'LEAVE', 'HOLIDAY', 'WEEKLY_OFF'];
    const status = String(dto?.status || '').toUpperCase();
    if (!validStatuses.includes(status)) {
      throw new BadRequestException(`Invalid status "${status}".`);
    }
    const lopFraction = dto?.lopFraction !== undefined
      ? Number(dto.lopFraction)
      : status === 'ABSENT' ? 1 : status === 'HALF_DAY' ? 0.5 : 0;

    const userId = user?.id || user?.userId || user?.sub || null;
    const updated = await this.prisma.staffDailyAttendance.update({
      where: { id },
      data: { status, lopFraction, overriddenBy: userId, overrideReason: reason },
    });

    await this.auditService?.log({
      tenantId,
      module: 'HR & Payroll',
      subModule: 'Staff Attendance',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Overrode staff attendance (${formatDateDDMMYYYY(row.date)})`,
      fieldChanged: 'status',
      oldValue: row.status,
      newValue: `${status} (${reason})`,
    });

    return updated;
  }

  // ================= REPORTS & SELF-SERVICE =================
  async getMuster(tenantId: string, query: { month?: string; year?: string; departmentId?: string; search?: string }) {
    const nowIst = toIstDateStr(new Date());
    const m = Number(query?.month || nowIst.slice(5, 7));
    const y = Number(query?.year || nowIst.slice(0, 4));
    const startDb = new Date(Date.UTC(y, m - 1, 1));
    const endDb = new Date(Date.UTC(y, m, 0));

    const staffWhere: any = { tenantId, status: { equals: 'active', mode: 'insensitive' } };
    if (query?.departmentId && query.departmentId !== 'ALL') staffWhere.departmentId = query.departmentId;
    if (query?.search) {
      const s = String(query.search).trim();
      staffWhere.OR = [
        { firstName: { contains: s, mode: 'insensitive' } },
        { lastName: { contains: s, mode: 'insensitive' } },
        { employeeCode: { contains: s, mode: 'insensitive' } },
      ];
    }

    const staffList = await this.prisma.staffProfile.findMany({
      where: staffWhere,
      orderBy: [{ firstName: 'asc' }, { employeeCode: 'asc' }],
      select: {
        id: true,
        employeeCode: true,
        firstName: true,
        lastName: true,
        designation: true,
        biometricId: true,
        shiftId: true,
        department: { select: { id: true, name: true } },
      },
    });

    const rows = staffList.length > 0
      ? await this.prisma.staffDailyAttendance.findMany({
          where: { tenantId, staffId: { in: staffList.map((s) => s.id) }, date: { gte: startDb, lte: endDb } },
          orderBy: { date: 'asc' },
        })
      : [];

    const byStaff = new Map<string, any[]>();
    for (const r of rows) {
      const arr = byStaff.get(r.staffId) || [];
      arr.push({
        id: r.id,
        date: r.date.toISOString().slice(0, 10),
        displayDate: formatDateDDMMYYYY(r.date),
        status: r.status,
        lopFraction: Number(r.lopFraction),
        lateMinutes: r.lateMinutes,
        workedMinutes: r.workedMinutes,
        isLocked: r.isLocked,
        overrideReason: r.overrideReason,
      });
      byStaff.set(r.staffId, arr);
    }

    return {
      month: m,
      year: y,
      daysInMonth: endDb.getUTCDate(),
      staff: staffList.map((s) => {
        const days = byStaff.get(s.id) || [];
        const lopDays = days.reduce((acc, d) => acc + d.lopFraction, 0);
        return {
          ...s,
          fullName: `${s.firstName} ${s.lastName || ''}`.trim(),
          days,
          summary: {
            present: days.filter((d) => d.status === 'PRESENT').length,
            late: days.filter((d) => d.status === 'LATE').length,
            halfDay: days.filter((d) => d.status === 'HALF_DAY').length,
            absent: days.filter((d) => d.status === 'ABSENT').length,
            leave: days.filter((d) => d.status === 'LEAVE').length,
            lopDays: Number(lopDays.toFixed(2)),
          },
        };
      }),
    };
  }

  async exportMuster(tenantId: string, query: any, res: any) {
    const muster = await this.getMuster(tenantId, query);
    const codeMap: Record<string, string> = {
      PRESENT: 'P',
      LATE: 'L',
      HALF_DAY: 'HD',
      ABSENT: 'A',
      LEAVE: 'CL',
      HOLIDAY: 'H',
      WEEKLY_OFF: 'WO',
    };
    const columns = [
      { header: 'Emp Code', value: (r: any) => r.employeeCode },
      { header: 'Name', value: (r: any) => r.fullName },
      { header: 'Department', value: (r: any) => r.department },
      ...Array.from({ length: muster.daysInMonth }, (_, i) => ({
        header: String(i + 1).padStart(2, '0'),
        value: (r: any) => r[`d${i + 1}`] || '-',
      })),
      { header: 'LOP Days', value: (r: any) => r.lopDays },
    ];
    const rows = muster.staff.map((s) => {
      const rec: Record<string, any> = {
        employeeCode: s.employeeCode,
        fullName: s.fullName,
        department: s.department?.name || '-',
        lopDays: s.summary.lopDays,
      };
      for (const d of s.days) {
        const dayNum = Number(d.date.slice(8, 10));
        rec[`d${dayNum}`] = codeMap[d.status] || d.status;
      }
      return rec;
    });
    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: `staff-muster-${muster.year}-${String(muster.month).padStart(2, '0')}`,
      sheetName: 'Muster',
      columns,
      rows,
    });
  }

  async getLateComers(tenantId: string, query: { date?: string }) {
    const dateStr = query?.date || toIstDateStr(new Date());
    const { dbDate } = parseIstDateRange(dateStr);
    const rows = await this.prisma.staffDailyAttendance.findMany({
      where: { tenantId, date: dbDate, status: { in: ['LATE', 'HALF_DAY'] } },
      include: {
        staff: {
          select: { employeeCode: true, firstName: true, lastName: true, department: { select: { name: true } } },
        },
      },
      orderBy: { lateMinutes: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      date: formatDateDDMMYYYY(r.date),
      employeeCode: r.staff.employeeCode,
      fullName: `${r.staff.firstName} ${r.staff.lastName || ''}`.trim(),
      department: r.staff.department?.name || '-',
      status: r.status,
      lateMinutes: r.lateMinutes,
    }));
  }

  async getMyAttendance(tenantId: string, user: any, query: { month?: string; year?: string }) {
    const userId = user?.id || user?.userId || user?.sub;
    const staff = await this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { id: true, employeeCode: true, firstName: true, lastName: true },
    });
    if (!staff) throw new NotFoundException('Staff profile not found for this account.');

    const nowIst = toIstDateStr(new Date());
    const m = Number(query?.month || nowIst.slice(5, 7));
    const y = Number(query?.year || nowIst.slice(0, 4));
    const startDb = new Date(Date.UTC(y, m - 1, 1));
    const endDb = new Date(Date.UTC(y, m, 0));

    const rows = await this.prisma.staffDailyAttendance.findMany({
      where: { tenantId, staffId: staff.id, date: { gte: startDb, lte: endDb } },
      orderBy: { date: 'desc' },
    });

    return {
      staff,
      month: m,
      year: y,
      records: rows.map((r) => ({
        id: r.id,
        date: formatDateDDMMYYYY(r.date),
        status: r.status,
        firstIn: r.firstIn,
        lastOut: r.lastOut,
        workedMinutes: r.workedMinutes,
        lateMinutes: r.lateMinutes,
        lopFraction: Number(r.lopFraction),
        isLocked: r.isLocked,
      })),
    };
  }
}
