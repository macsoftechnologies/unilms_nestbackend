import { Body, Controller, Get, Param, Post, Put, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { TallyService } from './tally.service';

@ApiTags('Tally Export')
@ApiBearerAuth()
@Controller('accounts/tally')
export class TallyController {
  constructor(private readonly tallyService: TallyService) {}

  @Get('mappings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getMappings(@Req() req: any) {
    return this.tallyService.getMappings(req.tenantId);
  }

  @Put('mappings')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  saveMappings(@Req() req: any, @Body() body: { mappings: any[] }) {
    return this.tallyService.saveMappings(req.tenantId, body?.mappings || (Array.isArray(body) ? body : []));
  }

  @Post('export')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  exportXml(@Req() req: any, @Body() dto: any) {
    const userId = req.user?.id || req.user?.userId || req.user?.sub || null;
    return this.tallyService.exportTallyXml(req.tenantId, dto, userId);
  }

  @Get('batches')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listBatches(@Req() req: any) {
    return this.tallyService.listBatches(req.tenantId);
  }

  @Get('batches/:id/download')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  downloadBatch(@Req() req: any, @Param('id') id: string, @Res() res: any) {
    return this.tallyService.downloadBatch(req.tenantId, id, res);
  }
}
