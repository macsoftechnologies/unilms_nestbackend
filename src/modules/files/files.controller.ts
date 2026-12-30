import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  Res,
  UploadedFile,
  UseInterceptors,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiHeader, ApiConsumes } from '@nestjs/swagger';
import { Response } from 'express';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { FilesService } from './files.service';
import { MAX_UPLOAD_BYTES } from './file-validation';

@ApiTags('Secure File Storage')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('files')
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required for file operations.');
    return id;
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF', 'STUDENT', 'PARENT')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a validated file (PDF, DOCX, PPTX, XLSX, JPG, PNG, ZIP, max 20 MB)' })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_UPLOAD_BYTES },
    }),
  )
  async uploadFile(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @UploadedFile() file: any,
    @Body('purpose') purpose?: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!file) {
      throw new BadRequestException('Please attach a file.');
    }
    return this.filesService.uploadFile(tenantId, user, file, purpose);
  }

  @Get(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF', 'STUDENT', 'PARENT')
  @ApiOperation({ summary: 'Download a stored file after purpose-based authorization' })
  async downloadFile(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    const { file, stream } = await this.filesService.getDownloadStream(tenantId, id, user);
    const rawName = String(file.originalName || 'download').replace(/["\\\r\n]/g, '_');
    const asciiSafe = rawName.replace(/[^\x20-\x7E]/g, '_') || 'download';
    const utf8Encoded = encodeURIComponent(rawName);

    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiSafe}"; filename*=UTF-8''${utf8Encoded}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    (stream as any).pipe(res as any);
  }
}
