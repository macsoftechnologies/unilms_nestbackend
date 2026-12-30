import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { DpdpController } from './dpdp.controller';
import { DpdpService } from './dpdp.service';

@Module({
  imports: [PrismaModule],
  controllers: [DpdpController],
  providers: [DpdpService],
  exports: [DpdpService],
})
export class DpdpModule {}
