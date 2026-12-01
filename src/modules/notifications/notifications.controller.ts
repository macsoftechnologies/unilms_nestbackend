import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { NotificationsService } from './notifications.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Phase 8: In-App Smart Polling Notification Engine')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for notifications.');
    return id;
  }

  @Get()
  @ApiOperation({ summary: 'Smart Polling Endpoint: Poll own notifications (supports ?unread=true)' })
  async findNotifications(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('unread') unread?: string,
  ) {
    const isUnread = unread === 'true';
    const tenantId = this.getTenantId(tenant, user);
    return this.notificationsService.findNotifications(tenantId, user?.id, isUnread);
  }

  @Get('broadcasts')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'List correspondence broadcast history for the college' })
  async findBroadcasts(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    return this.notificationsService.findBroadcasts(tenantId);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark own notification as read' })
  async markAsRead(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.notificationsService.markAsRead(tenantId, id, user?.id);
  }

  @Patch('mark-all-read')
  @ApiOperation({ summary: 'Mark all own notifications as read' })
  async markAllRead(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.notificationsService.markAllRead(tenantId, user?.id);
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Dispatch new in-app notification or scoped broadcast' })
  async createNotification(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: any,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.notificationsService.createNotification(tenantId, dto, user);
  }
}
