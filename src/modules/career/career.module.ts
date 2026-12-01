import { Module } from '@nestjs/common';
import { CareerController } from './career.controller';
import { CareerService } from './career.service';
import { PrismaService } from '../../prisma/prisma.service';
import { FilesModule } from '../files/files.module';

@Module({
  imports: [FilesModule],
  controllers: [CareerController],
  providers: [CareerService, PrismaService],
  exports: [CareerService],
})
export class CareerModule {}
