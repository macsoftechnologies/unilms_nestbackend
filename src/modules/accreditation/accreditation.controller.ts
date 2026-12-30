import { Body, Controller, Get, Param, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { AccreditationService } from './accreditation.service';

@Controller('accreditation')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AccreditationController {
  constructor(private readonly accreditationService: AccreditationService) {}

  @Get('frameworks')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  listFrameworks() {
    return this.accreditationService.listFrameworks();
  }

  @Post('frameworks/load')
  @Roles('SUPER_ADMIN')
  loadFrameworks() {
    return this.accreditationService.loadBundledFrameworks();
  }

  @Get('dashboard')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  getDashboard(
    @Query('frameworkId') frameworkId: string,
    @Query('year') year: string,
    @Req() req: any,
  ) {
    return this.accreditationService.getDashboard(req.user.tenantId, frameworkId, year || '2026-27');
  }

  @Get('metrics')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  getMetrics(
    @Query('frameworkId') frameworkId: string,
    @Query('year') year: string,
    @Query('criterion') criterion: string,
    @Req() req: any,
  ) {
    return this.accreditationService.getMetrics(req.user.tenantId, frameworkId, year || '2026-27', criterion);
  }

  @Post('metrics/:metricId/refresh')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  refreshMetric(
    @Param('metricId') metricId: string,
    @Query('year') year: string,
    @Req() req: any,
  ) {
    return this.accreditationService.refreshAutoMetric(req.user.tenantId, metricId, year || '2026-27', req.user);
  }

  @Put('metrics/:metricId/evidence')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  saveEvidence(
    @Param('metricId') metricId: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    return this.accreditationService.saveEvidence(req.user.tenantId, metricId, body, req.user);
  }

  @Get('export/naac')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportNaac(
    @Query('year') year: string,
    @Query('format') format: string,
    @Req() req: any,
    @Res() res: Response,
  ) {
    return this.accreditationService.exportNaac(req.user.tenantId, year || '2026-27', format || 'xlsx', res);
  }

  @Get('export/nba')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportNba(@Query('year') year: string, @Req() req: any, @Res() res: Response) {
    return this.accreditationService.exportNba(req.user.tenantId, year || '2026-27', res);
  }

  @Get('export/nirf')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  exportNirf(@Query('year') year: string, @Req() req: any, @Res() res: Response) {
    return this.accreditationService.exportNirf(req.user.tenantId, year || '2026-27', res);
  }
}
