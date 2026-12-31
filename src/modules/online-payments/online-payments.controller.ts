import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { Response } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { OnlinePaymentsService } from './online-payments.service';

const tenantIdOf = (tenant?: Tenant, user?: any) => {
  const id = tenant?.id || user?.tenantId;
  if (!id) throw new UnauthorizedException('Tenant context required.');
  return id;
};

const STATUS_LABEL: Record<string, string> = {
  CREATED: 'Started (not paid)', PENDING: 'Pending', PROCESSING: 'Processing', PAID: 'Paid', FAILED: 'Failed',
  NEEDS_REVIEW: 'Needs review', REFUNDED: 'Refunded', PARTIALLY_REFUNDED: 'Partly refunded',
};

@ApiTags('Fees: Online Payments (Razorpay)')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('payments')
export class OnlinePaymentsController {
  constructor(private readonly service: OnlinePaymentsService) {}

  // ---------- College Admin: settings ----------
  @Get('online/settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Online payment settings (secrets masked)' })
  getSettings(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.getSettingsView(tenantIdOf(t, u));
  }

  @Put('online/settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Save online payment settings (empty secret boxes keep the saved secret)' })
  saveSettings(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.saveSettings(tenantIdOf(t, u), dto, u);
  }

  @Post('online/settings/test')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Check the Razorpay keys (mode TEST or LIVE)' })
  testConnection(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.testConnection(tenantIdOf(t, u), dto?.mode, dto);
  }

  // ---------- Accountant ----------
  @Get('online/summary')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Online vs counter collections today and this month' })
  summary(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.summary(tenantIdOf(t, u));
  }

  @Get('online/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Online payments as Excel (same filters as the list)' })
  async export(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query() q: any, @Res() res: Response) {
    const rows = await this.service.list(tenantIdOf(t, u), { ...q, limit: 2000 });
    return sendTabularExport(res, {
      filename: 'online_payments',
      sheetName: 'Online payments',
      format: q.format === 'csv' ? 'csv' : 'xlsx',
      rows,
      columns: [
        { header: 'Date', value: (r: any) => r.createdDate },
        { header: 'Roll number', value: (r: any) => r.rollNumber },
        { header: 'Student', value: (r: any) => r.studentName },
        { header: 'Paid by', value: (r: any) => (r.payerRole === 'PARENT' ? 'Parent' : 'Student') },
        { header: 'Invoices', value: (r: any) => r.invoices.map((i: any) => i.invoiceNumber).join(', ') },
        { header: 'Amount (₹)', value: (r: any) => r.amount },
        { header: 'Status', value: (r: any) => STATUS_LABEL[r.status] || r.status },
        { header: 'Mode', value: (r: any) => (r.mode === 'LIVE' ? 'Live' : 'Test') },
        { header: 'Method', value: (r: any) => r.method || '' },
        { header: 'Razorpay payment ID', value: (r: any) => r.paymentId || '' },
        { header: 'Razorpay order ID', value: (r: any) => r.orderId },
        { header: 'Receipt(s)', value: (r: any) => r.receiptNumbers.join(', ') },
        { header: 'Refunded (₹)', value: (r: any) => r.refundedAmount || '' },
        { header: 'Note', value: (r: any) => r.failureReason || r.refundNote || '' },
      ],
    } as any);
  }

  @Get('online')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'All online payment attempts (filters: status, mode, from, to dd/mm/yyyy, search)' })
  list(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query() q: any) {
    return this.service.list(tenantIdOf(t, u), q);
  }

  @Post('online/:id/check-status')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Ask Razorpay for the latest status of a pending payment' })
  checkStatus(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.checkStatus(tenantIdOf(t, u), id, u);
  }

  @Post('online/:id/refund')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Record a refund made in the Razorpay dashboard (amount, reason, refundRef)' })
  refund(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.recordRefund(tenantIdOf(t, u), id, dto, u);
  }

  // ---------- Student / Parent ----------
  @Get('online/config')
  @Roles('STUDENT', 'PARENT', 'CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Is online payment available, and the public Key ID for checkout' })
  config(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.payerConfig(tenantIdOf(t, u));
  }

  @Post('online/orders')
  @Roles('STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Start a payment for invoice(s) (invoiceIds, optional amount for part payment, studentId for parents)' })
  createOrder(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.createOrder(tenantIdOf(t, u), u, dto);
  }

  @Post('online/verify')
  @Roles('STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Confirm a payment after checkout (razorpay_order_id, razorpay_payment_id, razorpay_signature)' })
  verify(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.verifyCheckout(tenantIdOf(t, u), u, dto);
  }

  @Get('online/mine')
  @Roles('STUDENT', 'PARENT')
  @ApiOperation({ summary: 'My online payment attempts (parents pass studentId)' })
  mine(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query('studentId') studentId?: string) {
    return this.service.mine(tenantIdOf(t, u), u, studentId);
  }

  @Post('online/mine/:id/check-status')
  @Roles('STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Refresh the status of my pending payment' })
  myCheckStatus(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Param('id') id: string) {
    return this.service.checkStatus(tenantIdOf(t, u), id, u, true);
  }

  // ---------- Razorpay webhook (no login; signed by Razorpay) ----------
  @Public()
  @Post('razorpay/webhook/:tenantCode')
  @HttpCode(200)
  @ApiOperation({ summary: 'Razorpay webhook for one college (payment.captured, payment.failed, order.paid)' })
  webhook(@Param('tenantCode') code: string, @Req() req: any, @Headers('x-razorpay-signature') signature: string) {
    return this.service.handleWebhook(code, req.rawBody, signature);
  }
}
