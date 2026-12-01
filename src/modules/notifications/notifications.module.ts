import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { PlatformNotificationsController } from './platform-notifications.controller';
import { PrismaService } from '../../prisma/prisma.service';

@Module({
  controllers: [NotificationsController, PlatformNotificationsController],
  providers: [NotificationsService, PrismaService],
  exports: [NotificationsService],
})
export class NotificationsModule {}

