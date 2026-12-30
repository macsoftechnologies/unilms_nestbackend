import { Module } from '@nestjs/common';
import { ExaminationsService } from './examinations.service';
import { ExaminationsController } from './examinations.controller';
import { SeatingService } from './seating.service';
import { SeatingController } from './seating.controller';
import { ExamsS5Service } from './exams-s5.service';
import { ExamsS5Controller } from './exams-s5.controller';
import { ParentModule } from '../parent/parent.module';

@Module({
  imports: [ParentModule],
  controllers: [ExaminationsController, SeatingController, ExamsS5Controller],
  providers: [ExaminationsService, SeatingService, ExamsS5Service],
  exports: [ExaminationsService, SeatingService, ExamsS5Service],
})
export class ExaminationsModule {}
