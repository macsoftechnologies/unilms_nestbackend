import { Module } from '@nestjs/common';
import { FacultyTeachingController, TeachingMethodsController } from './teaching-methods.controller';
import { TeachingMethodsService } from './teaching-methods.service';

@Module({
  controllers: [TeachingMethodsController, FacultyTeachingController],
  providers: [TeachingMethodsService],
  exports: [TeachingMethodsService],
})
export class TeachingMethodsModule {}
