import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { SurveysService } from './surveys.service';

@Controller('surveys')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SurveysController {
  constructor(private readonly surveysService: SurveysService) {}

  @Public()
  @Get('external/:token')
  getExternalSurvey(@Param('token') token: string) {
    return this.surveysService.getExternalSurvey(token);
  }

  @Public()
  @Post('external/:token/responses')
  submitExternalResponse(@Param('token') token: string, @Body() body: any) {
    return this.surveysService.submitExternalResponse(token, body);
  }

  @Get('my')
  @Roles('STUDENT', 'FACULTY', 'PARENT', 'STAFF', 'CAMPUS_ADMIN', 'SUPER_ADMIN')
  getMySurveys(@Req() req: any) {
    return this.surveysService.getMySurveys(req.user.tenantId, req.user);
  }

  @Post(':id/responses')
  @Roles('STUDENT', 'FACULTY', 'PARENT', 'STAFF', 'CAMPUS_ADMIN', 'SUPER_ADMIN')
  submitResponse(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.surveysService.submitResponse(req.user.tenantId, id, body, req.user);
  }

  @Get()
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  findAll(@Query() query: any, @Req() req: any) {
    return this.surveysService.findAll(req.user.tenantId, query);
  }

  @Get(':id')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  findOne(@Param('id') id: string, @Req() req: any) {
    return this.surveysService.findOne(req.user.tenantId, id);
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  create(@Body() body: any, @Req() req: any) {
    return this.surveysService.create(req.user.tenantId, body);
  }

  @Put(':id')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  update(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.surveysService.update(req.user.tenantId, id, body);
  }

  @Delete(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  remove(@Param('id') id: string, @Req() req: any) {
    return this.surveysService.remove(req.user.tenantId, id);
  }

  @Post(':id/open')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  openSurvey(@Param('id') id: string, @Req() req: any) {
    return this.surveysService.openSurvey(req.user.tenantId, id);
  }

  @Post(':id/close')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  closeSurvey(@Param('id') id: string, @Req() req: any) {
    return this.surveysService.closeSurvey(req.user.tenantId, id);
  }

  @Post(':id/tokens')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  createExternalToken(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.surveysService.createExternalToken(req.user.tenantId, id, body);
  }

  @Get(':id/analysis')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  getAnalysis(@Param('id') id: string, @Req() req: any) {
    return this.surveysService.getAnalysis(req.user.tenantId, id, req.user);
  }

  @Put(':id/action-taken')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  saveActionTaken(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.surveysService.saveActionTaken(req.user.tenantId, id, body);
  }
}
