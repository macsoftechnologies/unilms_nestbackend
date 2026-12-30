import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { InternshipV2Service } from './internship-v2.service';

@ApiTags('Public Certificate Verification')
@Controller('public/certificates')
export class PublicCertificatesController {
  constructor(private readonly service: InternshipV2Service) {}

  @Public()
  @Get('verify')
  verify(@Query('code') code: string) {
    return this.service.verifyCertificatePublic(code);
  }
}
