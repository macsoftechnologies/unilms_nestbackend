import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { AlumniService } from './alumni.service';

@Controller('alumni')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AlumniController {
  constructor(private readonly alumniService: AlumniService) {}

  @Get('me')
  @Roles('STUDENT')
  getMyProfile(@Req() req: any) {
    return this.alumniService.getMyProfile(req.user.tenantId, req.user);
  }

  @Put('me')
  @Roles('STUDENT')
  updateMyProfile(@Body() body: any, @Req() req: any) {
    return this.alumniService.updateMyProfile(req.user.tenantId, body, req.user);
  }

  @Get('progression')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  getProgression(@Query('passingYear') passingYear: string, @Req() req: any) {
    return this.alumniService.getProgression(req.user.tenantId, passingYear);
  }

  @Get('contributions')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  getContributions(@Query() query: any, @Req() req: any) {
    return this.alumniService.getContributions(req.user.tenantId, query);
  }

  @Post('contributions')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  createContribution(@Body() body: any, @Req() req: any) {
    return this.alumniService.createContribution(req.user.tenantId, body);
  }

  @Delete('contributions/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  deleteContribution(@Param('id') id: string, @Req() req: any) {
    return this.alumniService.deleteContribution(req.user.tenantId, id);
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  create(@Body() body: any, @Req() req: any) {
    return this.alumniService.create(req.user.tenantId, body);
  }

  @Get()
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  findAll(@Query() query: any, @Req() req: any) {
    return this.alumniService.findAll(req.user.tenantId, query);
  }
}
