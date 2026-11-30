import { Global, Module } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionMonitorService } from './subscription-monitor.service';

@Global()
@Module({
  providers: [SubscriptionMonitorService, PrismaService],
  exports: [SubscriptionMonitorService],
})
export class SubscriptionModule {}
