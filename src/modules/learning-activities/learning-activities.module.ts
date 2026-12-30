import { Module } from '@nestjs/common';
import { AssessmentActivitiesController, FacultyGroupsController, StudentActivitiesController } from './learning-activities.controller';
import { LearningActivitiesService } from './learning-activities.service';

@Module({
  controllers: [FacultyGroupsController, AssessmentActivitiesController, StudentActivitiesController],
  providers: [LearningActivitiesService],
  exports: [LearningActivitiesService],
})
export class LearningActivitiesModule {}
