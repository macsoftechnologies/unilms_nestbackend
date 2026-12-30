import { Module } from '@nestjs/common';
import { DataImportController } from './data-import.controller';
import { DataImportService } from './data-import.service';
import { StaffModule } from '../staff/staff.module';
import { AuditModule } from '../../common/audit/audit.module';

@Module({
  imports: [StaffModule, AuditModule],
  controllers: [DataImportController],
  providers: [DataImportService],
})
export class DataImportModule {}
