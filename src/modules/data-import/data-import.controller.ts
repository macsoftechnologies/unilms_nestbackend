import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Res,
  UseInterceptors,
  UploadedFile,
  UnauthorizedException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { Response } from 'express';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DataImportService } from './data-import.service';

@ApiTags('Phase 4: Go-Live Data Import Centre')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
@Controller('data-import')
export class DataImportController {
  constructor(private readonly dataImportService: DataImportService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for data import.');
    return id;
  }

  @Get(':type/template.csv')
  @ApiOperation({ summary: 'Download CSV template for go-live data import' })
  downloadTemplate(@Param('type') type: string, @Res() res: Response) {
    const { filename, csv } = this.dataImportService.getTemplateCsv(type);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }

  @Post(':type/validate')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024 } }))
  @ApiOperation({ summary: 'Validate an uploaded CSV/Excel file without saving' })
  async validate(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('type') type: string,
    @UploadedFile() file: { buffer: Buffer; originalname?: string; mimetype?: string },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const userId = user?.id || user?.userId || user?.sub || 'admin';
    return this.dataImportService.validateImport(tenantId, userId, type, file);
  }

  @Post(':type/commit')
  @ApiOperation({ summary: 'Commit a validated import atomically in one database transaction' })
  async commit(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('type') type: string,
    @Body('token') token: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const userId = user?.id || user?.userId || user?.sub || 'admin';
    return this.dataImportService.commitImport(tenantId, userId, type, token);
  }
}
