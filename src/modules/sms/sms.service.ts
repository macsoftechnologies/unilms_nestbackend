import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { decryptSecret, encryptSecret, maskSecret } from '../../common/helpers/secret-box';
import { formatDateDDMMYYYY } from '../../common/helpers/export.helper';

/**
 * Version 1.1: SMS with each college's OWN provider account (MSG91 or Fast2SMS, DLT templates).
 * Off by default. In-app notifications and email always go out as before; SMS is only added on top.
 * Sending never throws into the caller: failures are written to the SMS log.
 */
export type SmsEventCode =
  | 'ABSENT' | 'FEE_DUE' | 'FEE_OVERDUE' | 'PAYMENT_RECEIVED'
  | 'EXAM_ANNOUNCED' | 'RESULTS_PUBLISHED' | 'LEAVE_DECISION' | 'BROADCAST' | 'TEST';

export const SMS_EVENTS: Record<Exclude<SmsEventCode, 'TEST'>, { label: string; to: string; variables: string[]; sample: string }> = {
  ABSENT: { label: 'Student absent today (one SMS per day)', to: 'Parent', variables: ['Student name', 'Date', 'College name'], sample: 'Dear Parent, {#var#} was absent from classes on {#var#}. - {#var#}' },
  FEE_DUE: { label: 'Fee due reminder', to: 'Student and parent', variables: ['Student name', 'Invoice number', 'Amount', 'Due date'], sample: 'Dear {#var#}, fee invoice {#var#} of Rs {#var#} is due on {#var#}. Please pay on time.' },
  FEE_OVERDUE: { label: 'Fee overdue', to: 'Student and parent', variables: ['Student name', 'Invoice number', 'Amount', 'Due date'], sample: 'Dear {#var#}, fee invoice {#var#} of Rs {#var#} was due on {#var#} and is overdue.' },
  PAYMENT_RECEIVED: { label: 'Fee payment received (online and counter)', to: 'Parent (or student)', variables: ['Amount', 'Student name', 'Receipt number', 'Date'], sample: 'Payment of Rs {#var#} received for {#var#}. Receipt {#var#} dated {#var#}. Thank you.' },
  EXAM_ANNOUNCED: { label: 'Exam announced', to: 'Student and parent', variables: ['Exam name', 'Start date'], sample: '{#var#} will start on {#var#}. Check the timetable in the portal.' },
  RESULTS_PUBLISHED: { label: 'Results published', to: 'Student and parent', variables: ['Exam name', 'College name'], sample: 'Results of {#var#} are published. Log in to the portal to view them. - {#var#}' },
  LEAVE_DECISION: { label: 'Leave approved or rejected', to: 'Student (and parent) or staff member', variables: ['Name', 'From date', 'Approved/Rejected'], sample: 'Dear {#var#}, your leave from {#var#} is {#var#}.' },
  BROADCAST: { label: 'Important announcement (when the sender ticks "Also send SMS")', to: 'The announcement audience', variables: ['Announcement title', 'College name'], sample: 'Important notice: {#var#}. Please check the portal. - {#var#}' },
};

export const SMS_PROVIDERS = ['MSG91', 'FAST2SMS'] as const;
const settingKey = (tenantId: string) => `${tenantId}:sms_settings`;

export interface SmsSettings {
  enabled: boolean;
  provider: (typeof SMS_PROVIDERS)[number];
  apiKeyEnc: string;
  senderId: string;
  dltEntityId: string;
  monthlyLimit: number; // 0 = no limit
  events: Record<string, { enabled: boolean; templateId: string }>;
  updatedAt?: string;
  updatedBy?: string;
}

const EMPTY: SmsSettings = { enabled: false, provider: 'MSG91', apiKeyEnc: '', senderId: '', dltEntityId: '', monthlyLimit: 0, events: {} };

export interface SmsRecipient { phone?: string | null; name?: string | null }

