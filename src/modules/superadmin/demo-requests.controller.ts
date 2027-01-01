import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DemoRequestsService } from './demo-requests.service';

@ApiTags('Demo Requests')
@Controller('public/demo-requests')
export class PublicDemoRequestsController {
  constructor(private readonly demoRequestsService: DemoRequestsService) {}

  @Public()
  @Post()
  @ApiOperation({ summary: 'Submit a public live demo request (honeypot + timer + IP rate limited)' })
  async submit(@Body() body: any, @Req() req: Request) {
    const forwarded = req.headers['x-forwarded-for'];
    const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0] || req.ip || '').trim();
    const userAgent = String(req.headers['user-agent'] || '');
    return this.demoRequestsService.submitPublicRequest(body, { ip, userAgent });
  }
}

@ApiTags('Super Admin - Demo Requests')
@ApiBearerAuth()
@Controller('superadmin/demo-requests')
@Roles('SUPER_ADMIN')
export class SuperAdminDemoRequestsController {
  constructor(private readonly demoRequestsService: DemoRequestsService) {}

  @Get()
  @ApiOperation({ summary: 'List demo requests from public homepage' })
  async list(@Query('status') status?: string, @Query('search') search?: string) {
    return this.demoRequestsService.list({ status, search });
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update status or follow-up notes on a demo request' })
  async update(@Param('id') id: string, @Body() body: any) {
    return this.demoRequestsService.update(id, body);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a demo request' })
  async remove(@Param('id') id: string) {
    return this.demoRequestsService.remove(id);
  }
}
