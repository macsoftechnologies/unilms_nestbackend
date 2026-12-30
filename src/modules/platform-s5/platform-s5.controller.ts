import { BadRequestException, Body, Controller, Get, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { assertPasswordStrength } from '../auth/auth.service';
import { MailerService } from './mailer.service';
import { ScheduledJobsService } from './scheduled-jobs.service';

@ApiTags('Platform S5 (Password Reset, Mail Settings & Scheduled Jobs)')
@Controller()
export class PlatformS5Controller {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly jobs: ScheduledJobsService,
  ) {}

  // ==========================================
  // FORGOT / RESET PASSWORD (PUBLIC)
  // ==========================================
  @Public()
  @Post('auth/forgot-password')
  async forgotPassword(@Body() dto: { email: string; tenantCode?: string; userType?: string }, @Req() req: Request) {
    const email = String(dto?.email || '').trim().toLowerCase();
    const tenantCode = String(dto?.tenantCode || '').trim().toUpperCase();
    const isSuperAdminReq = String(dto?.userType || '').toLowerCase() === 'superadmin';
    const genericReply = {
      message: 'If an account with that email exists, a password reset link has been sent.',
    };
    if (!email) return genericReply;

    let accountId: string | null = null;
    let accountName = '';
    if (isSuperAdminReq || !tenantCode) {
      const sa = await this.prisma.superAdmin.findUnique({ where: { email } });
      if (sa) {
        accountId = sa.id;
        accountName = sa.name;
      }
    }
    if (!accountId && !isSuperAdminReq) {
      let tenantId: string | undefined;
      if (tenantCode) {
        const tenant = await this.prisma.tenant.findFirst({ where: { code: tenantCode, deletedAt: null }, select: { id: true } });
        if (!tenant) return genericReply;
        tenantId = tenant.id;
      }
      const user = await this.prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' }, ...(tenantId ? { tenantId } : {}) },
      });
      if (user) {
        accountId = user.id;
        accountName = user.name;
      }
    }
    if (!accountId) return genericReply;

    const oneHourAgo = new Date(Date.now() - 3600000);
    const recentCount = await this.prisma.passwordResetToken.count({
      where: { userId: accountId, createdAt: { gte: oneHourAgo } },
    });
    if (recentCount >= 3) {
      return genericReply;
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    await this.prisma.passwordResetToken.create({
      data: {
        userId: accountId,
        tokenHash,
        expiresAt,
        requestIp: req.ip || null,
      },
    });

    const frontendBase = process.env.FRONTEND_URL || '';
    const resetUrl = `${frontendBase}/unilms/reset-password?token=${rawToken}`;
    await this.mailer.sendMail({
      to: email,
      subject: 'UniLMS Password Reset Request',
      html: `<p>Hello ${accountName || ''},</p><p>Use the link below to reset your password (valid for 30 minutes, single use):</p><p><a href="${resetUrl}">${resetUrl}</a></p>`,
    });

    return genericReply;
  }

  @Public()
  @Post('auth/reset-password')
  async resetPassword(@Body() dto: { token: string; newPassword: string }) {
    const rawToken = String(dto?.token || '').trim();
    const newPassword = String(dto?.newPassword || '');
    if (!rawToken) {
      throw new BadRequestException('Reset token is required.');
    }
    assertPasswordStrength(newPassword);

    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const row = await this.prisma.passwordResetToken.findFirst({
      where: { tokenHash },
      orderBy: { createdAt: 'desc' },
    });

    if (!row || row.usedAt || row.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('This password reset link is invalid or has expired.');
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    const [user, sa] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: row.userId }, select: { id: true } }),
      this.prisma.superAdmin.findUnique({ where: { id: row.userId }, select: { id: true } }),
    ]);

    const ops: any[] = [
      this.prisma.passwordResetToken.update({
        where: { id: row.id },
        data: { usedAt: new Date() },
      }),
    ];
    if (user) {
      ops.push(this.prisma.user.update({ where: { id: row.userId }, data: { passwordHash } }));
    } else if (sa) {
      ops.push(this.prisma.superAdmin.update({ where: { id: row.userId }, data: { passwordHash } }));
    }
    await this.prisma.$transaction(ops);

    return { message: 'Password has been reset. Please log in with your new password.' };
  }

  // ==========================================
  // MAIL SETTINGS (SUPER ADMIN)
  // ==========================================
  @Get('platform/mail-settings')
  @Roles('SUPER_ADMIN')
  async getMailSettings() {
    return this.mailer.getSettings(false);
  }

  @Put('platform/mail-settings')
  @Roles('SUPER_ADMIN')
  async saveMailSettings(@Body() dto: any) {
    return this.mailer.saveSettings(dto);
  }

  @Post('platform/mail-settings/test')
  @Roles('SUPER_ADMIN')
  async testMailSettings(@Body() dto: { to: string }) {
    return this.mailer.sendTestMail(dto?.to);
  }

  // ==========================================
  // SCHEDULED JOBS (SUPER ADMIN / CAMPUS ADMIN)
  // ==========================================
  @Get('platform/jobs')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  async listJobs(@CurrentUser() user: any) {
    const role = String(user?.role || '').toUpperCase();
    if (role === 'SUPER_ADMIN') return this.jobs.listJobRuns();
    if (!user?.tenantId) throw new BadRequestException('Institution context is required.');
    return this.jobs.listJobRuns(user.tenantId);
  }

  @Post('platform/jobs/run')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN')
  async runJob(@Body() dto: { jobName: string }, @CurrentUser() user: any) {
    const role = String(user?.role || '').toUpperCase();
    // A college admin's manual run must never touch other colleges.
    const onlyTenantId = role === 'SUPER_ADMIN' ? undefined : user?.tenantId;
    if (role !== 'SUPER_ADMIN' && !onlyTenantId) {
      throw new BadRequestException('Institution context is required to run a job.');
    }
    return this.jobs.triggerJob(String(dto?.jobName || 'LATE_FEES').toUpperCase(), onlyTenantId);
  }
}