/** Indian mobile: 10 digits starting 6–9 (accepts +91 / 91 / 0 prefixes). */
export function normalizeIndianMobile(raw: any): string | null {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

export const maskPhone = (p: string) => (p && p.length >= 6 ? `${p.slice(0, 2)}******${p.slice(-2)}` : '••••');

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ============================================================
  // Settings
  // ============================================================
  async loadSettings(tenantId: string): Promise<SmsSettings> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: settingKey(tenantId) } });
    const v: any = row?.value || {};
    return { ...EMPTY, ...v, events: { ...(v.events || {}) } };
  }

  async getSettingsView(tenantId: string) {
    const s = await this.loadSettings(tenantId);
    return {
      enabled: s.enabled,
      provider: s.provider,
      apiKeySet: Boolean(s.apiKeyEnc),
      apiKeyMasked: maskSecret(decryptSecret(s.apiKeyEnc)),
      senderId: s.senderId,
      dltEntityId: s.dltEntityId,
      monthlyLimit: s.monthlyLimit,
      usedThisMonth: await this.usedThisMonth(tenantId),
      providers: SMS_PROVIDERS,
      events: Object.entries(SMS_EVENTS).map(([code, e]) => ({
        code, ...e,
        enabled: Boolean(s.events[code]?.enabled),
        templateId: s.events[code]?.templateId || '',
      })),
      updatedAt: s.updatedAt || null,
      updatedBy: s.updatedBy || null,
    };
  }

  async saveSettings(tenantId: string, dto: any, user: any) {
    const before = await this.loadSettings(tenantId);
    const s: SmsSettings = { ...before, events: { ...before.events } };
    const str = (v: any) => String(v ?? '').trim();
    if (dto?.provider !== undefined) {
      const p = str(dto.provider).toUpperCase();
      if (!(SMS_PROVIDERS as readonly string[]).includes(p)) throw new BadRequestException(`Provider must be one of: ${SMS_PROVIDERS.join(', ')}.`);
      s.provider = p as any;
    }
    if (str(dto?.apiKey)) s.apiKeyEnc = encryptSecret(str(dto.apiKey));
    if (dto?.senderId !== undefined) {
      const sid = str(dto.senderId).toUpperCase();
      if (sid && !/^[A-Z]{6}$/.test(sid)) throw new BadRequestException('Sender ID must be the 6 letters approved on DLT (for example UNILMS).');
      s.senderId = sid;
    }
    if (dto?.dltEntityId !== undefined) {
      const e = str(dto.dltEntityId);
      if (e && !/^\d{10,25}$/.test(e)) throw new BadRequestException('DLT Entity ID should be the number from your DLT registration.');
      s.dltEntityId = e;
    }
    if (dto?.monthlyLimit !== undefined) {
      const n = Number(dto.monthlyLimit);
      if (!Number.isInteger(n) || n < 0 || n > 10000000) throw new BadRequestException('Monthly limit must be a whole number (0 = no limit).');
      s.monthlyLimit = n;
    }
    if (Array.isArray(dto?.events)) {
      for (const ev of dto.events) {
        const code = str(ev?.code).toUpperCase();
        if (!(code in SMS_EVENTS)) continue;
        const templateId = str(ev?.templateId);
        if (templateId && !/^[A-Za-z0-9_-]{4,64}$/.test(templateId)) throw new BadRequestException(`Template ID for "${SMS_EVENTS[code as keyof typeof SMS_EVENTS].label}" looks wrong.`);
        s.events[code] = { enabled: Boolean(ev?.enabled), templateId };
      }
    }
    if (dto?.enabled !== undefined) s.enabled = Boolean(dto.enabled);
    if (s.enabled) {
      if (!s.apiKeyEnc) throw new BadRequestException('Enter the SMS API key before switching SMS on.');
      if (!s.senderId) throw new BadRequestException('Enter the DLT-approved Sender ID before switching SMS on.');
    }
    for (const [code, ev] of Object.entries(s.events)) {
      if (ev.enabled && !ev.templateId) throw new BadRequestException(`Enter the DLT template ID for "${SMS_EVENTS[code as keyof typeof SMS_EVENTS]?.label || code}" or switch that message off.`);
    }
    s.updatedAt = new Date().toISOString();
    s.updatedBy = user?.name || user?.email || 'College Admin';
    await this.prisma.platformSetting.upsert({ where: { key: settingKey(tenantId) }, update: { value: s as any }, create: { key: settingKey(tenantId), value: s as any } });
    const on = Object.entries(s.events).filter(([, e]) => e.enabled).map(([c]) => c);
    await this.auditService?.log({
      tenantId, module: 'Administration', subModule: 'SMS Settings', action: 'UPDATE', recordId: settingKey(tenantId),
      recordLabel: `SMS ${s.enabled ? 'ON' : 'OFF'} (${s.provider}${s.apiKeyEnc !== before.apiKeyEnc ? ', API key changed' : ''}); messages on: ${on.join(', ') || 'none'}; monthly limit ${s.monthlyLimit || 'none'}`,
      performedBy: user?.name || user?.email,
    } as any);
    return this.getSettingsView(tenantId);
  }

  // ============================================================
  // Providers
  // ============================================================
  private async deliver(s: SmsSettings, phone: string, templateId: string, vars: string[]): Promise<{ ok: boolean; messageId?: string; error?: string }> {
    const apiKey = decryptSecret(s.apiKeyEnc);
    if (!apiKey) return { ok: false, error: 'SMS API key is missing.' };
    const clean = vars.map((v) => String(v ?? '').replace(/[|\n\r]+/g, ' ').trim().slice(0, 30));
    try {
      if (s.provider === 'FAST2SMS') {
        const base = (process.env.SMS_FAST2SMS_BASE || 'https://www.fast2sms.com/dev').replace(/\/+$/, '');
        const res = await fetch(`${base}/bulkV2`, {
          method: 'POST',
          headers: { authorization: apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ route: 'dlt', sender_id: s.senderId, message: templateId, variables_values: clean.join('|'), numbers: phone, flash: '0', ...(s.dltEntityId ? { entity_id: s.dltEntityId } : {}) }),
          signal: AbortSignal.timeout(15000),
        });
        const j: any = await res.json().catch(() => ({}));
        if (res.ok && j?.return === true) return { ok: true, messageId: String(j.request_id || '') };
        return { ok: false, error: Array.isArray(j?.message) ? j.message.join(' ') : String(j?.message || `Fast2SMS error ${res.status}`) };
      }
      // MSG91 Flow API: variables are var1, var2, ... in the order of the template.
      const base = (process.env.SMS_MSG91_BASE || 'https://control.msg91.com/api/v5').replace(/\/+$/, '');
      const recipient: Record<string, string> = { mobiles: `91${phone}` };
      clean.forEach((v, i) => { recipient[`var${i + 1}`] = v; });
      const res = await fetch(`${base}/flow`, {
        method: 'POST',
        headers: { authkey: apiKey, 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ template_id: templateId, short_url: '0', recipients: [recipient] }),
        signal: AbortSignal.timeout(15000),
      });
      const j: any = await res.json().catch(() => ({}));
      if (res.ok && String(j?.type || '').toLowerCase() === 'success') return { ok: true, messageId: String(j.message || j.request_id || '') };
      return { ok: false, error: String(j?.message || `MSG91 error ${res.status}`) };
    } catch (e: any) {
      return { ok: false, error: e?.name === 'TimeoutError' ? 'SMS provider timed out.' : `Could not reach the SMS provider: ${e?.message || e}` };
    }
  }

  // ============================================================
  // Sending
  // ============================================================
  async usedThisMonth(tenantId: string) {
    const now = new Date(Date.now() + 330 * 60000);
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 330 * 60000);
    return this.prisma.smsLog.count({ where: { tenantId, createdAt: { gte: monthStart }, status: { in: ['SENT', 'DELIVERED'] }, isTest: false } });
  }

  /**
   * Sends one event to many people. vars may be a fixed list or a function per recipient.
   * Returns counts; never throws.
   */
  async sendEvent(tenantId: string, event: Exclude<SmsEventCode, 'TEST'>, recipients: SmsRecipient[], vars: string[] | ((r: SmsRecipient) => string[]), opts: { dedupeToday?: boolean } = {}) {
    const result = { sent: 0, failed: 0, skipped: 0 };
    try {
      const s = await this.loadSettings(tenantId);
      const ev = s.events[event];
      if (!s.enabled || !ev?.enabled || !ev.templateId) return { ...result, skipped: recipients.length, reason: 'SMS off for this message' };
      const seen = new Set<string>();
      let used = s.monthlyLimit ? await this.usedThisMonth(tenantId) : 0;
      let todayPhones: Set<string> | null = null;
      if (opts.dedupeToday) {
        const now = new Date(Date.now() + 330 * 60000);
        const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 330 * 60000);
        const rows = await this.prisma.smsLog.findMany({ where: { tenantId, event, createdAt: { gte: dayStart }, status: { in: ['SENT', 'DELIVERED'] } }, select: { phone: true } });
        todayPhones = new Set(rows.map((r) => r.phone));
      }
      for (const r of recipients) {
        const phone = normalizeIndianMobile(r.phone);
        const values = typeof vars === 'function' ? vars(r) : vars;
        if (!phone) {
          result.skipped++;
          await this.prisma.smsLog.create({ data: { tenantId, event, provider: s.provider, phone: String(r.phone || '').slice(0, 20) || '—', recipientName: r.name || null, templateId: ev.templateId, variables: values, status: 'SKIPPED', error: r.phone ? 'Not a valid Indian mobile number' : 'No mobile number on record' } });
          continue;
        }
        if (seen.has(phone) || todayPhones?.has(phone)) { result.skipped++; continue; }
        seen.add(phone);
        if (s.monthlyLimit && used >= s.monthlyLimit) {
          result.skipped++;
          await this.prisma.smsLog.create({ data: { tenantId, event, provider: s.provider, phone, recipientName: r.name || null, templateId: ev.templateId, variables: values, status: 'SKIPPED', error: `Monthly limit of ${s.monthlyLimit} reached` } });
          continue;
        }
        const out = await this.deliver(s, phone, ev.templateId, values);
        await this.prisma.smsLog.create({ data: { tenantId, event, provider: s.provider, phone, recipientName: r.name || null, templateId: ev.templateId, variables: values, status: out.ok ? 'SENT' : 'FAILED', providerMessageId: out.messageId || null, error: out.error || null } });
        if (out.ok) { result.sent++; used++; } else result.failed++;
      }
    } catch (e: any) {
      this.logger.warn(`SMS ${event} for ${tenantId} stopped: ${e?.message || e}`);
    }
    return result;
  }

  /** Fire-and-forget helper for request handlers: the user's action never waits for or fails on SMS. */
  sendLater(tenantId: string, event: Exclude<SmsEventCode, 'TEST'>, recipients: SmsRecipient[], vars: string[] | ((r: SmsRecipient) => string[]), opts?: { dedupeToday?: boolean }) {
    setTimeout(() => { void this.sendEvent(tenantId, event, recipients, vars, opts); }, 0);
  }

  async sendTest(tenantId: string, dto: any, user: any) {
    const s = await this.loadSettings(tenantId);
    const phone = normalizeIndianMobile(dto?.phone);
    if (!phone) throw new BadRequestException('Enter a valid 10-digit Indian mobile number.');
    const code = String(dto?.event || '').toUpperCase();
    const def = SMS_EVENTS[code as keyof typeof SMS_EVENTS];
    if (!def) throw new BadRequestException('Choose which message to test.');
    const templateId = String(dto?.templateId || s.events[code]?.templateId || '').trim();
    if (!templateId) throw new BadRequestException('Enter the DLT template ID for this message first.');
    if (!s.apiKeyEnc) throw new BadRequestException('Save the SMS API key first.');
    if (!s.senderId) throw new BadRequestException('Save the Sender ID first.');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
    const samples: Record<string, string> = { 'Student name': 'Ravi', 'Date': formatDateDDMMYYYY(new Date()), 'College name': (tenant?.name || 'College').slice(0, 30), 'Invoice number': 'INV-0001', 'Amount': '1000', 'Due date': formatDateDDMMYYYY(new Date()), 'Receipt number': 'RCP-0001', 'Exam name': 'Mid Term', 'Start date': formatDateDDMMYYYY(new Date()), 'Name': 'Ravi', 'Approved/Rejected': 'approved', 'From date': formatDateDDMMYYYY(new Date()), 'Announcement title': 'Test message' };
    const vars = def.variables.map((v) => samples[v] || 'Test');
    const out = await this.deliver(s, phone, templateId, vars);
    await this.prisma.smsLog.create({ data: { tenantId, event: code, provider: s.provider, phone, recipientName: user?.name || 'Test', templateId, variables: vars, status: out.ok ? 'SENT' : 'FAILED', providerMessageId: out.messageId || null, error: out.error || null, isTest: true } });
    if (!out.ok) throw new BadRequestException(`The SMS provider said: ${out.error}`);
    return { ok: true, message: `Test SMS sent to ${maskPhone(phone)}.` };
  }

  // ============================================================
  // Log
  // ============================================================
  async logs(tenantId: string, q: any = {}) {
    const where: any = { tenantId };
    if (q.event) where.event = String(q.event).toUpperCase();
    if (q.status) where.status = String(q.status).toUpperCase();
    const parse = (v: any, end = false) => {
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v || ''));
      if (!m) return null;
      const d = new Date(`${m[3]}-${m[2]}-${m[1]}T${end ? '23:59:59.999' : '00:00:00.000'}+05:30`);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const from = parse(q.from); const to = parse(q.to, true);
    if (from || to) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    const rows = await this.prisma.smsLog.findMany({ where, orderBy: { createdAt: 'desc' }, take: Math.min(Number(q.limit) || 500, 2000) });
    return {
      usedThisMonth: await this.usedThisMonth(tenantId),
      monthlyLimit: (await this.loadSettings(tenantId)).monthlyLimit,
      rows: rows.map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        date: formatDateDDMMYYYY(r.createdAt),
        time: new Date(r.createdAt).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }),
        event: r.event,
        eventLabel: r.event === 'TEST' ? 'Test' : SMS_EVENTS[r.event as keyof typeof SMS_EVENTS]?.label || r.event,
        phone: normalizeIndianMobile(r.phone) ? maskPhone(r.phone) : r.phone,
        recipientName: r.recipientName,
        status: r.status,
        error: r.error,
        provider: r.provider,
        isTest: r.isTest,
      })),
    };
  }

  // ============================================================
  // Recipient lookups used by the event hooks
  // ============================================================
  /** Parent numbers (student profile + linked parent accounts) for some students. */
  async parentRecipients(tenantId: string, studentIds: string[]) {
    if (!studentIds.length) return [];
    const [students, parents] = await Promise.all([
      this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: studentIds } }, select: { id: true, firstName: true, parentName: true, parentPhone: true } }),
      this.prisma.parentProfile.findMany({ where: { tenantId, studentId: { in: studentIds } }, select: { studentId: true, phone: true, fatherName: true } }),
    ]);
    const out: Array<SmsRecipient & { studentId: string; studentName: string }> = [];
    for (const s of students) {
      if (s.parentPhone) out.push({ phone: s.parentPhone, name: s.parentName || `Parent of ${s.firstName}`, studentId: s.id, studentName: s.firstName });
      for (const p of parents.filter((x) => x.studentId === s.id)) out.push({ phone: p.phone, name: p.fatherName || `Parent of ${s.firstName}`, studentId: s.id, studentName: s.firstName });
      if (!s.parentPhone && !parents.some((x) => x.studentId === s.id)) out.push({ phone: null, name: `Parent of ${s.firstName}`, studentId: s.id, studentName: s.firstName });
    }
    return out;
  }

  /** Student and parent numbers for some students. */
  async studentAndParentRecipients(tenantId: string, studentIds: string[]) {
    if (!studentIds.length) return [];
    const students = await this.prisma.studentProfile.findMany({ where: { tenantId, id: { in: studentIds } }, select: { id: true, firstName: true, phone: true } });
    const mine = students.map((s) => ({ phone: s.phone, name: s.firstName, studentId: s.id, studentName: s.firstName }));
    return [...mine, ...(await this.parentRecipients(tenantId, studentIds))];
  }

  async isEventOn(tenantId: string, event: Exclude<SmsEventCode, 'TEST'>) {
    const s = await this.loadSettings(tenantId);
    return Boolean(s.enabled && s.events[event]?.enabled && s.events[event]?.templateId);
  }
}
