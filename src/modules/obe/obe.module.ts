import { Module } from '@nestjs/common';
import { ObeService } from './obe.service';
import { ObeController } from './obe.controller';

@Module({
  controllers: [ObeController],
  providers: [ObeService],
  exports: [ObeService],
})
export class ObeModule {}
