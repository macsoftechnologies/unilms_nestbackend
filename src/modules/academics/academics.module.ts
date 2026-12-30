import { Module } from '@nestjs/common';
import { AcademicsService } from './academics.service';
import { AcademicsController } from './academics.controller';
import { TimetableGeneratorService } from './timetable-generator.service';
import { TimetableGeneratorController } from './timetable-generator.controller';
import { ElectivesService } from './electives.service';
import { ElectivesController } from './electives.controller';
import { LearningActivitiesModule } from '../learning-activities/learning-activities.module';

@Module({
  imports: [LearningActivitiesModule],
  controllers: [AcademicsController, TimetableGeneratorController, ElectivesController],
  providers: [AcademicsService, TimetableGeneratorService, ElectivesService],
  exports: [AcademicsService, TimetableGeneratorService, ElectivesService],
})
export class AcademicsModule { }

