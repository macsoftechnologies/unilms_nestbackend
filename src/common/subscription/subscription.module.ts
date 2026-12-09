import { Global, Module } from '@nestjs/common';
import { SubscriptionMonitorService } from './subscription-monitor.service';

@Global()
@Module({
  providers: [SubscriptionMonitorService],
  exports: [SubscriptionMonitorService],
})
export class SubscriptionModule {}
