import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { SmsService } from '../sms/sms.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { AuditService } from '../../common/audit/audit.service';

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly auditService?: AuditService,
    @Optional() private readonly sms?: SmsService,
  ) {}

  /** Version 1.1: "Also send SMS" on an announcement. Runs after the in-app broadcast is saved; never blocks it. */
  private smsBroadcast(tenantId: string, audience: string, data: any, title: string) {
    if (!this.sms) return;
    const sms = this.sms;
    setTimeout(async () => {
      try {
        if (!(await sms.isEventOn(tenantId, 'BROADCAST'))) return;
        const active = { in: ['Active', 'active', 'ACTIVE'] };
        let recipients: Array<{ phone?: string | null; name?: string | null }> = [];
        if (audience === 'STAFF') {
          recipients = (await this.prisma.staffProfile.findMany({ where: { tenantId, status: active }, select: { phone: true, firstName: true } })).map((r) => ({ phone: r.phone, name: r.firstName }));
        } else if (audience === 'PARENTS') {
          const studentIds = (await this.prisma.studentProfile.findMany({ where: { tenantId, status: active }, select: { id: true } })).map((s) => s.id);
          recipients = await sms.parentRecipients(tenantId, studentIds);
        } else {
          const where: any = { tenantId, status: active };
          if (audience === 'SECTION') where.sectionId = String(data?.sectionId || '');
          if (audience === 'COHORT') where.cohortId = String(data?.cohortId || '');
          recipients = (await this.prisma.studentProfile.findMany({ where, select: { phone: true, firstName: true } })).map((r) => ({ phone: r.phone, name: r.firstName }));
        }
        const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true } });
        await sms.sendEvent(tenantId, 'BROADCAST', recipients, [String(title).slice(0, 30), tenant?.name || 'College']);
      } catch { /* logged inside SmsService */ }
    }, 0);
  }

  async findNotifications(tenantId: string, userId?: string, unreadOnly = false) {
    if (!userId) return [];
    const cacheKey = `notif:${tenantId}:${userId}:${unreadOnly ? 'unread' : 'all'}`;
    const cached = await this.redis.get<any>(cacheKey);
    if (cached) {
      return cached;
    }

    const where: any = { tenantId, userId };
    if (unreadOnly) where.isRead = false;

    const notifs = await this.prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 30,
    });

    await this.redis.set(cacheKey, notifs, 60);
    return notifs;
  }

  async findBroadcasts(tenantId: string) {
    return this.prisma.notificationBroadcast.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async markAllRead(tenantId: string, userId?: string) {
    if (!userId) return { success: true };
    await this.prisma.notification.updateMany({
      where: { tenantId, userId, isRead: false },
      data: { isRead: true },
    });

    await this.redis.delByPattern(`notif:${tenantId}:${userId}:*`);
    return { success: true };
  }

  async markAsRead(tenantId: string, id: string, userId?: string) {
    const notif = await this.prisma.notification.findFirst({
      where: { id, tenantId },
    });
    if (!notif) throw new NotFoundException('Notification not found.');
    if (!userId || notif.userId !== userId) {
      throw new ForbiddenException('You can only mark your own notifications as read.');
    }

    const updated = await this.prisma.notification.update({
      where: { id },
      data: { isRead: true },
    });

    await this.redis.delByPattern(`notif:${tenantId}:${userId}:*`);
    return updated;
  }

  async createNotification(tenantId: string, data: any, actor?: any) {
    const title = String(data?.title || '').trim();
    const message = String(data?.message || '').trim();
    if (!title || !message) {
      throw new BadRequestException('Title and message are required.');
    }

    const actorBaseRole = String(actor?.baseRole || actor?.role || '')
      .toUpperCase()
      .replace(/-/g, '_');
    const actorPermissions: string[] = Array.isArray(actor?.permissions) ? actor.permissions : [];
    const hasCorrSend =
      actorBaseRole === 'CAMPUS_ADMIN' ||
      actorBaseRole === 'SUPER_ADMIN' ||
      Boolean(actor?.isOrgAdmin) ||
      actorPermissions.includes('corr_send');

    const audience = data?.audience ? String(data.audience).toUpperCase() : null;

    if (actorBaseRole === 'FACULTY' && !hasCorrSend) {
      if (!audience || (audience !== 'SECTION' && audience !== 'COHORT')) {
        throw new ForbiddenException(
          'Faculty members can only send in-app announcements to sections or cohorts they teach.',
        );
      }
      const staff = actor?.id
        ? await this.prisma.staffProfile.findFirst({
            where: { tenantId, userId: actor.id },
            select: { id: true },
          })
        : null;
      const allocs = staff
        ? await this.prisma.facultySubjectAllocation.findMany({
            where: { tenantId, staffId: staff.id },
            select: { sectionId: true, section: { select: { cohortId: true } } },
          })
        : [];
      const taughtSectionIds = new Set(allocs.map((a) => a.sectionId).filter(Boolean));
      const taughtCohortIds = new Set(allocs.map((a) => a.section?.cohortId).filter(Boolean));

      if (audience === 'SECTION' && !taughtSectionIds.has(String(data?.sectionId || ''))) {
        throw new ForbiddenException('You can only send announcements to sections you teach.');
      }
      if (audience === 'COHORT' && !taughtCohortIds.has(String(data?.cohortId || ''))) {
        throw new ForbiddenException('You can only send announcements to cohorts you teach.');
      }
    }

    if (audience) {
      let rows: Array<{ userId: string | null }> = [];
      let targetLabel = audience;
      if (audience === 'ALL_STUDENTS') {
        rows = await this.prisma.studentProfile.findMany({
          where: { tenantId, userId: { not: null }, status: { in: ['Active', 'active'] } },
          select: { userId: true },
        });
        targetLabel = 'All Students';
      } else if (audience === 'SECTION') {
        if (!data?.sectionId) throw new BadRequestException('sectionId is required for SECTION audience.');
        const sec = await this.prisma.section.findFirst({
          where: { id: String(data.sectionId), tenantId },
          select: { name: true },
        });
        targetLabel = sec ? `Section: ${sec.name}` : 'Section';
        rows = await this.prisma.studentProfile.findMany({
          where: { tenantId, sectionId: String(data.sectionId), userId: { not: null }, status: { in: ['Active', 'active'] } },
          select: { userId: true },
        });
      } else if (audience === 'COHORT') {
        if (!data?.cohortId) throw new BadRequestException('cohortId is required for COHORT audience.');
        const coh = await this.prisma.cohort.findFirst({
          where: { id: String(data.cohortId), tenantId },
          select: { name: true },
        });
        targetLabel = coh ? `Cohort: ${coh.name}` : 'Cohort';
        rows = await this.prisma.studentProfile.findMany({
          where: { tenantId, cohortId: String(data.cohortId), userId: { not: null }, status: { in: ['Active', 'active'] } },
          select: { userId: true },
        });
      } else if (audience === 'STAFF') {
        rows = await this.prisma.staffProfile.findMany({
          where: { tenantId, userId: { not: null }, status: { in: ['Active', 'active'] } },
          select: { userId: true },
        });
        targetLabel = 'All Staff & Faculty';
      } else if (audience === 'PARENTS') {
        rows = await this.prisma.parentProfile.findMany({
          where: { tenantId, userId: { not: null } },
          select: { userId: true },
        });
        targetLabel = 'All Parents & Guardians';
      } else {
        throw new BadRequestException(`Unsupported audience "${data.audience}".`);
      }

      const uniqueUserIds = Array.from(new Set(rows.map((r) => r.userId).filter((id): id is string => Boolean(id))));
      const senderName = actor?.name || actor?.email || 'Administration';

      const broadcast = await this.prisma.$transaction(async (tx) => {
        const b = await tx.notificationBroadcast.create({
          data: {
            tenantId,
            title,
            message,
            audience,
            targetLabel,
            senderUserId: actor?.id || null,
            senderName,
            sentCount: uniqueUserIds.length,
          },
        });
        if (uniqueUserIds.length > 0) {
          await tx.notification.createMany({
            data: uniqueUserIds.map((uid) => ({
              tenantId,
              userId: uid,
              broadcastId: b.id,
              title,
              message,
              type: data.type || 'info',
              isRead: false,
            })),
          });
        }
        return b;
      });

      await this.auditService?.log({
        tenantId,
        module: 'Correspondence',
        subModule: 'In-App Broadcast',
        action: 'CREATE',
        recordId: broadcast.id,
        recordLabel: `${senderName} -> ${targetLabel} (${uniqueUserIds.length} recipients): ${title}`,
        newValue: `${uniqueUserIds.length} sent`,
        performedBy: senderName,
      });

      await this.redis.delByPattern(`notif:${tenantId}:*`);
      const wantSms = data?.sendSms === true || String(data?.sendSms) === 'true';
      if (wantSms) this.smsBroadcast(tenantId, audience, data, title);
      return { broadcastId: broadcast.id, sentCount: uniqueUserIds.length, audience, targetLabel, smsRequested: wantSms };
    }

    if (!data?.userId) {
      throw new BadRequestException('userId or audience is required.');
    }

    const targetUser = await this.prisma.user.findFirst({
      where: { id: String(data.userId), tenantId },
      select: { id: true },
    });
    if (!targetUser) {
      throw new ForbiddenException('Target user does not belong to this institution.');
    }

    const created = await this.prisma.notification.create({
      data: {
        tenantId,
        userId: targetUser.id,
        title,
        message,
        type: data.type || 'info',
        isRead: false,
      },
    });

    await this.redis.delByPattern(`notif:${tenantId}:${targetUser.id}:*`);
    return created;
  }
}
