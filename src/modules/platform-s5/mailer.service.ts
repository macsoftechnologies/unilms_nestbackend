import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../prisma/prisma.service';

const SMTP_KEY = 'platform_smtp_settings';

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);

  constructor(private readonly prisma: PrismaService) {}

  private getEncKey(): Buffer {
    const secret = process.env.JWT_SECRET || 'unilms-default-smtp-key';
    return crypto.createHash('sha256').update(secret).digest();
  }

  private encrypt(text: string): string {
    if (!text) return '';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.getEncKey(), iv);
    const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
  }

  private decrypt(payload: string): string {
    if (!payload || !payload.includes(':')) return '';
    try {
      const [ivHex, tagHex, dataHex] = payload.split(':');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.getEncKey(), Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  async getSettings(includeSecret = false) {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: SMTP_KEY } });
    const val: any = row?.value || {};
    return {
      host: val.host || process.env.SMTP_HOST || '',
      port: Number(val.port || process.env.SMTP_PORT || 587),
      user: val.user || process.env.SMTP_USER || '',
      hasPassword: Boolean(val.encryptedPassword || process.env.SMTP_PASS),
      password: includeSecret ? (this.decrypt(val.encryptedPassword || '') || process.env.SMTP_PASS || '') : undefined,
      fromAddress: val.fromAddress || process.env.SMTP_FROM || 'noreply@unilms.edu',
      secure: Boolean(val.secure),
    };
  }

  async saveSettings(dto: any) {
    const existing = await this.prisma.platformSetting.findUnique({ where: { key: SMTP_KEY } });
    const prev: any = existing?.value || {};
    const encryptedPassword = dto.password
      ? this.encrypt(String(dto.password))
      : prev.encryptedPassword || '';

    const value = {
      host: String(dto.host || '').trim(),
      port: Number(dto.port || 587),
      user: String(dto.user || '').trim(),
      encryptedPassword,
      fromAddress: String(dto.fromAddress || 'noreply@unilms.edu').trim(),
      secure: Boolean(dto.secure),
    };

    await this.prisma.platformSetting.upsert({
      where: { key: SMTP_KEY },
      update: { value },
      create: { key: SMTP_KEY, value },
    });

    return this.getSettings(false);
  }

  async sendMail(opts: { to: string; subject: string; html: string; fromName?: string }) {
    const cfg = await this.getSettings(true);
    if (!cfg.host || !cfg.user || !cfg.password) {
      this.logger.warn(`SMTP not configured; skipping email to ${opts.to} (${opts.subject})`);
      return { sent: false, reason: 'SMTP not configured' };
    }

    const transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure || cfg.port === 465,
      auth: { user: cfg.user, pass: cfg.password },
    });

    const from = opts.fromName ? `"${opts.fromName}" <${cfg.fromAddress}>` : cfg.fromAddress;
    await transporter.sendMail({
      from,
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
    });
    return { sent: true };
  }

  async sendTestMail(to: string) {
    if (!to || !to.includes('@')) throw new BadRequestException('Valid recipient email is required.');
    const res = await this.sendMail({
      to,
      subject: 'UniLMS SMTP Test Email',
      html: '<p>Your UniLMS SMTP configuration is working correctly.</p>',
    });
    if (!res.sent) throw new BadRequestException(res.reason || 'SMTP not configured.');
    return res;
  }
}
