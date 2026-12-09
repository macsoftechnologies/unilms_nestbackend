import { Module } from '@nestjs/common';
import { FinanceService } from './finance.service';
import { FinanceController } from './finance.controller';
import { AccountsService } from './accounts.service';
import { AccountsController } from './accounts.controller';

@Module({
  controllers: [FinanceController, AccountsController],
  providers: [FinanceService, AccountsService],
  exports: [FinanceService, AccountsService],
})
export class FinanceModule {}
