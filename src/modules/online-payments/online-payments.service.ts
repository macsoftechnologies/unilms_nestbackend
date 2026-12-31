import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { FinanceService } from '../finance/finance.service';
import { decryptSecret, encryptSecret, maskSecret } from '../../common/helpers/secret-box';
import { formatDateDDMMYYYY } from '../../common/helpers/export.helper';
import { RazorpayClient } from './razorpay.client';

/**
 * Version 1.1: online fee payments with each college's OWN Razorpay account.
 * Off by default. When off (or not set up), fees work exactly as before: the accountant records payments by hand.
 * When on, students and parents can also pay invoices online; every confirmed payment is posted through the
 * existing FinanceService.recordPayment, so receipts, balances, daybook, accounts and reports are unchanged.
 */
type Mode = 'TEST' | 'LIVE';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const settingKey = (tenantId: string) => `${tenantId}:payment_gateway`;
const OPEN_STATUSES = ['CREATED', 'PENDING', 'FAILED'];
const round2 = (n: number) => Math.round(n * 100) / 100;

export interface GatewaySettings {
  enabled: boolean;
  mode: Mode;
  testKeyId: string;
  testKeySecretEnc: string;
  testWebhookSecretEnc: string;
  liveKeyId: string;
  liveKeySecretEnc: string;
  liveWebhookSecretEnc: string;
  allowPartPayment: boolean;
  minPartAmount: number;
  updatedAt?: string;
  updatedBy?: string;
}

const EMPTY: GatewaySettings = {
  enabled: false, mode: 'TEST',
  testKeyId: '', testKeySecretEnc: '', testWebhookSecretEnc: '',
  liveKeyId: '', liveKeySecretEnc: '', liveWebhookSecretEnc: '',
  allowPartPayment: false, minPartAmount: 1000,
};

