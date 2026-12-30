import { Controller, Get, Post, Put, Patch, Delete, Body, Param, Query, NotFoundException, ForbiddenException, UnauthorizedException, Res } from '@nestjs/common';
import { docQr } from '../../common/helpers/qr.helper';
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { FinanceService } from './finance.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Finance, Fees & Student Billing')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier (e.g. AIT, SXG, HAE)' })
@Controller('finance')
export class FinanceController {
  constructor(private readonly financeService: FinanceService) {}

  private ensureTenant(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) {
      throw new UnauthorizedException('Tenant context required for finance operations.');
    }
    return id;
  }

  // --- FEE STRUCTURES ---
  @Get('structures')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STUDENT', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List all fee structures' })
  async findFeeStructures(@CurrentTenant() tenant: Tenant) {
    return this.financeService.findFeeStructures(this.ensureTenant(tenant));
  }

  @Post('structures')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create new fee structure with component heads' })
  async createFeeStructure(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.financeService.createFeeStructure(this.ensureTenant(tenant), dto);
  }

  @Patch('structures/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update fee structure parameters and component heads' })
  async updateFeeStructure(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.financeService.updateFeeStructure(this.ensureTenant(tenant), id, dto);
  }

  @Delete('structures/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete fee structure' })
  async deleteFeeStructure(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
  ) {
    return this.financeService.deleteFeeStructure(this.ensureTenant(tenant), id);
  }

  // --- FEE TYPES CATALOG ---
  @Get('types')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STUDENT', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List fee types catalog' })
  async findFeeTypes(@CurrentTenant() tenant: Tenant) {
    return this.financeService.findFeeTypes(this.ensureTenant(tenant));
  }

  @Post('types')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Create fee type' })
  async createFeeType(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.financeService.createFeeType(this.ensureTenant(tenant), dto);
  }

  @Patch('types/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Update fee type' })
  async updateFeeType(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.financeService.updateFeeType(this.ensureTenant(tenant), id, dto);
  }

  @Delete('types/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete fee type' })
  async deleteFeeType(
    @CurrentTenant() tenant: Tenant,
    @Param('id') id: string,
  ) {
    return this.financeService.deleteFeeType(this.ensureTenant(tenant), id);
  }

  // --- INVOICES & DUES ---
  @Get('invoices')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'List student fee invoices' })
  async findInvoices(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    const role = (user?.role || '').toUpperCase().replace(/-/g, '_');
    let effectiveStudentId = query?.studentId;
    if (role === 'STUDENT') {
      if (!user?.studentId) {
        throw new ForbiddenException('Student profile not found for authenticated user.');
      }
      effectiveStudentId = user.studentId;
    }
    // Parents see fees through /parent/student/:id/fees (limited to their own children).
    if (role === 'PARENT' || (role === 'FACULTY' && !user?.actingAsAdmin && !user?.isOrgAdmin)) {
      throw new ForbiddenException('Fee invoices are only available to the accounts desk.');
    }
    return this.financeService.findInvoices(this.ensureTenant(tenant), { ...query, studentId: effectiveStudentId });
  }

  @Get('invoices/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Export filtered student fee invoices as XLSX or CSV' })
  async exportInvoices(
    @CurrentTenant() tenant: Tenant,
    @Query() query: any,
    @Res() res: Response,
  ) {
    const rows = await this.financeService.exportInvoices(this.ensureTenant(tenant), query);
    return sendTabularExport(res, {
      filename: 'fee_invoices_export',
      sheetName: 'Invoices',
      format: query?.format,
      rows,
      columns: [
        { header: 'Invoice No', value: (inv) => inv.invoiceNumber },
        { header: 'Roll Number', value: (inv) => inv.student?.rollNumber || '' },
        { header: 'Student Name', value: (inv) => `${inv.student?.firstName || ''} ${inv.student?.lastName || ''}`.trim() },
        { header: 'Program', value: (inv) => inv.student?.program?.name || '' },
        { header: 'Batch', value: (inv) => inv.student?.cohort?.name || '' },
        { header: 'Semester', value: (inv) => inv.semester || '' },
        { header: 'Total Amount', value: (inv) => Number(inv.totalAmount || 0) },
        { header: 'Paid Amount', value: (inv) => Number(inv.paidAmount || 0) },
        { header: 'Balance', value: (inv) => Number(inv.balanceAmount || 0) },
        { header: 'Status', value: (inv) => inv.status },
        { header: 'Due Date', value: (inv) => inv.dueDate || '' },
        { header: 'Created', value: (inv) => inv.createdAt },
      ],
    });
  }

  @Post('invoices')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Generate new student fee invoice' })
  async createInvoice(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.financeService.createInvoice(this.ensureTenant(tenant), dto);
  }

  @Post('invoices/bulk')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Bulk generate invoices for cohort / section' })
  async createBulkInvoices(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.financeService.createBulkInvoices(this.ensureTenant(tenant), dto);
  }

  // --- PAYMENTS & RECEIPTS ---
  @Post('payments')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Record fee payment transaction against an invoice' })
  async recordPayment(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.financeService.recordPayment(this.ensureTenant(tenant), dto);
  }

  @Get('payments/:id/receipt')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Get official printable payment receipt' })
  async getPaymentReceipt(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const receipt: any = await this.financeService.getPaymentReceipt(this.ensureTenant(tenant, user), id, user);
    if (receipt?.id) {
      receipt.qr = await docQr('rc', [receipt.id]);
    }
    return receipt;
  }

  // --- DAYBOOK JOURNAL ---
  @Get('daybook')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Get daily institutional cash & bank ledger daybook' })
  async findDaybook(@CurrentTenant() tenant: Tenant, @Query('date') date?: string) {
    return this.financeService.findDaybook(this.ensureTenant(tenant), date);
  }

  @Post('daybook')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Record manual daybook entry (income/expense)' })
  async createDaybookEntry(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.financeService.createDaybookEntry(this.ensureTenant(tenant), dto);
  }

  // --- S3: FEE ACCOUNTING SETTINGS ---
  @Get('accounting-settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async getFeeAccountingSettings(@CurrentTenant() tenant: Tenant) {
    return this.financeService.getFeeAccountingSettings(this.ensureTenant(tenant));
  }

  @Put('accounting-settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async saveFeeAccountingSettings(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.financeService.saveFeeAccountingSettings(this.ensureTenant(tenant), dto);
  }

  // --- S3: CONCESSIONS & SCHOLARSHIPS ---
  @Get('concessions')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async getConcessions(@CurrentTenant() tenant: Tenant, @Query() query: any) {
    return this.financeService.getConcessions(this.ensureTenant(tenant), query);
  }

  @Post('concessions')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async createConcession(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.financeService.createConcession(this.ensureTenant(tenant, user), dto, user);
  }

  @Patch('concessions/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async decideConcession(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { decision: string; reason?: string },
  ) {
    return this.financeService.decideConcession(this.ensureTenant(tenant, user), id, dto?.decision, dto?.reason, user);
  }

  // --- S3: RECEIPT CANCELLATION ---
  @Get('payments/cancelled')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async getCancelledPayments(@CurrentTenant() tenant: Tenant) {
    return this.financeService.getCancelledPayments(this.ensureTenant(tenant));
  }

  @Post('payments/:id/cancel')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async cancelPayment(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { reason: string },
  ) {
    return this.financeService.cancelPayment(this.ensureTenant(tenant, user), id, dto?.reason, user);
  }

  // --- S3: LATE FEE RULES & WAIVER ---
  @Get('late-fee-rules')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async getLateFeeRules(@CurrentTenant() tenant: Tenant) {
    return this.financeService.getLateFeeRules(this.ensureTenant(tenant));
  }

  @Post('late-fee-rules')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async saveLateFeeRule(@CurrentTenant() tenant: Tenant, @Body() dto: any) {
    return this.financeService.saveLateFeeRule(this.ensureTenant(tenant), dto);
  }

  @Post('late-fees/run')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async applyLateFees(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.financeService.applyLateFeesForTenant(this.ensureTenant(tenant), 'Manual', user?.name || user?.email);
  }

  @Get('late-fees/runs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async getLateFeeRuns(@CurrentTenant() tenant: Tenant) {
    return this.financeService.getLateFeeRuns(this.ensureTenant(tenant));
  }

  @Post('invoices/:id/waive-late-fee')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async waiveLateFee(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { amount: number; reason: string },
  ) {
    return this.financeService.waiveLateFee(this.ensureTenant(tenant, user), id, dto?.amount, dto?.reason, user);
  }

  // --- S3: REFUNDS ---
  @Get('refunds')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'STUDENT')
  async getRefunds(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() query: any) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
      return this.financeService.getRefunds(tenantId, { ...query, studentId: user.studentId });
    }
    return this.financeService.getRefunds(tenantId, query);
  }

  @Post('refunds')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async createRefund(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.financeService.createRefund(this.ensureTenant(tenant, user), dto, user);
  }

  @Patch('refunds/:id/decide')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async decideRefund(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    return this.financeService.decideRefund(this.ensureTenant(tenant, user), id, dto, user);
  }

  // --- S3: FINES & NO-DUES ---
  @Post('fines')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF')
  async addFine(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.financeService.addFineToStudentInvoice(
      this.ensureTenant(tenant, user),
      dto.studentId,
      dto.type,
      dto.amount,
      dto.reason,
      dto.sourceType,
      dto.sourceId,
      user?.id || user?.userId || user?.sub,
    );
  }

  @Get('no-dues/:studentId')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'STUDENT')
  async getNoDues(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('studentId') studentId: string) {
    const tenantId = this.ensureTenant(tenant, user);
    const role = String(user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      if (!user?.studentId || user.studentId !== studentId) {
        throw new ForbiddenException('Students may only view their own No-Dues status.');
      }
    }
    return this.financeService.getStudentNoDuesStatus(tenantId, studentId);
  }
}
