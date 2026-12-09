import { Module } from '@nestjs/common';
import { LmsController } from './lms.controller';
import { LmsService } from './lms.service';
import { StudioController } from './studio.controller';
import { StudioService } from './studio.service';

@Module({
  controllers: [LmsController, StudioController],
  providers: [LmsService, StudioService],
  exports: [LmsService],
})
export class LmsModule {}
