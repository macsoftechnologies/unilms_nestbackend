import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { RequiresModule } from '../../common/decorators/requires-module.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RateLimit, RateLimitGuard } from '../../common/security/rate-limit.guard';
import { StaffAttendanceService } from './staff-attendance.service';

@ApiTags('Staff Attendance')
@ApiBearerAuth()
@RequiresModule('cms')
@Controller('hr/attendance')
export class StaffAttendanceController {
  constructor(private readonly service: StaffAttendanceService) {}

  // Device webhook (public, X-Device-Key auth, rate-limited)
  @Public()
  @Post('punches')
  @RateLimit({ name: 'staff_attendance_punches', windowSeconds: 60, perIdentifier: 120, perAddress: 240 })
  @UseGuards(RateLimitGuard)
  ingestPunches(@Headers('x-device-key') deviceKey: string, @Body() body: any[]) {
    return this.service.ingestDevicePunches(deviceKey, body);
  }

  // eSSL / ZKTeco ADMS serial-number push & polling endpoints (plain text replies)
  @Public()
  @Get('iclock/cdata')
  admsHandshake(@Res() res: any) {
    return res.type('text/plain').send('OK');
  }

  @Public()
  @Get('iclock/getrequest')
  admsGetRequest(@Res() res: any) {
    return res.type('text/plain').send('OK');
  }

  @Public()
  @Post('iclock/cdata')
  @RateLimit({ name: 'staff_attendance_adms', windowSeconds: 60, perIdentifier: 120, perAddress: 240 })
  @UseGuards(RateLimitGuard)
  async admsPush(@Query('SN') sn: string, @Query('table') table: string, @Req() req: any, @Res() res: any) {
    if (String(table || '').toUpperCase() !== 'ATTLOG') {
      return res.type('text/plain').send('OK');
    }
    const raw = typeof req.body === 'string'
      ? req.body
      : Buffer.isBuffer(req.body)
        ? req.body.toString('utf8')
        : '';
    const reply = await this.service.ingestAdmsPunches(sn, raw);
    return res.type('text/plain').send(reply);
  }

  @Get('settings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  getSettings(@Req() req: any) {
    return this.service.getAttendanceSettings(req.tenantId);
  }

  @Put('settings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  saveSettings(@Req() req: any, @Body() dto: any) {
    return this.service.saveAttendanceSettings(req.tenantId, dto);
  }

  // Self-service for all staff & faculty
  @Get('me')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF', 'FACULTY')
  getMyAttendance(@Req() req: any, @Query() query: any) {
    return this.service.getMyAttendance(req.tenantId, req.user, query);
  }

  // Shifts
  @Get('shifts')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listShifts(@Req() req: any) {
    return this.service.listShifts(req.tenantId);
  }

  @Post('shifts')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createShift(@Req() req: any, @Body() dto: any) {
    return this.service.createShift(req.tenantId, dto);
  }

  @Patch('shifts/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  updateShift(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.updateShift(req.tenantId, id, dto);
  }

  @Delete('shifts/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  deleteShift(@Req() req: any, @Param('id') id: string) {
    return this.service.deleteShift(req.tenantId, id);
  }

  @Patch('staff/:staffId/assign')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  assignStaffMeta(@Req() req: any, @Param('staffId') staffId: string, @Body() dto: any) {
    return this.service.assignStaffAttendanceMeta(req.tenantId, staffId, dto);
  }

  // Devices
  @Get('devices')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listDevices(@Req() req: any) {
    return this.service.listDevices(req.tenantId);
  }

  @Post('devices')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createDevice(@Req() req: any, @Body() dto: any) {
    return this.service.createDevice(req.tenantId, dto);
  }

  @Patch('devices/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  toggleDevice(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.toggleDevice(req.tenantId, id, dto.isActive);
  }

  @Delete('devices/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  deleteDevice(@Req() req: any, @Param('id') id: string) {
    return this.service.deleteDevice(req.tenantId, id);
  }

  // CSV Mapping & Import
  @Get('csv-mapping')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getCsvMapping(@Req() req: any) {
    return this.service.getCsvMapping(req.tenantId);
  }

  @Put('csv-mapping')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  saveCsvMapping(@Req() req: any, @Body() dto: any) {
    return this.service.saveCsvMapping(req.tenantId, dto);
  }

  @Post('import/validate')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  @UseInterceptors(FileInterceptor('file'))
  validateImport(@Req() req: any, @UploadedFile() file: any, @Body('mapping') mappingJson?: string) {
    const mapping = mappingJson ? JSON.parse(mappingJson) : undefined;
    return this.service.validateCsvImport(req.tenantId, file.buffer, mapping);
  }

  @Post('import/commit')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  @UseInterceptors(FileInterceptor('file'))
  commitImport(
    @Req() req: any,
    @UploadedFile() file: any,
    @Body('mapping') mappingJson?: string,
  ) {
    const mapping = mappingJson ? JSON.parse(mappingJson) : undefined;
    const userId = req.user?.id || req.user?.userId || req.user?.sub || null;
    return this.service.commitCsvImport(req.tenantId, file.buffer, userId, mapping);
  }

  // Daily build, muster & overrides
  @Post('rebuild')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  rebuild(@Req() req: any, @Body() dto: { from: string; to: string }) {
    return this.service.rebuildRange(req.tenantId, dto.from, dto.to);
  }

  @Patch('daily/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  overrideDaily(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.overrideDaily(req.tenantId, id, dto, req.user);
  }

  @Get('muster')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getMuster(@Req() req: any, @Query() query: any) {
    return this.service.getMuster(req.tenantId, query);
  }

  @Get('muster/export')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  exportMuster(@Req() req: any, @Query() query: any, @Res() res: any) {
    return this.service.exportMuster(req.tenantId, query, res);
  }

  @Get('late-comers')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getLateComers(@Req() req: any, @Query() query: any) {
    return this.service.getLateComers(req.tenantId, query);
  }
}
