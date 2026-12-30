import { Module } from '@nestjs/common';
import { PayrollController, HrDesignationsController } from './payroll.controller';
import { PayrollService } from './payroll.service';

@Module({
  controllers: [PayrollController, HrDesignationsController],
  providers: [PayrollService],
  exports: [PayrollService],
})
export class PayrollModule {}

