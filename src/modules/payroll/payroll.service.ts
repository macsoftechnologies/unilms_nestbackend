import { Injectable, NotFoundException, BadRequestException, ConflictException, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { DEFAULT_DESIGNATIONS } from '../../common/constants/designations';
import { getHrPolicies, getLeaveBalance } from '../../common/helpers/hr-policy.helper';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';
import { sendTabularExport, formatDateDDMMYYYY, EXPORT_ROW_CAP } from '../../common/helpers/export.helper';
import {
  calculateStatutoryPayslip,
  defaultStatutorySettings,
  getFinancialYearForMonth,
  StatutorySettingsData,
} from './payroll-calc';

@Injectable()
export class PayrollService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  async findAllRuns(tenantId: string) {
    return this.prisma.payrollRun.findMany({
      where: { tenantId },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
      include: {
        _count: { select: { payslips: true } },
      },
    });
  }

  async generatePayrollRun(tenantId: string, dto: {
    month: number | string;
    year: number | string;
    title?: string;
    staffId?: string;
    allowances?: number;
    deductions?: number;
  }) {
    const monthMap: Record<string, number> = {
      january: 1, jan: 1,
      february: 2, feb: 2,
      march: 3, mar: 3,
      april: 4, apr: 4,
      may: 5,
      june: 6, jun: 6,
      july: 7, jul: 7,
      august: 8, aug: 8,
      september: 9, sep: 9, sept: 9,
      october: 10, oct: 10,
      november: 11, nov: 11,
      december: 12, dec: 12,
    };

    let month = typeof dto.month === 'string' && monthMap[dto.month.toLowerCase().trim()] 
      ? monthMap[dto.month.toLowerCase().trim()] 
      : parseInt(String(dto.month), 10);
    const year = parseInt(String(dto.year), 10);

    if (!month || isNaN(month) || !year || isNaN(year)) {
      throw new BadRequestException('Month and year are required.');
    }

    const existing = await this.prisma.payrollRun.findUnique({
      where: {
        tenantId_month_year: { tenantId, month, year },
      },
    });

    if (existing && ['APPROVED', 'PAID', 'DISBURSED'].includes(String(existing.status || '').toUpperCase())) {
      throw new BadRequestException(`Payroll run for ${month}/${year} is already approved/locked and cannot be edited.`);
    }
    // M2: a draft run for this month may already hold some staff (e.g. one person run earlier).
    // Running again adds only the staff who have no payslip yet, instead of refusing.
    const alreadyPaidStaffIds = new Set<string>();
    if (existing && !dto.staffId) {
      const slips = await this.prisma.payslip.findMany({
        where: { tenantId, payrollRunId: existing.id },
        select: { staffId: true },
      });
      slips.forEach((p) => alreadyPaidStaffIds.add(p.staffId));
    }
    if (existing && dto.staffId) {
      const dupSlip = await this.prisma.payslip.findFirst({
        where: { tenantId, payrollRunId: existing.id, staffId: dto.staffId },
      });
      if (dupSlip) {
        throw new ConflictException(`Payslip for this staff member in ${month}/${year} has already been generated.`);
      }
    }

    // Get target staff (single employee if staffId is specified, else all active staff)
    let staffList = dto.staffId
      ? await this.prisma.staffProfile.findMany({ where: { tenantId, id: dto.staffId } })
      : await this.prisma.staffProfile.findMany({ where: { tenantId, status: 'active' } });

    if (!dto.staffId && staffList.length === 0) {
      staffList = await this.prisma.staffProfile.findMany({ where: { tenantId } });
    }
    if (existing && !dto.staffId) {
      staffList = staffList.filter((st) => !alreadyPaidStaffIds.has(st.id));
      if (staffList.length === 0) {
        throw new ConflictException(`Payroll for ${month}/${year} has already been generated for every staff member.`);
      }
    }
    if (staffList.length === 0) {
      throw new BadRequestException('No matching staff found for payroll generation.');
    }

    const monthNames = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const title = dto.title || `${monthNames[month] || month} ${year} Monthly Payroll`;

    let totalGross = 0;
    let totalDeductions = 0;
    let totalNet = 0;

    const customAllowances = dto.allowances !== undefined && dto.allowances !== null ? Math.max(0, Number(dto.allowances) || 0) : null;
    const customDeductions = dto.deductions !== undefined && dto.deductions !== null ? Math.max(0, Number(dto.deductions) || 0) : null;

    const [salaryStructures, payrollComponents] = await Promise.all([
      this.prisma.salaryStructure.findMany({
        where: { tenantId, status: { in: ['Active', 'active', 'ACTIVE'] } },
      }),
      this.prisma.payrollComponent.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
      }),
    ]);

    const financialYear = getFinancialYearForMonth(month, year);
    const statSettings = await this.getOrInitStatutorySettings(tenantId, financialYear);

    const fyStartYear = parseInt(financialYear.split('-')[0], 10);
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 0, 23, 59, 59));

    const staffIds = staffList.map((s) => s.id);
    const priorFySlips = await this.prisma.payslip.findMany({
      where: {
        tenantId,
        staffId: { in: staffIds },
        payrollRun: {
          OR: [
            { year: fyStartYear, month: { gte: 4 } },
            { year: fyStartYear + 1, month: { lte: 3 } },
          ],
          NOT: { month, year },
        },
      },
      select: {
        staffId: true,
        basicSalary: true,
        hra: true,
        allowances: true,
        taxDeducted: true,
        payrollRun: { select: { month: true, year: true } },
        lines: { where: { code: 'ESI_EE' }, select: { amount: true } },
      },
    });
    const [declarations, lopLeaves, dailyAttendanceRows] = await Promise.all([
      this.prisma.staffTaxDeclaration.findMany({
        where: { tenantId, financialYear, staffId: { in: staffIds } },
      }),
      this.prisma.leaveApplication.findMany({
        where: {
          tenantId,
          staffId: { in: staffIds },
          status: { equals: 'Approved', mode: 'insensitive' },
          OR: [
            { leaveType: { contains: 'LOP', mode: 'insensitive' } },
            { leaveType: { contains: 'Loss of Pay', mode: 'insensitive' } },
          ],
          startDate: { lte: monthEnd },
          endDate: { gte: monthStart },
        },
        select: { staffId: true, startDate: true, endDate: true },
      }),
      this.prisma.staffDailyAttendance.findMany({
        where: {
          tenantId,
          staffId: { in: staffIds },
          date: { gte: monthStart, lte: monthEnd },
        },
        select: { staffId: true, date: true, status: true, lopFraction: true },
      }),
    ]);

    const declMap = new Map<string, any>();
    for (const d of declarations) declMap.set(d.staffId, d.items || {});

    const inAprSep = month >= 4 && month <= 9;
    const ytdMap = new Map<string, { gross: number; tds: number; esiCoveredInPeriod: boolean }>();
    for (const ps of priorFySlips as any[]) {
      const m = ps.payrollRun.month;
      const y = ps.payrollRun.year;
      if (y > year || (y === year && m >= month)) continue;
      const curr = ytdMap.get(ps.staffId) || { gross: 0, tds: 0, esiCoveredInPeriod: false };
      curr.gross += Number(ps.basicSalary || 0) + Number(ps.hra || 0) + Number(ps.allowances || 0);
      curr.tds += Number(ps.taxDeducted || 0);
      const sameEsiHalf = inAprSep ? (m >= 4 && m <= 9) : (m >= 10 || m <= 3);
      if (sameEsiHalf && Array.isArray(ps.lines) && ps.lines.some((l: any) => Number(l.amount) > 0)) {
        curr.esiCoveredInPeriod = true;
      }
      ytdMap.set(ps.staffId, curr);
    }

    const dailyByStaff = new Map<string, { lopSum: number; datesSeen: Set<string> }>();
    for (const row of dailyAttendanceRows) {
      const entry = dailyByStaff.get(row.staffId) || { lopSum: 0, datesSeen: new Set<string>() };
      entry.lopSum += Number(row.lopFraction || 0);
      entry.datesSeen.add(row.date.toISOString().slice(0, 10));
      dailyByStaff.set(row.staffId, entry);
    }

    const lopMap = new Map<string, number>();
    for (const [sid, entry] of dailyByStaff.entries()) {
      lopMap.set(sid, entry.lopSum);
    }
    for (const lv of lopLeaves as any[]) {
      const overlapStart = lv.startDate > monthStart ? lv.startDate : monthStart;
      const overlapEnd = lv.endDate < monthEnd ? lv.endDate : monthEnd;
      const daily = dailyByStaff.get(lv.staffId);
      if (!daily) {
        const days = Math.max(0, Math.floor((overlapEnd.getTime() - overlapStart.getTime()) / (24 * 60 * 60 * 1000)) + 1);
        lopMap.set(lv.staffId, (lopMap.get(lv.staffId) || 0) + days);
      } else {
        // Add any LOP leave day not already represented in staff_daily_attendance
        const cur = new Date(overlapStart);
        while (cur <= overlapEnd) {
          const ds = cur.toISOString().slice(0, 10);
          if (!daily.datesSeen.has(ds)) {
            lopMap.set(lv.staffId, (lopMap.get(lv.staffId) || 0) + 1);
          }
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
      }
    }

    const skipped: { staffId: string; name: string; designation: string; reason: string }[] = [];
    const payslipsData: any[] = [];

    for (const staff of staffList) {
      const staffDesig = String(staff.designation || '').trim().toLowerCase();
      const matchedStructure =
        (staffDesig
          ? salaryStructures.find((s) => String(s.designationName || '').trim().toLowerCase() === staffDesig)
          : undefined) ||
        salaryStructures.find(
          (s) => !String(s.designationName || '').trim() ||
            ['any', 'all', 'all designations'].includes(String(s.designationName || '').trim().toLowerCase()),
        );

      if (!matchedStructure) {
        const fullName = `${staff.firstName || ''} ${staff.lastName || ''}`.trim() || staff.employeeCode || staff.id;
        skipped.push({
          staffId: staff.id,
          name: fullName,
          designation: staff.designation || 'Staff',
          reason: 'No salary structure',
        });
        continue;
      }

      const basic = Number(matchedStructure.basicSalary) || 0;
      const hra = 0;
      const structureEarningsDelta = Math.max(0, (Number(matchedStructure.totalEarnings) || 0) - basic);
      const structureDeductions = customDeductions !== null
        ? customDeductions
        : 0;

      const baseAllowances = customAllowances !== null ? customAllowances : structureEarningsDelta;
      const ytd = ytdMap.get(staff.id) || { gross: 0, tds: 0, esiCoveredInPeriod: false };
      const lopDays = Number((dto as any).lopByStaffId?.[staff.id] ?? lopMap.get(staff.id) ?? 0);

      const calc = calculateStatutoryPayslip({
        month,
        year,
        baseBasic: basic,
        baseHra: hra,
        baseAllowances,
        structureDeductions,
        lopDays,
        pfApplicable: staff.pfApplicable !== false,
        esiApplicable: staff.esiApplicable !== false,
        esiCoveredInPeriod: ytd.esiCoveredInPeriod,
        taxRegime: String(staff.taxRegime || 'NEW').toUpperCase() === 'OLD' ? 'OLD' : 'NEW',
        declarationItems: declMap.get(staff.id) || {},
        ytdGross: ytd.gross,
        ytdTdsDeducted: ytd.tds,
        settings: statSettings,
        extraComponents: payrollComponents.map((c) => ({
          code: c.code,
          name: c.name,
          type: c.type,
          calculationType: c.calculationType,
          defaultAmount: Number(c.defaultAmount) || 0,
          percentageOf: c.percentageOf,
        })),
      });

      totalGross += calc.grossEarnings;
      totalDeductions += calc.totalDeductions;
      totalNet += calc.netSalary;

      payslipsData.push({
        staffId: staff.id,
        basicSalary: calc.basicSalary,
        hra: calc.hra,
        allowances: calc.allowances,
        providentFund: calc.pfEmployee,
        taxDeducted: calc.tdsMonthly,
        deductions: calc.totalDeductions,
        netSalary: calc.netSalary,
        status: 'generated',
        _lines: calc.lines,
      });
    }

    if (payslipsData.length === 0) {
      return {
        generated: 0,
        skipped,
        run: null,
      };
    }

    const createdRun = await this.prisma.$transaction(async (tx) => {
      const run = existing
        ? await tx.payrollRun.update({
            where: { id: existing.id },
            data: {
              ...(existing.staffCount + payslipsData.length > 1
                ? {
                    title: `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][month - 1] || `Month ${month}`} ${year} Payroll`,
                  }
                : {}),
              totalGross: { increment: totalGross },
              totalDeductions: { increment: totalDeductions },
              totalNet: { increment: totalNet },
              staffCount: { increment: payslipsData.length },
            },
          })
        : await tx.payrollRun.create({
            data: {
              tenantId,
              month,
              year,
              title,
              totalGross,
              totalDeductions,
              totalNet,
              staffCount: payslipsData.length,
              status: 'DRAFT',
            },
          });

      for (const p of payslipsData) {
        const { _lines, ...slipFields } = p;
        const createdSlip = await tx.payslip.create({
          data: {
            tenantId,
            payrollRunId: run.id,
            ...slipFields,
          },
        });
        if (Array.isArray(_lines) && _lines.length > 0) {
          await tx.payslipLine.createMany({
            data: _lines.map((ln: any) => ({
              payslipId: createdSlip.id,
              code: ln.code,
              label: ln.label,
              type: ln.type,
              amount: ln.amount,
            })),
          });
        }
      }

      return run;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Payroll Runs',
      action: 'CREATE',
      recordId: createdRun.id,
      recordLabel: `Payroll run generated: ${createdRun.title} (${payslipsData.length} staff, ${skipped.length} skipped, Net ₹${totalNet})`,
    });

    return {
      ...createdRun,
      generated: payslipsData.length,
      skipped,
    };
  }

  async getHrPolicies(tenantId: string) {
    return getHrPolicies(this.prisma, tenantId);
  }

  async getLeaveBalance(tenantId: string, staffId: string, year?: number) {
    if (!staffId) throw new BadRequestException('Choose a staff member.');
    return getLeaveBalance(this.prisma, tenantId, staffId, year);
  }

  async getDesignations(tenantId: string): Promise<string[]> {
    const [setting, hrSettings] = await Promise.all([
      this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:hr_designations` } }),
      // Designations added on HR → HR Settings are stored inside org_hr_settings.
      this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:org_hr_settings` } }),
    ]);
    const custom = Array.isArray(setting?.value)
      ? (setting.value as any[]).map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    const hrValue: any = hrSettings?.value;
    const hrObj = hrValue && typeof hrValue === 'object' && !Array.isArray(hrValue) && hrValue.value && typeof hrValue.value === 'object' ? hrValue.value : hrValue;
    const fromHrSettings = Array.isArray(hrObj?.designations)
      ? (hrObj.designations as any[]).map((d) => String((d && typeof d === 'object' ? d.name : d) || '').trim()).filter(Boolean)
      : [];
    return Array.from(new Set([...DEFAULT_DESIGNATIONS, ...custom, ...fromHrSettings]));
  }

  private buildPayslipWhere(tenantId: string, query?: any) {
    const where: any = { tenantId };
    if (query?.payrollRunId) where.payrollRunId = query.payrollRunId;
    if (query?.staffId) where.staffId = query.staffId;
    if (query?.status && query.status !== 'All' && query.status !== 'ALL') {
      if (String(query.status).toUpperCase() === 'PAID' || query.status === 'Disbursed') {
        where.status = 'PAID';
      } else {
        where.status = { not: 'PAID' };
      }
    }
    if (query?.month && /^\d{4}-\d{2}$/.test(String(query.month).trim())) {
      const [y, m] = String(query.month).trim().split('-').map(Number);
      where.payrollRun = { month: m, year: y };
    }
    if (query?.search) {
      const s = String(query.search).trim();
      where.staff = {
        OR: [
          { employeeCode: { contains: s, mode: 'insensitive' } },
          { firstName: { contains: s, mode: 'insensitive' } },
          { lastName: { contains: s, mode: 'insensitive' } },
          { email: { contains: s, mode: 'insensitive' } },
          { designation: { contains: s, mode: 'insensitive' } },
          { department: { name: { contains: s, mode: 'insensitive' } } },
        ],
      };
    }
    return where;
  }

  async findAllPayslips(tenantId: string, query?: any) {
    const where = this.buildPayslipWhere(tenantId, query);
    const include = {
      lines: {
        orderBy: { id: 'asc' as const },
      },
      staff: {
        select: {
          id: true,
          employeeCode: true,
          firstName: true,
          lastName: true,
          email: true,
          designation: true,
          bankAccount: true,
          bankIfsc: true,
          department: { select: { name: true } },
        },
      },
      payrollRun: {
        select: {
          month: true,
          year: true,
          title: true,
          status: true,
        },
      },
    };

    if (!isPagedRequest(query)) {
      return this.prisma.payslip.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include,
      });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['createdAt', 'netSalary', 'basicSalary', 'status'],
      'createdAt:desc',
    );

    const [items, total] = await Promise.all([
      this.prisma.payslip.findMany({ where, orderBy, skip, take, include }),
      this.prisma.payslip.count({ where }),
    ]);

    let counts: Record<string, number> | undefined;
    if (String(query?.withCounts) === 'true' || String(query?.withCounts) === '1') {
      const baseWhere = this.buildPayslipWhere(tenantId, {
        payrollRunId: query?.payrollRunId,
        staffId: query?.staffId,
        month: query?.month,
        search: query?.search,
      });
      const grouped = await this.prisma.payslip.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      });
      counts = { all: 0, PAID: 0, DRAFT: 0 };
      for (const g of grouped) {
        counts.all += g._count._all;
        if (g.status === 'PAID') counts.PAID += g._count._all;
        else counts.DRAFT += g._count._all;
      }
    }

    return pagedResult(items, total, page, pageSize, { counts });
  }

  async exportPayslips(tenantId: string, query: any, res: any) {
    const where = this.buildPayslipWhere(tenantId, query);
    const rows = await this.prisma.payslip.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        staff: {
          select: {
            employeeCode: true,
            firstName: true,
            lastName: true,
            designation: true,
            department: { select: { name: true } },
          },
        },
        payrollRun: { select: { month: true, year: true, title: true } },
      },
      take: EXPORT_ROW_CAP + 1,
    });

    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'payslips',
      sheetName: 'Payslips',
      columns: [
        { header: 'Employee Code', value: (p: any) => p.staff?.employeeCode || '' },
        { header: 'Staff Name', value: (p: any) => `${p.staff?.firstName || ''} ${p.staff?.lastName || ''}`.trim() },
        { header: 'Department', value: (p: any) => p.staff?.department?.name || '' },
        { header: 'Designation', value: (p: any) => p.staff?.designation || '' },
        { header: 'Period', value: (p: any) => p.payrollRun ? `${String(p.payrollRun.month).padStart(2, '0')}/${p.payrollRun.year}` : '' },
        { header: 'Basic Salary', value: (p: any) => Number(p.basicSalary || 0) },
        { header: 'Deductions', value: (p: any) => Number(p.deductions || 0) },
        { header: 'Net Salary', value: (p: any) => Number(p.netSalary || 0) },
        { header: 'Status', value: (p: any) => (p.status === 'PAID' ? 'Disbursed' : 'Draft') },
        { header: 'Generated On', value: (p: any) => formatDateDDMMYYYY(p.createdAt) },
      ],
      rows,
    });
  }

  async disbursePayroll(tenantId: string, runId: string) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id: runId, tenantId },
    });

    if (!run) {
      throw new NotFoundException(`Payroll run #${runId} not found.`);
    }

    const currStatus = String(run.status || '').toUpperCase();
    if (currStatus === 'PAID' || currStatus === 'DISBURSED') {
      throw new BadRequestException('This payroll run has already been disbursed.');
    }
    if (currStatus !== 'APPROVED') {
      throw new BadRequestException('Only an approved payroll run can be disbursed. Please approve & lock the run first.');
    }

    const now = new Date();

    await this.prisma.$transaction([
      this.prisma.payrollRun.update({
        where: { id: runId },
        data: { status: 'PAID', disbursedAt: now },
      }),
      this.prisma.payslip.updateMany({
        where: { payrollRunId: runId, tenantId },
        data: { status: 'PAID', paidAt: now },
      }),
    ]);

    try {
      const paidPayslips = await this.prisma.payslip.findMany({
        where: { payrollRunId: runId, tenantId },
        select: { netSalary: true, staff: { select: { userId: true } } },
      });
      const notifRows = paidPayslips
        .filter((p) => p.staff?.userId)
        .map((p) => ({
          tenantId,
          userId: p.staff!.userId!,
          title: 'Salary Credited — Payslip Available',
          message: `Your payslip for ${run.title || `${run.month}/${run.year}`} (Net: ₹${Number(p.netSalary || 0).toLocaleString('en-IN')}) has been disbursed.`,
          type: 'success',
        }));
      if (notifRows.length > 0) {
        await this.prisma.notification.createMany({ data: notifRows });
      }
    } catch {
      // non-fatal notification failure
    }

    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Disbursement',
      action: 'APPROVE',
      recordId: runId,
      recordLabel: `Payroll disbursed: ${run.title} (${run.staffCount} payslips paid)`,
      fieldChanged: 'status',
      oldValue: run.status,
      newValue: 'PAID',
    });

    return { success: true, message: 'Payroll disbursed and all payslips marked as paid.' };
  }

  // ==========================================
  // PAYROLL COMPONENTS
  // ==========================================
  async findAllComponents(tenantId: string) {
    return this.prisma.payrollComponent.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
    });
  }

  async createComponent(tenantId: string, dto: any) {
    const name = (dto.name || '').trim();
    const code = (dto.code || '').trim().toUpperCase();
    if (!name || !code) {
      throw new BadRequestException('Component name and code are required.');
    }

    const created = await this.prisma.payrollComponent.create({
      data: {
        tenantId,
        name,
        code,
        type: dto.type || 'Earning',
        calculationType: dto.calculationType || dto.calculation_type || 'Fixed',
        defaultAmount: dto.defaultAmount || dto.default_amount ? parseFloat(dto.defaultAmount || dto.default_amount) : 0,
        percentageOf: dto.percentageOf || dto.percentage_of || null,
        isTaxable: dto.isTaxable !== undefined ? Boolean(dto.isTaxable) : (dto.is_taxable !== undefined ? Boolean(dto.is_taxable) : true),
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Salary Components',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Payroll Component: ${created.code} - ${created.name} (${created.type})`,
    });
    return created;
  }

  async updateComponent(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.payrollComponent.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Component #${id} not found.`);
    }

    const updated = await this.prisma.payrollComponent.update({
      where: { id },
      data: {
        name: dto.name ? dto.name.trim() : existing.name,
        code: dto.code ? dto.code.trim().toUpperCase() : existing.code,
        type: dto.type ?? existing.type,
        calculationType: dto.calculationType ?? dto.calculation_type ?? existing.calculationType,
        defaultAmount: dto.defaultAmount !== undefined || dto.default_amount !== undefined
          ? parseFloat(dto.defaultAmount ?? dto.default_amount)
          : existing.defaultAmount,
        percentageOf: dto.percentageOf !== undefined ? dto.percentageOf : (dto.percentage_of !== undefined ? dto.percentage_of : existing.percentageOf),
        isTaxable: dto.isTaxable !== undefined ? Boolean(dto.isTaxable) : (dto.is_taxable !== undefined ? Boolean(dto.is_taxable) : existing.isTaxable),
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Payroll',
      subModule: 'Salary Components',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Payroll Component: ${updated.code} - ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'code', 'type', 'calculationType', 'defaultAmount', 'isTaxable'],
    });
    return updated;
  }

  async deleteComponent(tenantId: string, id: string) {
    const existing = await this.prisma.payrollComponent.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Component #${id} not found.`);
    }

    const deleted = await this.prisma.payrollComponent.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Salary Components',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Payroll Component deleted: ${existing.code} - ${existing.name}`,
      oldValue: existing.name,
    });
    return deleted;
  }

  // ==========================================
  // SALARY STRUCTURES
  // ==========================================
  async findAllStructures(tenantId: string) {
    return this.prisma.salaryStructure.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
    });
  }

  async createStructure(tenantId: string, dto: any) {
    const name = (dto.name || '').trim();
    if (!name) {
      throw new BadRequestException('Structure name is required.');
    }

    const rawBasic = dto.basicSalary ?? dto.basic_salary;
    const rawEarnings = dto.totalEarnings ?? dto.total_earnings;
    const rawDeductions = dto.totalDeductions ?? dto.total_deductions;
    const rawNet = dto.netSalary ?? dto.net_salary;

    const basicSalary = Number(rawBasic);
    const totalEarnings = Number(rawEarnings);
    const totalDeductions = rawDeductions !== undefined && rawDeductions !== null && rawDeductions !== '' ? Number(rawDeductions) : 0;
    const netSalary = Number(rawNet);

    if (!Number.isFinite(basicSalary) || basicSalary <= 0) {
      throw new BadRequestException('Basic salary is required and must be greater than 0.');
    }
    if (!Number.isFinite(totalEarnings) || totalEarnings <= 0) {
      throw new BadRequestException('Total earnings is required and must be greater than 0.');
    }
    if (!Number.isFinite(netSalary) || netSalary <= 0) {
      throw new BadRequestException('Net salary is required and must be greater than 0.');
    }

    const created = await this.prisma.salaryStructure.create({
      data: {
        tenantId,
        name,
        designationId: dto.designationId || dto.designation_id || null,
        designationName: dto.designationName || dto.designation_name || 'All Designations',
        basicSalary,
        totalEarnings,
        totalDeductions: Number.isFinite(totalDeductions) && totalDeductions >= 0 ? totalDeductions : 0,
        netSalary,
        status: dto.status || 'Active',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Salary Structures',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Salary Structure: ${created.name} (Net ₹${created.netSalary})`,
    });
    return created;
  }

  async updateStructure(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.salaryStructure.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Structure #${id} not found.`);
    }

    const updated = await this.prisma.salaryStructure.update({
      where: { id },
      data: {
        name: dto.name ? dto.name.trim() : existing.name,
        designationId: dto.designationId !== undefined ? dto.designationId : (dto.designation_id !== undefined ? dto.designation_id : existing.designationId),
        designationName: dto.designationName ?? dto.designation_name ?? existing.designationName,
        basicSalary: dto.basicSalary !== undefined || dto.basic_salary !== undefined ? parseFloat(dto.basicSalary ?? dto.basic_salary) : existing.basicSalary,
        totalEarnings: dto.totalEarnings !== undefined || dto.total_earnings !== undefined ? parseFloat(dto.totalEarnings ?? dto.total_earnings) : existing.totalEarnings,
        totalDeductions: dto.totalDeductions !== undefined || dto.total_deductions !== undefined ? parseFloat(dto.totalDeductions ?? dto.total_deductions) : existing.totalDeductions,
        netSalary: dto.netSalary !== undefined || dto.net_salary !== undefined ? parseFloat(dto.netSalary ?? dto.net_salary) : existing.netSalary,
        status: dto.status ?? existing.status,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Payroll',
      subModule: 'Salary Structures',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Salary Structure: ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'designationName', 'basicSalary', 'totalEarnings', 'totalDeductions', 'netSalary', 'status'],
    });
    return updated;
  }

  async deleteStructure(tenantId: string, id: string) {
    const existing = await this.prisma.salaryStructure.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Structure #${id} not found.`);
    }

    const deleted = await this.prisma.salaryStructure.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Salary Structures',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Salary Structure deleted: ${existing.name}`,
      oldValue: existing.name,
    });
    return deleted;
  }

  // ==========================================
  // F5: STATUTORY SETTINGS, DECLARATIONS, APPROVAL & REPORTS
  // ==========================================
  async getOrInitStatutorySettings(tenantId: string, financialYear?: string): Promise<StatutorySettingsData> {
    const now = new Date();
    const fy = financialYear || getFinancialYearForMonth(now.getMonth() + 1, now.getFullYear());
    const existing = await this.prisma.payrollStatutorySetting.findUnique({
      where: { tenantId_financialYear: { tenantId, financialYear: fy } },
    });
    if (existing) {
      return {
        financialYear: existing.financialYear,
        pfEmployeePct: Number(existing.pfEmployeePct),
        pfEmployerEpfPct: Number(existing.pfEmployerEpfPct),
        pfEmployerEpsPct: Number(existing.pfEmployerEpsPct),
        pfWageCeiling: Number(existing.pfWageCeiling),
        epsWageCeiling: Number(existing.epsWageCeiling),
        pfOnActualBasic: existing.pfOnActualBasic,
        esiEmployeePct: Number(existing.esiEmployeePct),
        esiEmployerPct: Number(existing.esiEmployerPct),
        esiGrossLimit: Number(existing.esiGrossLimit),
        ptState: existing.ptState,
        ptSlabs: (existing.ptSlabs as any) || [],
        tdsNewSlabs: (existing.tdsNewSlabs as any) || [],
        tdsOldSlabs: (existing.tdsOldSlabs as any) || [],
        standardDeductionNew: Number(existing.standardDeductionNew),
        standardDeductionOld: Number(existing.standardDeductionOld),
        cessPct: Number(existing.cessPct),
        rebateRules: (existing.rebateRules as any) || {},
      };
    }

    const defaults = defaultStatutorySettings(fy);
    await this.prisma.payrollStatutorySetting.create({
      data: {
        tenantId,
        financialYear: fy,
        pfEmployeePct: defaults.pfEmployeePct,
        pfEmployerEpfPct: defaults.pfEmployerEpfPct,
        pfEmployerEpsPct: defaults.pfEmployerEpsPct,
        pfWageCeiling: defaults.pfWageCeiling,
        epsWageCeiling: defaults.epsWageCeiling,
        pfOnActualBasic: defaults.pfOnActualBasic,
        esiEmployeePct: defaults.esiEmployeePct,
        esiEmployerPct: defaults.esiEmployerPct,
        esiGrossLimit: defaults.esiGrossLimit,
        ptState: defaults.ptState,
        ptSlabs: defaults.ptSlabs as any,
        tdsNewSlabs: defaults.tdsNewSlabs as any,
        tdsOldSlabs: defaults.tdsOldSlabs as any,
        standardDeductionNew: defaults.standardDeductionNew,
        standardDeductionOld: defaults.standardDeductionOld,
        cessPct: defaults.cessPct,
        rebateRules: defaults.rebateRules as any,
      },
    });
    return defaults;
  }

  async upsertStatutorySettings(tenantId: string, dto: any) {
    const fy = String(dto?.financialYear || '').trim();
    if (!fy) throw new BadRequestException('financialYear is required (e.g. 2026-27).');

    const defaults = defaultStatutorySettings(fy);
    const data = {
      pfEmployeePct: Number(dto.pfEmployeePct ?? defaults.pfEmployeePct),
      pfEmployerEpfPct: Number(dto.pfEmployerEpfPct ?? defaults.pfEmployerEpfPct),
      pfEmployerEpsPct: Number(dto.pfEmployerEpsPct ?? defaults.pfEmployerEpsPct),
      pfWageCeiling: Number(dto.pfWageCeiling ?? defaults.pfWageCeiling),
      epsWageCeiling: Number(dto.epsWageCeiling ?? defaults.epsWageCeiling),
      pfOnActualBasic: Boolean(dto.pfOnActualBasic ?? defaults.pfOnActualBasic),
      esiEmployeePct: Number(dto.esiEmployeePct ?? defaults.esiEmployeePct),
      esiEmployerPct: Number(dto.esiEmployerPct ?? defaults.esiEmployerPct),
      esiGrossLimit: Number(dto.esiGrossLimit ?? defaults.esiGrossLimit),
      ptState: String(dto.ptState || defaults.ptState),
      ptSlabs: (dto.ptSlabs || defaults.ptSlabs) as any,
      tdsNewSlabs: (dto.tdsNewSlabs || defaults.tdsNewSlabs) as any,
      tdsOldSlabs: (dto.tdsOldSlabs || defaults.tdsOldSlabs) as any,
      standardDeductionNew: Number(dto.standardDeductionNew ?? defaults.standardDeductionNew),
      standardDeductionOld: Number(dto.standardDeductionOld ?? defaults.standardDeductionOld),
      cessPct: Number(dto.cessPct ?? defaults.cessPct),
      rebateRules: (dto.rebateRules || defaults.rebateRules) as any,
    };

    return this.prisma.payrollStatutorySetting.upsert({
      where: { tenantId_financialYear: { tenantId, financialYear: fy } },
      update: data,
      create: { tenantId, financialYear: fy, ...data },
    });
  }

  async getTaxDeclarations(tenantId: string, fy?: string, staffId?: string) {
    const where: any = { tenantId };
    if (fy) where.financialYear = String(fy);
    if (staffId) where.staffId = String(staffId);
    return this.prisma.staffTaxDeclaration.findMany({
      where,
      include: {
        staff: { select: { id: true, employeeCode: true, firstName: true, lastName: true, taxRegime: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async upsertTaxDeclaration(tenantId: string, staffId: string, dto: any) {
    const fy = String(dto?.financialYear || '').trim();
    if (!fy) throw new BadRequestException('financialYear is required.');
    const staff = await this.prisma.staffProfile.findFirst({ where: { id: staffId, tenantId } });
    if (!staff) throw new NotFoundException('Staff profile not found.');

    return this.prisma.staffTaxDeclaration.upsert({
      where: { tenantId_staffId_financialYear: { tenantId, staffId, financialYear: fy } },
      update: {
        items: (dto.items || {}) as any,
        proofsFileIds: Array.isArray(dto.proofsFileIds) ? dto.proofsFileIds.map(String) : [],
        status: dto.status ? String(dto.status).toUpperCase() : 'SUBMITTED',
      },
      create: {
        tenantId,
        staffId,
        financialYear: fy,
        items: (dto.items || {}) as any,
        proofsFileIds: Array.isArray(dto.proofsFileIds) ? dto.proofsFileIds.map(String) : [],
        status: 'SUBMITTED',
      },
    });
  }

  async updateStaffStatutory(tenantId: string, staffId: string, dto: any) {
    const existing = await this.prisma.staffProfile.findFirst({ where: { id: staffId, tenantId } });
    if (!existing) throw new NotFoundException('Staff profile not found.');

    const data: any = {};
    if (dto.uan !== undefined) data.uan = dto.uan ? String(dto.uan).trim() : null;
    if (dto.pfNumber !== undefined) data.pfNumber = dto.pfNumber ? String(dto.pfNumber).trim() : null;
    if (dto.esiNumber !== undefined) data.esiNumber = dto.esiNumber ? String(dto.esiNumber).trim() : null;
    if (dto.panNumber !== undefined) data.panNumber = dto.panNumber ? String(dto.panNumber).trim().toUpperCase() : null;
    if (dto.bankAccount !== undefined) data.bankAccount = dto.bankAccount ? String(dto.bankAccount).trim() : null;
    if (dto.bankIfsc !== undefined) data.bankIfsc = dto.bankIfsc ? String(dto.bankIfsc).trim().toUpperCase() : null;
    if (dto.taxRegime !== undefined) {
      const r = String(dto.taxRegime).toUpperCase();
      if (!['NEW', 'OLD'].includes(r)) throw new BadRequestException('taxRegime must be NEW or OLD.');
      data.taxRegime = r;
    }
    if (dto.pfApplicable !== undefined) data.pfApplicable = Boolean(dto.pfApplicable);
    if (dto.esiApplicable !== undefined) data.esiApplicable = Boolean(dto.esiApplicable);
    if (dto.ptState !== undefined) data.ptState = dto.ptState ? String(dto.ptState).trim() : null;

    return this.prisma.staffProfile.update({ where: { id: staffId }, data });
  }

  async approveRun(tenantId: string, runId: string, user: any) {
    const run = await this.prisma.payrollRun.findFirst({ where: { id: runId, tenantId } });
    if (!run) throw new NotFoundException(`Payroll run #${runId} not found.`);
    if (['APPROVED', 'PAID', 'DISBURSED'].includes(String(run.status).toUpperCase())) {
      throw new BadRequestException('Payroll run is already approved.');
    }

    const userId = user?.id || user?.userId || user?.sub || null;
    const updated = await this.prisma.payrollRun.update({
      where: { id: runId },
      data: {
        status: 'APPROVED',
        approvedBy: userId,
        approvedAt: new Date(),
      },
    });

    const lockStart = new Date(Date.UTC(run.year, run.month - 1, 1));
    const lockEnd = new Date(Date.UTC(run.year, run.month, 0));
    await this.prisma.staffDailyAttendance.updateMany({
      where: { tenantId, date: { gte: lockStart, lte: lockEnd } },
      data: { isLocked: true },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Payroll Runs',
      action: 'APPROVE',
      recordId: runId,
      recordLabel: `Payroll run approved & locked: ${run.title}`,
      oldValue: run.status,
      newValue: 'APPROVED',
    });

    return updated;
  }

  private async getRunWithLines(tenantId: string, runId: string) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id: runId, tenantId },
      include: {
        payslips: {
          include: {
            staff: {
              select: {
                id: true,
                employeeCode: true,
                firstName: true,
                lastName: true,
                designation: true,
                uan: true,
                pfNumber: true,
                esiNumber: true,
                panNumber: true,
                bankAccount: true,
                bankIfsc: true,
                taxRegime: true,
              },
            },
            lines: true,
          },
          orderBy: { staff: { employeeCode: 'asc' } },
        },
      },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    return run;
  }

  private lineAmount(lines: any[], code: string): number {
    return Number(lines.find((l) => l.code === code)?.amount || 0);
  }

  private exportPlainRows(res: any, filenameBase: string, format: 'xlsx' | 'csv', rows: Record<string, any>[]) {
    const keys = rows.length > 0 ? Object.keys(rows[0]) : ['Info'];
    const safeRows = rows.length > 0 ? rows : [{ Info: 'No records' }];
    return sendTabularExport(res, {
      filename: filenameBase,
      format,
      rows: safeRows,
      columns: keys.map((k) => ({ header: k, value: (r) => r[k] })),
    });
  }

  async exportSalaryRegister(tenantId: string, runId: string, res: any) {
    const run = await this.getRunWithLines(tenantId, runId);
    const rows = run.payslips.map((ps) => {
      const gross = Number(ps.basicSalary) + Number(ps.hra) + Number(ps.allowances);
      return {
        'Emp Code': ps.staff.employeeCode,
        'Staff Name': `${ps.staff.firstName} ${ps.staff.lastName || ''}`.trim(),
        Designation: ps.staff.designation,
        Basic: Number(ps.basicSalary),
        HRA: Number(ps.hra),
        Allowances: Number(ps.allowances),
        Gross: gross,
        'PF (EE)': this.lineAmount(ps.lines, 'PF_EE') || Number(ps.providentFund),
        'ESI (EE)': this.lineAmount(ps.lines, 'ESI_EE'),
        PT: this.lineAmount(ps.lines, 'PT'),
        TDS: this.lineAmount(ps.lines, 'TDS') || Number(ps.taxDeducted),
        'Total Deductions': Number(ps.deductions),
        'Net Pay': Number(ps.netSalary),
      };
    });
    return this.exportPlainRows(res, `salary-register-${run.year}-${run.month}`, 'xlsx', rows);
  }

  async exportBankTransferCsv(tenantId: string, runId: string, res: any) {
    const run = await this.getRunWithLines(tenantId, runId);
    const rows = run.payslips.map((ps) => ({
      'Beneficiary Name': `${ps.staff.firstName} ${ps.staff.lastName || ''}`.trim(),
      'Employee Code': ps.staff.employeeCode,
      'Bank Account': ps.staff.bankAccount || '',
      IFSC: ps.staff.bankIfsc || '',
      Amount: Number(ps.netSalary),
      Narration: `Salary ${run.month}/${run.year} - ${ps.staff.employeeCode}`,
    }));
    return this.exportPlainRows(res, `bank-transfer-${run.year}-${run.month}`, 'csv', rows);
  }

  async exportPfEcr(tenantId: string, runId: string, res: any) {
    const run = await this.getRunWithLines(tenantId, runId);
    const fy = getFinancialYearForMonth(run.month, run.year);
    const statSettings = await this.getOrInitStatutorySettings(tenantId, fy);
    const epsCeiling = statSettings.epsWageCeiling || 15000;

    const tplPath = path.join(process.cwd(), 'docs', 'epfo-ecr-template.txt');
    let lineFormat = '{{UAN}}#~#{{NAME}}#~#{{GROSS}}#~#{{EPF_WAGES}}#~#{{EPS_WAGES}}#~#{{EDLI_WAGES}}#~#{{EE_EPF}}#~#{{ER_EPS}}#~#{{ER_EPF_DIFF}}#~#{{NCP_DAYS}}#~#0';
    if (fs.existsSync(tplPath)) {
      const raw = fs.readFileSync(tplPath, 'utf8');
      const fmtLine = raw.split(/\r?\n/).find((l) => l.startsWith('FORMAT='));
      if (fmtLine) lineFormat = fmtLine.slice('FORMAT='.length).trim();
    }

    const lines: string[] = [];
    const skippedNoUan: string[] = [];
    for (const ps of run.payslips) {
      const eePf = Math.round(this.lineAmount(ps.lines, 'PF_EE') || Number(ps.providentFund));
      if (eePf <= 0) continue;
      const uan = String(ps.staff.uan || '').trim();
      if (!uan) {
        skippedNoUan.push(`${ps.staff.employeeCode} (${ps.staff.firstName} ${ps.staff.lastName || ''}`.trim() + ')');
        continue;
      }
      const erEps = Math.round(this.lineAmount(ps.lines, 'PF_ER_EPS'));
      const erEpf = Math.round(this.lineAmount(ps.lines, 'PF_ER_EPF'));
      const gross = Math.round(Number(ps.basicSalary) + Number(ps.hra) + Number(ps.allowances));
      const basic = Math.round(Number(ps.basicSalary));
      const epfWages = Math.round(this.lineAmount(ps.lines, 'PF_WAGE') || (statSettings.pfOnActualBasic ? basic : Math.min(basic, statSettings.pfWageCeiling)));
      const epsWages = Math.min(epfWages, epsCeiling);

      const line = lineFormat
        .replace('{{UAN}}', uan)
        .replace('{{NAME}}', `${ps.staff.firstName} ${ps.staff.lastName || ''}`.trim().toUpperCase())
        .replace('{{GROSS}}', String(gross))
        .replace('{{EPF_WAGES}}', String(epfWages))
        .replace('{{EPS_WAGES}}', String(epsWages))
        .replace('{{EDLI_WAGES}}', String(epsWages))
        .replace('{{EE_EPF}}', String(eePf))
        .replace('{{ER_EPS}}', String(erEps))
        .replace('{{ER_EPF_DIFF}}', String(erEpf))
        .replace('{{NCP_DAYS}}', '0');
      lines.push(line);
    }

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pf-ecr-${run.year}-${run.month}.txt"`);
    res.setHeader('Access-Control-Expose-Headers', 'X-Skipped-No-Uan');
    if (skippedNoUan.length > 0) {
      res.setHeader('X-Skipped-No-Uan', skippedNoUan.join('; '));
    }
    return res.send(lines.join('\r\n'));
  }

  async exportEsiSummary(tenantId: string, runId: string, res: any) {
    const run = await this.getRunWithLines(tenantId, runId);
    const rows = run.payslips
      .filter((ps) => this.lineAmount(ps.lines, 'ESI_EE') > 0)
      .map((ps) => ({
        'Emp Code': ps.staff.employeeCode,
        Name: `${ps.staff.firstName} ${ps.staff.lastName || ''}`.trim(),
        'ESI Number': ps.staff.esiNumber || '',
        'Gross Wages': Number(ps.basicSalary) + Number(ps.hra) + Number(ps.allowances),
        'Employee ESI': this.lineAmount(ps.lines, 'ESI_EE'),
        'Employer ESI': this.lineAmount(ps.lines, 'ESI_ER'),
      }));
    return this.exportPlainRows(res, `esi-summary-${run.year}-${run.month}`, 'xlsx', rows);
  }

  async exportPtSummary(tenantId: string, runId: string, res: any) {
    const run = await this.getRunWithLines(tenantId, runId);
    const rows = run.payslips.map((ps) => ({
      'Emp Code': ps.staff.employeeCode,
      Name: `${ps.staff.firstName} ${ps.staff.lastName || ''}`.trim(),
      'Gross Wages': Number(ps.basicSalary) + Number(ps.hra) + Number(ps.allowances),
      'PT Deducted': this.lineAmount(ps.lines, 'PT'),
    }));
    return this.exportPlainRows(res, `pt-summary-${run.year}-${run.month}`, 'xlsx', rows);
  }

  async exportTdsSummary(tenantId: string, runId: string, res: any) {
    const run = await this.getRunWithLines(tenantId, runId);
    const rows = run.payslips.map((ps) => ({
      'Emp Code': ps.staff.employeeCode,
      Name: `${ps.staff.firstName} ${ps.staff.lastName || ''}`.trim(),
      PAN: ps.staff.panNumber || '',
      Regime: ps.staff.taxRegime || 'NEW',
      'Gross Wages': Number(ps.basicSalary) + Number(ps.hra) + Number(ps.allowances),
      'TDS Deducted': this.lineAmount(ps.lines, 'TDS') || Number(ps.taxDeducted),
    }));
    return this.exportPlainRows(res, `tds-summary-${run.year}-${run.month}`, 'xlsx', rows);
  }

  async getForm16Summary(tenantId: string, fy: string, staffId?: string) {
    const now = new Date();
    const targetFy = fy || getFinancialYearForMonth(now.getMonth() + 1, now.getFullYear());
    const startYear = parseInt(targetFy.split('-')[0], 10);

    const where: any = {
      tenantId,
      payrollRun: {
        OR: [
          { year: startYear, month: { gte: 4 } },
          { year: startYear + 1, month: { lte: 3 } },
        ],
      },
    };
    if (staffId) where.staffId = staffId;

    const slips = await this.prisma.payslip.findMany({
      where,
      include: {
        staff: {
          select: { id: true, employeeCode: true, firstName: true, lastName: true, panNumber: true, taxRegime: true },
        },
        lines: true,
      },
    });

    const byStaff = new Map<string, any>();
    for (const ps of slips) {
      const curr = byStaff.get(ps.staffId) || {
        staffId: ps.staffId,
        employeeCode: ps.staff.employeeCode,
        name: `${ps.staff.firstName} ${ps.staff.lastName || ''}`.trim(),
        panNumber: ps.staff.panNumber || '',
        taxRegime: ps.staff.taxRegime || 'NEW',
        monthsPaid: 0,
        grossSalary: 0,
        pfEmployee: 0,
        professionalTax: 0,
        tdsDeducted: 0,
      };
      curr.monthsPaid += 1;
      curr.grossSalary += Number(ps.basicSalary) + Number(ps.hra) + Number(ps.allowances);
      curr.pfEmployee += this.lineAmount(ps.lines, 'PF_EE') || Number(ps.providentFund);
      curr.professionalTax += this.lineAmount(ps.lines, 'PT');
      curr.tdsDeducted += this.lineAmount(ps.lines, 'TDS') || Number(ps.taxDeducted);
      byStaff.set(ps.staffId, curr);
    }

    return {
      financialYear: targetFy,
      items: Array.from(byStaff.values()),
    };
  }
}
