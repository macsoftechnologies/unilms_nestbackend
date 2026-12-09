import { Injectable, NotFoundException, BadRequestException, ConflictException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';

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

    if (existing && !dto.staffId) {
      throw new ConflictException(`Payroll run for ${month}/${year} has already been processed.`);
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

    const salaryStructures = await this.prisma.salaryStructure.findMany({
      where: { tenantId, status: { in: ['Active', 'active', 'ACTIVE'] } },
    });

    const payslipsData = staffList.map((staff) => {
      const staffDesig = String(staff.designation || '').trim().toLowerCase();
      const matchedStructure = salaryStructures.find(
        (s) => staffDesig && String(s.designationName || '').trim().toLowerCase() === staffDesig,
      ) || salaryStructures.find(
        (s) => staffDesig && String(s.designationName || '').trim().toLowerCase().includes(staffDesig),
      );

      if (!matchedStructure) {
        const fullName = `${staff.firstName || ''} ${staff.lastName || ''}`.trim() || staff.employeeCode || staff.id;
        throw new BadRequestException(
          `No active salary structure configured for ${fullName} (${staff.designation || 'Staff'}). Configure a Salary Structure first.`,
        );
      }
      const basic = Number(matchedStructure.basicSalary) || 0;
      const hra = 0;
      const structureEarningsDelta = matchedStructure
        ? Math.max(0, (Number(matchedStructure.totalEarnings) || 0) - basic)
        : 0;
      const structureDeductions = matchedStructure
        ? (Number(matchedStructure.totalDeductions) || 0)
        : 0;

      const allowances = customAllowances !== null ? customAllowances : structureEarningsDelta;
      const pf = 0;
      const tax = 0;
      const deductions = customDeductions !== null ? customDeductions : structureDeductions;
      const gross = basic + hra + allowances;
      const net = Math.max(0, gross - deductions);

      totalGross += gross;
      totalDeductions += deductions;
      totalNet += net;

      return {
        staffId: staff.id,
        basicSalary: basic,
        hra,
        allowances,
        providentFund: pf,
        taxDeducted: tax,
        deductions,
        netSalary: net,
        status: 'generated',
      };
    });

    const createdRun = await this.prisma.$transaction(async (tx) => {
      const run = existing
        ? await tx.payrollRun.update({
            where: { id: existing.id },
            data: {
              totalGross: { increment: totalGross },
              totalDeductions: { increment: totalDeductions },
              totalNet: { increment: totalNet },
              staffCount: { increment: staffList.length },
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
              staffCount: staffList.length,
              status: 'processed',
            },
          });

      if (payslipsData.length > 0) {
        await tx.payslip.createMany({
          data: payslipsData.map((p) => ({
            tenantId,
            payrollRunId: run.id,
            ...p,
          })),
        });
      }

      return run;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Payroll Runs',
      action: 'CREATE',
      recordId: createdRun.id,
      recordLabel: `Payroll run generated: ${createdRun.title} (${staffList.length} staff, Net ₹${totalNet})`,
    });

    return createdRun;
  }

  async findAllPayslips(tenantId: string, query?: { payrollRunId?: string; staffId?: string }) {
    const where: any = { tenantId };

    if (query?.payrollRunId) {
      where.payrollRunId = query.payrollRunId;
    }
    if (query?.staffId) {
      where.staffId = query.staffId;
    }

    return this.prisma.payslip.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        staff: {
          select: {
            id: true,
            employeeCode: true,
            firstName: true,
            lastName: true,
            email: true,
            designation: true,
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
      },
    });
  }

  async disbursePayroll(tenantId: string, runId: string) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id: runId, tenantId },
    });

    if (!run) {
      throw new NotFoundException(`Payroll run #${runId} not found.`);
    }

    const now = new Date();

    await this.prisma.$transaction([
      this.prisma.payrollRun.update({
        where: { id: runId },
        data: { status: 'disbursed', disbursedAt: now },
      }),
      this.prisma.payslip.updateMany({
        where: { payrollRunId: runId, tenantId },
        data: { status: 'PAID', paidAt: now },
      }),
    ]);

    await this.auditService?.log({
      tenantId,
      module: 'Payroll',
      subModule: 'Disbursement',
      action: 'APPROVE',
      recordId: runId,
      recordLabel: `Payroll disbursed: ${run.title} (${run.staffCount} payslips paid)`,
      fieldChanged: 'status',
      oldValue: run.status,
      newValue: 'disbursed',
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
}
