import { Module } from '@nestjs/common';
import { FacultyProjectsController, ProjectsAdminController, StudentProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

@Module({
  controllers: [ProjectsAdminController, FacultyProjectsController, StudentProjectsController],
  providers: [ProjectsService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
