import { Body, Controller, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { DpdpService } from './dpdp.service';

@Controller('dpdp')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DpdpController {
  constructor(private readonly dpdpService: DpdpService) {}

  @Get('notices/active')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  getActiveNotice(@Req() req: any) {
    return this.dpdpService.getActiveNotice(req.user.tenantId);
  }

  @Get('notices')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  listNotices(@Req() req: any) {
    return this.dpdpService.listNotices(req.user.tenantId);
  }

  @Post('notices')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  createNotice(@Body() body: any, @Req() req: any) {
    return this.dpdpService.createNotice(req.user.tenantId, body);
  }

  @Get('dpo-contact')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  getDpoContact(@Req() req: any) {
    return this.dpdpService.getDpoContact(req.user.tenantId);
  }

  @Put('dpo-contact')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  updateDpoContact(@Body() body: any, @Req() req: any) {
    return this.dpdpService.updateDpoContact(req.user.tenantId, body);
  }

  @Get('consent/me')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  getMyConsent(@Req() req: any) {
    return this.dpdpService.getMyConsent(req.user.tenantId, req.user);
  }

  @Post('consent')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  recordConsent(@Body() body: any, @Req() req: any) {
    return this.dpdpService.recordConsent(
      req.user.tenantId,
      body,
      req.user,
      req.ip,
      req.headers?.['user-agent'],
    );
  }

  @Post('consent/withdraw')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  withdrawConsent(@Body() body: any, @Req() req: any) {
    return this.dpdpService.withdrawConsent(req.user.tenantId, body, req.user);
  }

  @Get('requests/my')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  getMyRequests(@Req() req: any) {
    return this.dpdpService.getMyRequests(req.user.tenantId, req.user);
  }

  @Post('requests')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'FACULTY', 'STUDENT', 'PARENT', 'SUPER_ADMIN')
  createRequest(@Body() body: any, @Req() req: any) {
    return this.dpdpService.createDataRequest(req.user.tenantId, body, req.user);
  }

  @Get('requests')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  listAllRequests(@Query() query: any, @Req() req: any) {
    return this.dpdpService.listAllRequests(req.user.tenantId, query);
  }

  @Patch('requests/:id')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  processRequest(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.dpdpService.processRequest(req.user.tenantId, id, body, req.user);
  }

  @Get('retention-rules')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  getRetentionRules(@Req() req: any) {
    return this.dpdpService.getRetentionRules(req.user.tenantId);
  }

  @Put('retention-rules')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  updateRetentionRules(@Body() body: any, @Req() req: any) {
    return this.dpdpService.updateRetentionRules(req.user.tenantId, body?.rules || body);
  }

  @Post('retention-rules/run')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  runRetention(@Req() req: any) {
    return this.dpdpService.runRetentionForTenant(req.user.tenantId);
  }

  @Get('breaches')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  listBreaches(@Req() req: any) {
    return this.dpdpService.listBreaches(req.user.tenantId);
  }

  @Post('breaches')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  createBreach(@Body() body: any, @Req() req: any) {
    return this.dpdpService.createBreach(req.user.tenantId, body, req.user);
  }

  @Patch('breaches/:id')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  updateBreach(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.dpdpService.updateBreach(req.user.tenantId, id, body);
  }

  @Get('pii-reveal')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  revealPii(@Query('entity') entity: string, @Query('id') id: string, @Req() req: any) {
    return this.dpdpService.revealPii(req.user.tenantId, entity, id, req.user);
  }
}
