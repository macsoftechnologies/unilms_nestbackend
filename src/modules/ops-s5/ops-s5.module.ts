import { Module } from '@nestjs/common';
import { OpsS5Service } from './ops-s5.service';
import { OpsS5Controller, PublicVerifyController } from './ops-s5.controller';

@Module({
  controllers: [OpsS5Controller, PublicVerifyController],
  providers: [OpsS5Service],
  exports: [OpsS5Service],
})
export class OpsS5Module {}
