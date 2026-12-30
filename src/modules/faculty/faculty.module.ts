import { Module } from '@nestjs/common';
import { FacultyController } from './faculty.controller';
import { FacultyService } from './faculty.service';
import { TeachingMethodsModule } from '../teaching-methods/teaching-methods.module';

@Module({
  imports: [TeachingMethodsModule],
  controllers: [FacultyController],
  providers: [FacultyService],
  exports: [FacultyService],
})
export class FacultyModule {}

