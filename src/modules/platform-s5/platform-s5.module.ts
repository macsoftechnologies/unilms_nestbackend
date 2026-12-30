import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { MailerService } from './mailer.service';
import { ScheduledJobsService } from './scheduled-jobs.service';
import { PlatformS5Controller } from './platform-s5.controller';

@Module({
  imports: [FinanceModule],
  controllers: [PlatformS5Controller],
  providers: [MailerService, ScheduledJobsService],
  exports: [MailerService, ScheduledJobsService],
})
export class PlatformS5Module {}
