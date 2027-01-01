import { Module } from '@nestjs/common';
import { SuperAdminService } from './superadmin.service';
import { SuperAdminController } from './superadmin.controller';
import { DemoRequestsService } from './demo-requests.service';
import {
  PublicDemoRequestsController,
  SuperAdminDemoRequestsController,
} from './demo-requests.controller';

@Module({
  controllers: [
    SuperAdminController,
    PublicDemoRequestsController,
    SuperAdminDemoRequestsController,
  ],
  providers: [SuperAdminService, DemoRequestsService],
  exports: [SuperAdminService, DemoRequestsService],
})
export class SuperAdminModule {}