@Injectable()
export class OnlinePaymentsService {
  private readonly logger = new Logger(OnlinePaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly finance: FinanceService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ============================================================
  // Settings (College Admin)
  // ============================================================
  async loadSettings(tenantId: string): Promise<GatewaySettings> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: settingKey(tenantId) } });
    return { ...EMPTY, ...((row?.value as any) || {}) };
  }

  private keysFor(s: GatewaySettings, mode: Mode) {
    return mode === 'LIVE'
      ? { keyId: s.liveKeyId, keySecret: decryptSecret(s.liveKeySecretEnc), webhookSecret: decryptSecret(s.liveWebhookSecretEnc) }
      : { keyId: s.testKeyId, keySecret: decryptSecret(s.testKeySecretEnc), webhookSecret: decryptSecret(s.testWebhookSecretEnc) };
  }

  webhookUrl(tenantCode: string) {
    const api = (process.env.PUBLIC_API_URL || `${(process.env.FRONTEND_URL || '').replace(/\/+$/, '')}/api/v1`).replace(/\/+$/, '');
    return `${api}/payments/razorpay/webhook/${encodeURIComponent(tenantCode)}`;
  }

  async getSettingsView(tenantId: string) {
    const s = await this.loadSettings(tenantId);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { code: true } });
    return {
      enabled: s.enabled,
      mode: s.mode,
      test: { keyId: s.testKeyId, keySecretSet: Boolean(s.testKeySecretEnc), keySecretMasked: maskSecret(decryptSecret(s.testKeySecretEnc)), webhookSecretSet: Boolean(s.testWebhookSecretEnc) },
      live: { keyId: s.liveKeyId, keySecretSet: Boolean(s.liveKeySecretEnc), keySecretMasked: maskSecret(decryptSecret(s.liveKeySecretEnc)), webhookSecretSet: Boolean(s.liveWebhookSecretEnc) },
      allowPartPayment: s.allowPartPayment,
      minPartAmount: s.minPartAmount,
      webhookUrl: tenant?.code ? this.webhookUrl(tenant.code) : '',
      webhookEvents: ['payment.captured', 'payment.failed', 'order.paid'],
      updatedAt: s.updatedAt || null,
      updatedBy: s.updatedBy || null,
    };
  }

  async saveSettings(tenantId: string, dto: any, user: any) {
    const before = await this.loadSettings(tenantId);
    const s: GatewaySettings = { ...before };
    const str = (v: any) => String(v ?? '').trim();
    const setKeyId = (field: 'testKeyId' | 'liveKeyId', prefix: string, v: any) => {
      if (v === undefined) return;
      const k = str(v);
      if (k && !k.startsWith(prefix)) throw new BadRequestException(`The ${field === 'testKeyId' ? 'test' : 'live'} Key ID should start with "${prefix}".`);
      s[field] = k;
    };
    setKeyId('testKeyId', 'rzp_test_', dto?.test?.keyId);
    setKeyId('liveKeyId', 'rzp_live_', dto?.live?.keyId);
    // Secrets are only replaced when a new value is typed; an empty box keeps the saved one.
    if (str(dto?.test?.keySecret)) s.testKeySecretEnc = encryptSecret(str(dto.test.keySecret));
    if (str(dto?.live?.keySecret)) s.liveKeySecretEnc = encryptSecret(str(dto.live.keySecret));
    if (str(dto?.test?.webhookSecret)) s.testWebhookSecretEnc = encryptSecret(str(dto.test.webhookSecret));
    if (str(dto?.live?.webhookSecret)) s.liveWebhookSecretEnc = encryptSecret(str(dto.live.webhookSecret));
    if (dto?.allowPartPayment !== undefined) s.allowPartPayment = Boolean(dto.allowPartPayment);
    if (dto?.minPartAmount !== undefined) {
      const m = Number(dto.minPartAmount);
      if (!Number.isFinite(m) || m < 1 || m > 10000000) throw new BadRequestException('Minimum part payment must be at least ₹1.');
      s.minPartAmount = round2(m);
    }
    if (dto?.mode !== undefined) {
      const mode = String(dto.mode).toUpperCase();
      if (!['TEST', 'LIVE'].includes(mode)) throw new BadRequestException('Mode must be TEST or LIVE.');
      if (mode === 'LIVE' && before.mode !== 'LIVE' && dto?.confirmLive !== true) {
        throw new BadRequestException('Confirm the switch to Live mode: real money will be collected from students and parents.');
      }
      s.mode = mode as Mode;
    }
    if (dto?.enabled !== undefined) s.enabled = Boolean(dto.enabled);
    if (s.enabled) {
      const k = this.keysFor(s, s.mode);
      if (!k.keyId || !k.keySecret) throw new BadRequestException(`Enter the ${s.mode === 'LIVE' ? 'live' : 'test'} Key ID and Key Secret before switching online payments on.`);
    }
    s.updatedAt = new Date().toISOString();
    s.updatedBy = user?.name || user?.email || 'College Admin';
    await this.prisma.platformSetting.upsert({
      where: { key: settingKey(tenantId) },
      update: { value: s as any },
      create: { key: settingKey(tenantId), value: s as any },
    });
    const changes: string[] = [];
    if (before.enabled !== s.enabled) changes.push(s.enabled ? 'switched ON' : 'switched OFF');
    if (before.mode !== s.mode) changes.push(`mode ${before.mode} → ${s.mode}`);
    if (before.testKeyId !== s.testKeyId || before.testKeySecretEnc !== s.testKeySecretEnc) changes.push('test keys changed');
    if (before.liveKeyId !== s.liveKeyId || before.liveKeySecretEnc !== s.liveKeySecretEnc) changes.push('live keys changed');
    if (before.testWebhookSecretEnc !== s.testWebhookSecretEnc || before.liveWebhookSecretEnc !== s.liveWebhookSecretEnc) changes.push('webhook secret changed');
    if (before.allowPartPayment !== s.allowPartPayment || before.minPartAmount !== s.minPartAmount) changes.push(`part payment ${s.allowPartPayment ? `on (min ₹${s.minPartAmount})` : 'off'}`);
    await this.audit(tenantId, user, 'UPDATE', settingKey(tenantId), `Online payment settings: ${changes.join(', ') || 'saved'}`, 'Online Payment Settings');
    return this.getSettingsView(tenantId);
  }

  async testConnection(tenantId: string, modeRaw: string, dto?: any) {
    const s = await this.loadSettings(tenantId);
    const mode = (String(modeRaw || s.mode).toUpperCase() === 'LIVE' ? 'LIVE' : 'TEST') as Mode;
    const saved = this.keysFor(s, mode);
    // Allows testing keys typed on the screen before saving them.
    const keyId = String(dto?.keyId || '').trim() || saved.keyId;
    const keySecret = String(dto?.keySecret || '').trim() || saved.keySecret;
    await new RazorpayClient(keyId, keySecret).testKeys();
    return { ok: true, mode, message: `Connected to Razorpay with the ${mode === 'LIVE' ? 'live' : 'test'} keys.` };
  }

  // ============================================================
  // Payer side (student / parent)
  // ============================================================
  private async resolveStudent(tenantId: string, user: any, studentIdRaw?: string) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    if (role === 'STUDENT') {
      if (!user?.studentId) throw new ForbiddenException('Student profile required.');
      if (studentIdRaw && studentIdRaw !== user.studentId) throw new ForbiddenException('You can only pay your own fees.');
      return user.studentId as string;
    }
    if (role === 'PARENT') {
      const studentId = String(studentIdRaw || '');
      if (!UUID_RE.test(studentId)) throw new BadRequestException('Choose the child whose fees you are paying.');
      const userId = user?.userId || user?.id || user?.sub;
      const email = String(user?.email || '').trim().toLowerCase();
      const or: any[] = [];
      if (userId) or.push({ userId });
      if (email) or.push({ email: { equals: email, mode: 'insensitive' } });
      const ward = or.length ? await this.prisma.parentProfile.findFirst({ where: { tenantId, studentId, OR: or } }) : null;
      if (!ward) throw new ForbiddenException('This student is not linked to your parent account.');
      return studentId;
    }
    throw new ForbiddenException('Online payment is for students and parents.');
  }

  /** What the Pay now button needs. Keys other than the public Key ID never leave the server. */
  async payerConfig(tenantId: string) {
    const s = await this.loadSettings(tenantId);
    const keys = this.keysFor(s, s.mode);
    const ready = s.enabled && Boolean(keys.keyId && keys.keySecret);
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    return {
      enabled: ready,
      mode: s.mode,
      keyId: ready ? keys.keyId : null,
      allowPartPayment: s.allowPartPayment,
      minPartAmount: s.minPartAmount,
      collegeName: tenant?.name || '',
    };
  }

  async createOrder(tenantId: string, user: any, dto: any) {
    const s = await this.loadSettings(tenantId);
    const keys = this.keysFor(s, s.mode);
    if (!s.enabled || !keys.keyId || !keys.keySecret) throw new BadRequestException('Online payment is not available. Please pay at the college office.');
    const studentId = await this.resolveStudent(tenantId, user, dto?.studentId);
    const ids = Array.from(new Set((Array.isArray(dto?.invoiceIds) ? dto.invoiceIds : []).map(String))) as string[];
    if (!ids.length || ids.length > 20 || ids.some((x) => !UUID_RE.test(x))) throw new BadRequestException('Choose the invoice(s) to pay.');
    const invoices = await this.prisma.studentInvoice.findMany({
      where: { tenantId, studentId, id: { in: ids } },
      select: { id: true, invoiceNumber: true, balanceAmount: true, status: true },
    });
    if (invoices.length !== ids.length) throw new BadRequestException('Invoice not found for this student.');
    const open = invoices.filter((i) => Number(i.balanceAmount) > 0 && !['PAID', 'CANCELLED', 'VOID'].includes(String(i.status).toUpperCase()));
    if (open.length !== invoices.length) throw new BadRequestException('One of the invoices has nothing left to pay.');

    let allocations = open.map((i) => ({ invoiceId: i.id, invoiceNumber: i.invoiceNumber, amount: round2(Number(i.balanceAmount)) }));
    const total = round2(allocations.reduce((t, a) => t + a.amount, 0));
    if (dto?.amount !== undefined && dto?.amount !== null && dto?.amount !== '' && Number(dto.amount) !== total) {
      const amt = round2(Number(dto.amount));
      if (allocations.length !== 1) throw new BadRequestException('Part payment is possible for one invoice at a time.');
      if (!s.allowPartPayment) throw new BadRequestException('This college accepts only the full amount online.');
      const min = Math.min(s.minPartAmount, total);
      if (!Number.isFinite(amt) || amt < min || amt > total) throw new BadRequestException(`Enter an amount between ₹${min.toLocaleString('en-IN')} and ₹${total.toLocaleString('en-IN')}.`);
      allocations = [{ ...allocations[0], amount: amt }];
    }
    const amount = round2(allocations.reduce((t, a) => t + a.amount, 0));
    if (amount < 1) throw new BadRequestException('The amount must be at least ₹1.');

    const [student, tenant] = await Promise.all([
      this.prisma.studentProfile.findFirst({ where: { id: studentId, tenantId }, select: { rollNumber: true, firstName: true, lastName: true, email: true, phone: true, parentPhone: true, parentEmail: true } }),
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, code: true } }),
    ]);
    const client = new RazorpayClient(keys.keyId, keys.keySecret);
    const receipt = `${tenant?.code || 'UNILMS'}-${Date.now().toString(36)}`;
    const order = await client.createOrder(Math.round(amount * 100), receipt, {
      college: String(tenant?.code || ''),
      roll_number: String(student?.rollNumber || ''),
      invoices: allocations.map((a) => a.invoiceNumber).join(', ').slice(0, 250),
    });
    if (!order?.id) throw new BadRequestException('Razorpay did not create the order. Please try again.');
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const op = await this.prisma.onlinePayment.create({
      data: {
        tenantId,
        studentId,
        payerUserId: user?.id || user?.userId || user?.sub || null,
        payerRole: role,
        mode: s.mode,
        amount,
        allocationsJson: allocations as any,
        providerOrderId: String(order.id),
        status: 'CREATED',
      },
    });
    const isParent = role === 'PARENT';
    return {
      onlinePaymentId: op.id,
      orderId: order.id,
      keyId: keys.keyId,
      amount,
      amountPaise: Math.round(amount * 100),
      currency: 'INR',
      mode: s.mode,
      name: tenant?.name || 'College fees',
      description: allocations.map((a) => a.invoiceNumber).join(', '),
      prefill: {
        name: `${student?.firstName || ''} ${student?.lastName || ''}`.trim(),
        email: (isParent ? student?.parentEmail : student?.email) || student?.email || '',
        contact: (isParent ? student?.parentPhone : student?.phone) || '',
      },
    };
  }

  async verifyCheckout(tenantId: string, user: any, dto: any) {
    const orderId = String(dto?.razorpay_order_id || '');
    const paymentId = String(dto?.razorpay_payment_id || '');
    const signature = String(dto?.razorpay_signature || '');
    if (!orderId || !paymentId || !signature) throw new BadRequestException('Payment details are incomplete.');
    const op = await this.prisma.onlinePayment.findFirst({ where: { tenantId, providerOrderId: orderId } });
    if (!op) throw new NotFoundException('Payment not found.');
    await this.resolveStudent(tenantId, user, op.studentId);
    const s = await this.loadSettings(tenantId);
    const keys = this.keysFor(s, op.mode as Mode);
    if (!RazorpayClient.checkoutSignatureOk(orderId, paymentId, signature, keys.keySecret)) {
      await this.audit(tenantId, user, 'UPDATE', op.id, `Online payment signature check FAILED for order ${orderId}`, 'Online Payments');
      throw new BadRequestException('We could not confirm this payment. If money was taken, it will be checked automatically.');
    }
    const payment = await new RazorpayClient(keys.keyId, keys.keySecret).getPayment(paymentId);
    return this.settleFromPayment(tenantId, op, payment, keys, 'checkout');
  }

  /** Captures an authorized payment if needed, checks order and amount, then posts the receipt(s). */
  private async settleFromPayment(tenantId: string, op: any, payment: any, keys: { keyId: string; keySecret: string }, source: string) {
    if (!payment || String(payment.order_id || '') !== op.providerOrderId) throw new BadRequestException('This payment does not belong to this order.');
    const expectedPaise = Math.round(Number(op.amount) * 100);
    if (Number(payment.amount) !== expectedPaise) {
      await this.prisma.onlinePayment.update({ where: { id: op.id }, data: { status: 'NEEDS_REVIEW', failureReason: `Amount mismatch: paid ${Number(payment.amount) / 100}, expected ${Number(op.amount)}`, providerPaymentId: String(payment.id) } });
      return this.view(tenantId, op.id);
    }
    let status = String(payment.status || '');
    if (status === 'authorized') {
      const captured = await new RazorpayClient(keys.keyId, keys.keySecret).capture(String(payment.id), expectedPaise).catch(() => null);
      status = captured?.status || status;
    }
    if (status === 'captured') return this.finalize(tenantId, op.id, payment, source);
    if (status === 'failed') {
      await this.markFailed(op.id, payment.error_description || payment.error_reason || 'Payment failed');
      return this.view(tenantId, op.id);
    }
    await this.prisma.onlinePayment.updateMany({ where: { id: op.id, status: { in: ['CREATED'] } }, data: { status: 'PENDING', providerPaymentId: String(payment.id), method: payment.method || null } });
    return this.view(tenantId, op.id);
  }

  /** Posts the receipt(s) exactly once, even if the student's browser and Razorpay's webhook arrive together. */
  private async finalize(tenantId: string, id: string, payment: any, source: string) {
    const claim = await this.prisma.onlinePayment.updateMany({
      where: { id, tenantId, status: { in: OPEN_STATUSES } },
      data: { status: 'PROCESSING', providerPaymentId: String(payment.id), method: payment.method || null, failureReason: null },
    });
    if (claim.count === 0) return this.view(tenantId, id);
    const op = await this.prisma.onlinePayment.findUnique({ where: { id } });
    const allocations = (op!.allocationsJson as any[]) || [];
    const feePaymentIds: string[] = [];
    const receiptNumbers: string[] = [];
    try {
      for (const a of allocations) {
        const res: any = await this.finance.recordPayment(tenantId, {
          invoiceId: a.invoiceId,
          amountPaid: Number(a.amount),
          paymentMode: 'ONLINE',
          transactionRef: String(payment.id),
        });
        feePaymentIds.push(res.id);
        receiptNumbers.push(res.receiptNumber);
      }
      await this.prisma.onlinePayment.update({ where: { id }, data: { status: 'PAID', paidAt: new Date(), feePaymentIds, receiptNumbers } });
      await this.audit(tenantId, null, 'CREATE', id, `Online payment ₹${Number(op!.amount).toLocaleString('en-IN')} (${op!.mode}) ${payment.id}: receipt(s) ${receiptNumbers.join(', ')} [${source}]`, 'Online Payments');
    } catch (e: any) {
      // Money was received but a receipt could not be posted (e.g. the invoice was settled at the counter meanwhile).
      await this.prisma.onlinePayment.update({
        where: { id },
        data: { status: 'NEEDS_REVIEW', paidAt: new Date(), feePaymentIds, receiptNumbers, failureReason: `Money received; receipt not posted: ${e?.message || e}` },
      });
      this.logger.warn(`Online payment ${id} needs review: ${e?.message || e}`);
    }
    return this.view(tenantId, id);
  }

  private async markFailed(id: string, reason: string) {
    await this.prisma.onlinePayment.updateMany({ where: { id, status: { in: ['CREATED', 'PENDING'] } }, data: { status: 'FAILED', failureReason: String(reason).slice(0, 500) } });
  }

  // ============================================================
  // Razorpay webhook (public, one address per college)
  // ============================================================
  async handleWebhook(tenantCode: string, rawBody: Buffer | undefined, signature: string) {
    const tenant = await this.prisma.tenant.findFirst({ where: { code: String(tenantCode || '').toUpperCase(), deletedAt: null }, select: { id: true } });
    if (!tenant || !rawBody || !signature) throw new BadRequestException('Invalid webhook.');
    const s = await this.loadSettings(tenant.id);
    let mode: Mode | null = null;
    for (const m of ['TEST', 'LIVE'] as Mode[]) {
      const k = this.keysFor(s, m);
      if (k.webhookSecret && RazorpayClient.webhookSignatureOk(rawBody, signature, k.webhookSecret)) { mode = m; break; }
    }
    if (!mode) throw new BadRequestException('Webhook signature does not match.');
    let body: any;
    try { body = JSON.parse(rawBody.toString('utf8')); } catch { throw new BadRequestException('Invalid webhook body.'); }
    const event = String(body?.event || '');
    const payment = body?.payload?.payment?.entity;
    if (!payment?.order_id) return { ok: true, ignored: event };
    const op = await this.prisma.onlinePayment.findFirst({ where: { tenantId: tenant.id, providerOrderId: String(payment.order_id) } });
    if (!op) return { ok: true, ignored: 'unknown order' };
    if (op.mode !== mode) return { ok: true, ignored: 'mode mismatch' };
    if (event === 'payment.failed') {
      await this.markFailed(op.id, payment.error_description || payment.error_reason || 'Payment failed');
      return { ok: true };
    }
    if (['payment.captured', 'order.paid', 'payment.authorized'].includes(event)) {
      const keys = this.keysFor(s, mode);
      await this.settleFromPayment(tenant.id, op, payment, keys, `webhook ${event}`);
      return { ok: true };
    }
    return { ok: true, ignored: event };
  }

  // ============================================================
  // Status check (accountant, or the payer for their own pending payment)
  // ============================================================
  async checkStatus(tenantId: string, id: string, user?: any, asPayer = false) {
    const op = await this.prisma.onlinePayment.findFirst({ where: { id, tenantId } });
    if (!op) throw new NotFoundException('Online payment not found.');
    if (asPayer) await this.resolveStudent(tenantId, user, op.studentId);
    if (!OPEN_STATUSES.includes(op.status)) return this.view(tenantId, id);
    const s = await this.loadSettings(tenantId);
    const keys = this.keysFor(s, op.mode as Mode);
    const list = await new RazorpayClient(keys.keyId, keys.keySecret).getOrderPayments(op.providerOrderId);
    await this.prisma.onlinePayment.update({ where: { id }, data: { lastCheckedAt: new Date() } });
    const items: any[] = Array.isArray(list?.items) ? list.items : [];
    const good = items.find((p) => p.status === 'captured') || items.find((p) => p.status === 'authorized');
    if (good) return this.settleFromPayment(tenantId, op, good, keys, 'status check');
    if (items.length && items.every((p) => p.status === 'failed')) {
      const last = items[items.length - 1];
      await this.markFailed(id, last.error_description || 'Payment failed');
    }
    return this.view(tenantId, id);
  }

  // ============================================================
  // Lists, refunds, summary
  // ============================================================
  private async decorate(tenantId: string, rows: any[]) {
    const studentIds = Array.from(new Set(rows.map((r) => r.studentId)));
    const students = studentIds.length
      ? await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: studentIds } }, select: { id: true, rollNumber: true, firstName: true, lastName: true } })
      : [];
    const st = new Map(students.map((s) => [s.id, s]));
    return rows.map((r) => {
      const s: any = st.get(r.studentId);
      return {
        id: r.id,
        studentId: r.studentId,
        rollNumber: s?.rollNumber || '',
        studentName: s ? `${s.firstName} ${s.lastName || ''}`.trim() : '',
        payerRole: r.payerRole,
        mode: r.mode,
        amount: Number(r.amount),
        invoices: ((r.allocationsJson as any[]) || []).map((a) => ({ invoiceId: a.invoiceId, invoiceNumber: a.invoiceNumber, amount: Number(a.amount) })),
        orderId: r.providerOrderId,
        paymentId: r.providerPaymentId,
        method: r.method,
        status: r.status,
        failureReason: r.failureReason,
        receiptNumbers: r.receiptNumbers || [],
        feePaymentIds: r.feePaymentIds || [],
        refundedAmount: Number(r.refundedAmount || 0),
        refundNote: r.refundNote,
        refundRef: r.refundRef,
        refundedAt: r.refundedAt ? formatDateDDMMYYYY(r.refundedAt) : null,
        createdAt: r.createdAt,
        createdDate: formatDateDDMMYYYY(r.createdAt),
        paidAt: r.paidAt,
        paidDate: r.paidAt ? formatDateDDMMYYYY(r.paidAt) : null,
      };
    });
  }

  async view(tenantId: string, id: string) {
    const r = await this.prisma.onlinePayment.findFirst({ where: { id, tenantId } });
    if (!r) throw new NotFoundException('Online payment not found.');
    return (await this.decorate(tenantId, [r]))[0];
  }

  private parseDay(v: any, endOfDay = false): Date | null {
    if (!v) return null;
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v)) || null;
    const iso = m ? `${m[3]}-${m[2]}-${m[1]}` : String(v).slice(0, 10);
    const d = new Date(`${iso}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  async list(tenantId: string, q: any = {}) {
    const where: any = { tenantId };
    if (q.status) where.status = String(q.status).toUpperCase();
    if (q.mode) where.mode = String(q.mode).toUpperCase();
    const from = this.parseDay(q.from); const to = this.parseDay(q.to, true);
    if (from || to) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    if (q.search) {
      const term = String(q.search).trim().slice(0, 60);
      const students = await this.prisma.studentProfile.findMany({ where: { tenantId, OR: [{ rollNumber: { contains: term, mode: 'insensitive' } }, { firstName: { contains: term, mode: 'insensitive' } }] }, select: { id: true }, take: 200 });
      where.OR = [{ providerPaymentId: { contains: term } }, { providerOrderId: { contains: term } }, { studentId: { in: students.map((s) => s.id) } }];
    }
    const rows = await this.prisma.onlinePayment.findMany({ where, orderBy: { createdAt: 'desc' }, take: Math.min(Number(q.limit) || 500, 2000) });
    return this.decorate(tenantId, rows);
  }

  async mine(tenantId: string, user: any, studentIdRaw?: string) {
    const studentId = await this.resolveStudent(tenantId, user, studentIdRaw);
    const rows = await this.prisma.onlinePayment.findMany({ where: { tenantId, studentId }, orderBy: { createdAt: 'desc' }, take: 30 });
    return this.decorate(tenantId, rows);
  }

  async recordRefund(tenantId: string, id: string, dto: any, user: any) {
    const op = await this.prisma.onlinePayment.findFirst({ where: { id, tenantId } });
    if (!op) throw new NotFoundException('Online payment not found.');
    if (!['PAID', 'PARTIALLY_REFUNDED', 'NEEDS_REVIEW'].includes(op.status)) throw new BadRequestException('Only a received payment can be refunded.');
    const amount = round2(Number(dto?.amount));
    const left = round2(Number(op.amount) - Number(op.refundedAmount || 0));
    if (!Number.isFinite(amount) || amount <= 0 || amount > left) throw new BadRequestException(`Refund amount must be between ₹1 and ₹${left.toLocaleString('en-IN')}.`);
    const reason = String(dto?.reason || '').trim();
    if (reason.length < 5) throw new BadRequestException('Write the reason for the refund (at least 5 characters).');
    const refundRef = String(dto?.refundRef || '').trim().slice(0, 100) || null;
    const refunded = round2(Number(op.refundedAmount || 0) + amount);
    const updated = await this.prisma.onlinePayment.update({
      where: { id },
      data: {
        refundedAmount: refunded,
        status: refunded >= Number(op.amount) - 0.009 ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        refundNote: reason,
        refundRef,
        refundedAt: new Date(),
        refundedBy: user?.name || user?.email || null,
      },
    });
    await this.audit(tenantId, user, 'UPDATE', id, `Refund recorded ₹${amount.toLocaleString('en-IN')} on ${op.providerPaymentId || op.providerOrderId} (${reason})${refundRef ? ` ref ${refundRef}` : ''}`, 'Online Payments');
    return (await this.decorate(tenantId, [updated]))[0];
  }

  /** Online vs counter collections, today and this month (IST). */
  async summary(tenantId: string) {
    const now = new Date();
    const ist = new Date(now.getTime() + 330 * 60000);
    const y = ist.getUTCFullYear(); const m = ist.getUTCMonth(); const d = ist.getUTCDate();
    const dayStart = new Date(Date.UTC(y, m, d) - 330 * 60000);
    const monthStart = new Date(Date.UTC(y, m, 1) - 330 * 60000);
    const sum = async (from: Date) => {
      const [online, counter, pending, review] = await Promise.all([
        this.prisma.feePayment.aggregate({ where: { tenantId, status: 'ACTIVE', paymentMode: 'ONLINE', paidAt: { gte: from } }, _sum: { amountPaid: true }, _count: { _all: true } }),
        this.prisma.feePayment.aggregate({ where: { tenantId, status: 'ACTIVE', paymentMode: { not: 'ONLINE' }, paidAt: { gte: from } }, _sum: { amountPaid: true }, _count: { _all: true } }),
        this.prisma.onlinePayment.count({ where: { tenantId, status: { in: ['CREATED', 'PENDING'] }, createdAt: { gte: from } } }),
        this.prisma.onlinePayment.count({ where: { tenantId, status: 'NEEDS_REVIEW' } }),
      ]);
      return {
        online: Number(online._sum.amountPaid || 0), onlineCount: online._count._all,
        counter: Number(counter._sum.amountPaid || 0), counterCount: counter._count._all,
        pendingAttempts: pending, needsReview: review,
      };
    };
    const s = await this.loadSettings(tenantId);
    return { enabled: s.enabled, mode: s.mode, today: await sum(dayStart), month: await sum(monthStart) };
  }

  private async audit(tenantId: string, user: any, action: string, recordId: string, label: string, subModule: string) {
    await this.auditService?.log({ tenantId, module: 'Fees & Finance', subModule, action, recordId, recordLabel: label, performedBy: user?.name || user?.email || 'System' } as any);
  }
}
