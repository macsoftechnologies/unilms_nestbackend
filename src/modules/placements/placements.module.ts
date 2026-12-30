import { Module } from '@nestjs/common';
import { PlacementsService } from './placements.service';
import { PlacementsController } from './placements.controller';
import { InternshipV2Service } from './internship-v2.service';
import { InternshipV2Controller } from './internship-v2.controller';
import { SupervisorV2Controller } from './supervisor-v2.controller';
import { PublicCertificatesController } from './public-certificates.controller';

@Module({
  // v2 controllers are registered first so their routes are not shadowed by the
  // older ones in PlacementsController (e.g. GET placements/supervisor/portal).
  controllers: [
    SupervisorV2Controller,
    InternshipV2Controller,
    PublicCertificatesController,
    PlacementsController,
  ],
  providers: [PlacementsService, InternshipV2Service],
  exports: [PlacementsService, InternshipV2Service],
})
export class PlacementsModule {}
