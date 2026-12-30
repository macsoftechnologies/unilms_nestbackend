import { Module } from '@nestjs/common';
import { ObeService } from './obe.service';
import { ObeController } from './obe.controller';
import { ObeS5Service } from './obe-s5.service';
import { ObeS5Controller } from './obe-s5.controller';

@Module({
  controllers: [ObeController, ObeS5Controller],
  providers: [ObeService, ObeS5Service],
  exports: [ObeService, ObeS5Service],
})
export class ObeModule {}
