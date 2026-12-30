import { Module } from '@nestjs/common';
import { FinanceService } from './finance.service';
import { FinanceController } from './finance.controller';
import { AccountsService } from './accounts.service';
import { AccountsController } from './accounts.controller';
import { TallyService } from './tally.service';
import { TallyController } from './tally.controller';

@Module({
  controllers: [FinanceController, AccountsController, TallyController],
  providers: [FinanceService, AccountsService, TallyService],
  exports: [FinanceService, AccountsService, TallyService],
})
export class FinanceModule {}
