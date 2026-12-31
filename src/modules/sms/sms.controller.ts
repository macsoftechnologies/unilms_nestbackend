import { Body, Controller, Get, Post, Put, Query, Res, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { Response } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { SmsService } from './sms.service';

const tenantIdOf = (tenant?: Tenant, user?: any) => {
  const id = tenant?.id || user?.tenantId;
  if (!id) throw new UnauthorizedException('Tenant context required.');
  return id;
};

@ApiTags('Administration: SMS')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('sms')
export class SmsController {
  constructor(private readonly service: SmsService) {}

  @Get('settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'SMS settings, messages and this month\'s usage (API key masked)' })
  getSettings(@CurrentTenant() t: Tenant, @CurrentUser() u: any) {
    return this.service.getSettingsView(tenantIdOf(t, u));
  }

  @Put('settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Save SMS settings (empty API key box keeps the saved key)' })
  saveSettings(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.saveSettings(tenantIdOf(t, u), dto, u);
  }

  @Post('test')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Send a test SMS for one message (event, phone, optional templateId)' })
  test(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Body() dto: any) {
    return this.service.sendTest(tenantIdOf(t, u), dto, u);
  }

  @Get('logs/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  async exportLogs(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query() q: any, @Res() res: Response) {
    const data = await this.service.logs(tenantIdOf(t, u), { ...q, limit: 2000 });
    return sendTabularExport(res, {
      filename: 'sms_log',
      sheetName: 'SMS log',
      format: q.format === 'csv' ? 'csv' : 'xlsx',
      rows: data.rows,
      columns: [
        { header: 'Date', value: (r: any) => r.date },
        { header: 'Time', value: (r: any) => r.time },
        { header: 'Message', value: (r: any) => r.eventLabel },
        { header: 'To', value: (r: any) => r.recipientName || '' },
        { header: 'Mobile', value: (r: any) => r.phone },
        { header: 'Status', value: (r: any) => r.status },
        { header: 'Reason', value: (r: any) => r.error || '' },
        { header: 'Provider', value: (r: any) => r.provider },
      ],
    } as any);
  }

  @Get('logs')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'SMS log (filters: event, status, from, to dd/mm/yyyy)' })
  logs(@CurrentTenant() t: Tenant, @CurrentUser() u: any, @Query() q: any) {
    return this.service.logs(tenantIdOf(t, u), q);
  }
}
