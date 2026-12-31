import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { OnlinePaymentsController } from './online-payments.controller';
import { OnlinePaymentsService } from './online-payments.service';

@Module({
  imports: [FinanceModule],
  controllers: [OnlinePaymentsController],
  providers: [OnlinePaymentsService],
  exports: [OnlinePaymentsService],
})
export class OnlinePaymentsModule {}
