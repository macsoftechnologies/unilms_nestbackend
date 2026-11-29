import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { PrismaService } from '../../prisma/prisma.service';

@Global()
@Module({
  providers: [PrismaService, AuditService],
  exports: [AuditService],
})
export class AuditModule {}
