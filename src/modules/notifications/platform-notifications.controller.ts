import { Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';

/** Bell notifications for Super Admins and content creators (no college context). */
@ApiTags('Platform notifications')
@Controller('platform-notifications')
@Roles('SUPER_ADMIN', 'CREATOR')
export class PlatformNotificationsController {
  constructor(private readonly prisma: PrismaService) {}

  private recipient(user: any) {
    const role = String(user?.role || '').toUpperCase().replace(/-/g, '_');
    const id = user?.creatorId || user?.id || user?.sub;
    if (!id || (role !== 'SUPER_ADMIN' && role !== 'CREATOR') || (role === 'CREATOR' && user?.tenantId)) {
      throw new ForbiddenException('Platform notifications are for Super Admins and content creators.');
    }
    return { recipientType: role, recipientId: String(id) };
  }

  @Get()
  @ApiOperation({ summary: 'Own notifications, newest first (supports ?unread=true)' })
  async list(@CurrentUser() user: any, @Query('unread') unread?: string) {
    const where: any = this.recipient(user);
    if (unread === 'true') where.isRead = false;
    return this.prisma.platformNotification.findMany({ where, orderBy: { createdAt: 'desc' }, take: 30 });
  }

  @Patch('mark-all-read')
  @ApiOperation({ summary: 'Mark all own notifications as read' })
  async markAllRead(@CurrentUser() user: any) {
    await this.prisma.platformNotification.updateMany({ where: { ...this.recipient(user), isRead: false }, data: { isRead: true } });
    return { success: true };
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark one own notification as read' })
  async markRead(@CurrentUser() user: any, @Param('id') id: string) {
    const me = this.recipient(user);
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new NotFoundException('Notification not found.');
    const n = await this.prisma.platformNotification.findFirst({ where: { id, ...me } });
    if (!n) throw new NotFoundException('Notification not found.');
    return this.prisma.platformNotification.update({ where: { id }, data: { isRead: true } });
  }
}
