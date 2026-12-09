import { Module } from '@nestjs/common';
import { FrontOfficeService } from './front-office.service';
import { FrontOfficeController } from './front-office.controller';

@Module({
  controllers: [FrontOfficeController],
  providers: [FrontOfficeService],
  exports: [FrontOfficeService],
})
export class FrontOfficeModule {}

