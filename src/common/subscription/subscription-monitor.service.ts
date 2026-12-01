import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { notifySuperAdmins } from '../helpers/platform-notify.helper';
import {
  DAY_MS,
  getGraceDays,
  invalidateTenantAccessCache,
} from './subscription.policy';

/** Days-before-expiry at which institution admins receive a reminder. */
export const REMINDER_THRESHOLDS = [30, 15, 7, 3, 1];

const RUN_EVERY_MS = 6 * 60 * 60 * 1000; // every 6 hours
const FIRST_RUN_DELAY_MS = 30 * 1000; // shortly after boot

/**
 * Subscription lifecycle job (runs inside the API process, no extra dependency):
 *  1. Sends in-app reminders to institution admins at 30/15/7/3/1 days before expiry.
 *  2. Notifies admins once when the subscription ends and the grace period starts.
 *  3. Marks institutions EXPIRED once the grace period is over (login/API then blocked).
 * Every step is idempotent (deduplicated by notification title), so restarts or
 * multiple API instances never send the same reminder twice.
 * Disable with SUBSCRIPTION_MONITOR_ENABLED=false.
 */
@Injectable()
export class SubscriptionMonitorService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('SubscriptionMonitor');
  private timer: ReturnType<typeof setInterval> | null = null;
  private firstRun: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  onApplicationBootstrap() {
    if (String(process.env.SUBSCRIPTION_MONITOR_ENABLED ?? 'true').toLowerCase() === 'false') {
      this.logger.log('Subscription monitor disabled via SUBSCRIPTION_MONITOR_ENABLED=false');
      return;
    }
    this.firstRun = setTimeout(() => void this.runOnce(), FIRST_RUN_DELAY_MS);
    this.timer = setInterval(() => void this.runOnce(), RUN_EVERY_MS);
    (this.firstRun as any)?.unref?.();
    (this.timer as any)?.unref?.();
  }

  onModuleDestroy() {
    if (this.firstRun) clearTimeout(this.firstRun);
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(now: Date = new Date()) {
    if (this.running) return { skipped: true };
    this.running = true;
    const summary = { checked: 0, reminders: 0, graceNotices: 0, expired: 0 };

    try {
      const graceDays = await getGraceDays(this.prisma);
      const tenants = await this.prisma.tenant.findMany({
        where: {
          deletedAt: null,
          status: 'ACTIVE',
          subscriptionEndDate: { not: null },
        },
        select: { id: true, code: true, name: true, subscriptionEndDate: true },
      });

      for (const tenant of tenants) {
        summary.checked++;
        try {
          const end = new Date(tenant.subscriptionEndDate as Date);
          const msLeft = end.getTime() - now.getTime();
          const daysLeft = Math.ceil(msLeft / DAY_MS);
          const endLabel = end.toISOString().slice(0, 10);
          const graceEnds = new Date(end.getTime() + graceDays * DAY_MS);

          if (msLeft > 0) {
            // 1. Upcoming expiry reminder: pick the tightest threshold we've crossed
            const threshold = [...REMINDER_THRESHOLDS]
              .sort((a, b) => a - b)
              .find((t) => daysLeft <= t);
            if (threshold !== undefined) {
              const title = `Subscription expires in ${threshold} day${threshold === 1 ? '' : 's'} (${endLabel})`;
              const sent = await this.notifyAdminsOnce(
                tenant.id,
                title,
                `Your UniLMS subscription for ${tenant.name} ends on ${endLabel} (${daysLeft} day${daysLeft === 1 ? '' : 's'} left). ` +
                  `Please renew before then to avoid any interruption. After expiry there is a ${graceDays}-day grace period, after which access is paused.`,
                daysLeft <= 7 ? 'warning' : 'info',
              );
              if (sent) {
                summary.reminders++;
                if (threshold <= 7) {
                  await notifySuperAdmins(this.prisma, `${tenant.name}: subscription ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`, `${tenant.name} (${tenant.code}) ends on ${endLabel}. Follow up on renewal.`, 'warning');
                }
                await this.activity(tenant.id, 'Expiry Reminder Sent', `${tenant.name} (${tenant.code}): ${title}.`, 'info');
              }
            }
          } else if (now.getTime() <= graceEnds.getTime()) {
            // 2. Ended, but still within grace period
            const graceLabel = graceEnds.toISOString().slice(0, 10);
            const title = `Subscription ended – grace period until ${graceLabel}`;
            const sent = await this.notifyAdminsOnce(
              tenant.id,
              title,
              `Your UniLMS subscription for ${tenant.name} ended on ${endLabel}. ` +
                `Access continues during the grace period until ${graceLabel}. Renew now to avoid your institution being locked.`,
              'warning',
            );
            if (sent) {
              summary.graceNotices++;
              await notifySuperAdmins(this.prisma, `${tenant.name}: in grace period`, `${tenant.name} (${tenant.code}) ended on ${endLabel}. Access stops after ${graceLabel} unless renewed.`, 'warning');
              await this.activity(tenant.id, 'Grace Period Started', `${tenant.name} (${tenant.code}) subscription ended ${endLabel}; grace until ${graceLabel}.`, 'warning');
            }
          } else {
            // 3. Grace period over -> mark EXPIRED (data is kept; renewal re-activates)
            await this.prisma.tenant.update({
              where: { id: tenant.id },
              data: { status: 'EXPIRED' },
            });
            invalidateTenantAccessCache(tenant.id);
            await this.notifyAdminsOnce(
              tenant.id,
              `Subscription expired (${endLabel})`,
              `The UniLMS subscription for ${tenant.name} has expired and access is paused. All your data is safe. Contact the platform team to renew.`,
              'danger',
            );
            await this.activity(tenant.id, 'Tenant Subscription Expired', `${tenant.name} (${tenant.code}) marked EXPIRED after ${graceDays}-day grace period (ended ${endLabel}).`, 'warning');
            await notifySuperAdmins(this.prisma, `${tenant.name}: subscription expired`, `${tenant.name} (${tenant.code}) is now expired and its access is paused.`, 'danger');
            summary.expired++;
          }
        } catch (err: any) {
          this.logger.warn(`Failed processing tenant ${tenant.code}: ${err?.message}`);
        }
      }

      if (summary.reminders || summary.graceNotices || summary.expired) {
        this.logger.log(`Run complete: ${JSON.stringify(summary)}`);
      }
      return summary;
    } catch (err: any) {
      this.logger.error(`Subscription monitor run failed: ${err?.message}`);
      return { ...summary, error: err?.message };
    } finally {
      this.running = false;
    }
  }

  /** Creates one notification per institution admin, only if this exact title was never sent. */
  private async notifyAdminsOnce(tenantId: string, title: string, message: string, type: string): Promise<boolean> {
    const already = await this.prisma.notification.findFirst({ where: { tenantId, title } });
    if (already) return false;

    const admins = await this.prisma.user.findMany({
      where: { tenantId, role: 'CAMPUS_ADMIN' },
      select: { id: true },
    });
    if (admins.length === 0) return false;

    await this.prisma.notification.createMany({
      data: admins.map((a) => ({ tenantId, userId: a.id, title, message, type })),
    });
    await this.redis?.delByPattern(`notif:${tenantId}:*`).catch(() => undefined);
    return true;
  }

  private async activity(tenantId: string, action: string, details: string, type: string) {
    await this.prisma.activityLog
      .create({ data: { tenantId, user: 'System (Subscription Monitor)', action, details, type } })
      .catch(() => undefined);
  }
}
