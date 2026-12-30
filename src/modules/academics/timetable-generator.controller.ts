import { Body, Controller, Get, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { TimetableGeneratorService } from './timetable-generator.service';

@ApiTags('Timetable Generator')
@ApiBearerAuth()
@Controller('academics/timetable')
export class TimetableGeneratorController {
  constructor(private readonly service: TimetableGeneratorService) {}

  @Get('generator-settings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getSettings(@Req() req: any) {
    return this.service.getSettings(req.tenantId);
  }

  @Put('generator-settings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  saveSettings(@Req() req: any, @Body() dto: any) {
    return this.service.saveSettings(req.tenantId, dto);
  }

  @Get('unavailability')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listUnavailability(@Req() req: any, @Query('staffId') staffId?: string) {
    return this.service.listUnavailability(req.tenantId, staffId);
  }

  @Put('unavailability/:staffId')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  setUnavailability(@Req() req: any, @Param('staffId') staffId: string, @Body() dto: { slots: any[] }) {
    return this.service.setTeacherUnavailability(req.tenantId, staffId, dto?.slots || []);
  }

  @Post('generate')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  generate(@Req() req: any, @Body() dto: any) {
    return this.service.queueGeneration(req.tenantId, dto, req.user);
  }

  @Get('generate')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listRuns(@Req() req: any) {
    return this.service.listRuns(req.tenantId);
  }

  @Get('generate/:runId')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getRun(@Req() req: any, @Param('runId') runId: string) {
    return this.service.getRun(req.tenantId, runId);
  }

  @Patch('draft-slots/:slotId')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  updateDraftSlot(@Req() req: any, @Param('slotId') slotId: string, @Body() dto: any) {
    return this.service.updateDraftSlot(req.tenantId, slotId, dto);
  }

  @Post('generate/:runId/publish')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  publishRun(@Req() req: any, @Param('runId') runId: string, @Body() dto: any) {
    return this.service.publishRun(req.tenantId, runId, dto);
  }

  @Post('generate/:runId/restore')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  restorePrevious(@Req() req: any, @Param('runId') runId: string) {
    return this.service.restorePrevious(req.tenantId, runId);
  }
}
