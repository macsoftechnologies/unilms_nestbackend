import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async findNotifications(tenantId: string, userId?: string, unreadOnly = false) {
    const cacheKey = `notif:${tenantId}:${userId || 'all'}:${unreadOnly ? 'unread' : 'all'}`;
    const cached = await this.redis.get<any>(cacheKey);
    if (cached) {
      return cached;
    }

    const where: any = { tenantId };
    if (userId) where.userId = userId;
    if (unreadOnly) where.isRead = false;

    const notifs = await this.prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 30,
    });

    await this.redis.set(cacheKey, notifs, 60); // 60s cache
    return notifs;
  }

  async markAllRead(tenantId: string, userId?: string) {
    const where: any = { tenantId, isRead: false };
    if (userId) where.userId = userId;

    await this.prisma.notification.updateMany({
      where,
      data: { isRead: true },
    });

    await this.redis.delByPattern(`notif:${tenantId}:*`);
    return { success: true };
  }

  async markAsRead(tenantId: string, id: string) {
    const notif = await this.prisma.notification.findFirst({
      where: { id, tenantId },
    });
    if (!notif) throw new NotFoundException('Notification not found.');

    const updated = await this.prisma.notification.update({
      where: { id },
      data: { isRead: true },
    });

    // Invalidate notification caches for user / tenant
    await this.redis.delByPattern(`notif:${tenantId}:${notif.userId || '*'}:*`);
    return updated;
  }

  async createNotification(tenantId: string, data: any) {
    const title = String(data?.title || '').trim();
    const message = String(data?.message || '').trim();
    if (!title || !message) {
      throw new BadRequestException('Title and message are required.');
    }

    const audience = data?.audience ? String(data.audience).toUpperCase() : null;
    if (audience) {
      let rows: Array<{ userId: string | null }> = [];
      if (audience === 'ALL_STUDENTS') {
        rows = await this.prisma.studentProfile.findMany({
          where: { tenantId, userId: { not: null }, status: { in: ['Active', 'active'] } },
          select: { userId: true },
        });
      } else if (audience === 'SECTION') {
        if (!data?.sectionId) throw new BadRequestException('sectionId is required for SECTION audience.');
        rows = await this.prisma.studentProfile.findMany({
          where: { tenantId, sectionId: String(data.sectionId), userId: { not: null }, status: { in: ['Active', 'active'] } },
          select: { userId: true },
        });
      } else if (audience === 'COHORT') {
        if (!data?.cohortId) throw new BadRequestException('cohortId is required for COHORT audience.');
        rows = await this.prisma.studentProfile.findMany({
          where: { tenantId, cohortId: String(data.cohortId), userId: { not: null }, status: { in: ['Active', 'active'] } },
          select: { userId: true },
        });
      } else if (audience === 'STAFF') {
        rows = await this.prisma.staffProfile.findMany({
          where: { tenantId, userId: { not: null }, status: { in: ['Active', 'active'] } },
          select: { userId: true },
        });
      } else if (audience === 'PARENTS') {
        rows = await this.prisma.parentProfile.findMany({
          where: { tenantId, userId: { not: null } },
          select: { userId: true },
        });
      } else {
        throw new BadRequestException(`Unsupported audience "${data.audience}".`);
      }

      const uniqueUserIds = Array.from(new Set(rows.map((r) => r.userId).filter((id): id is string => Boolean(id))));
      if (uniqueUserIds.length > 0) {
        await this.prisma.notification.createMany({
          data: uniqueUserIds.map((uid) => ({
            tenantId,
            userId: uid,
            title,
            message,
            type: data.type || 'info',
            isRead: false,
          })),
        });
      }
      await this.redis.delByPattern(`notif:${tenantId}:*`);
      return { sentCount: uniqueUserIds.length, audience };
    }

    if (!data?.userId) {
      throw new BadRequestException('userId or audience is required.');
    }

    const created = await this.prisma.notification.create({
      data: {
        tenantId,
        userId: data.userId,
        title,
        message,
        type: data.type || 'info',
        isRead: false,
      },
    });

    // Invalidate notification caches
    await this.redis.delByPattern(`notif:${tenantId}:${data.userId || '*'}:*`);
    return created;
  }
}
