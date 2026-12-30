import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ResearchService } from './research.service';

@Controller('research')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ResearchController {
  constructor(private readonly researchService: ResearchService) {}

  @Get('me')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  getMyResearch(@Query() query: any, @Req() req: any) {
    return this.researchService.getMyResearch(req.user.tenantId, query, req.user);
  }

  @Post('me')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  createMyResearch(@Body() body: any, @Req() req: any) {
    return this.researchService.createMyResearch(req.user.tenantId, body, req.user);
  }

  @Put('me/:id')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  updateMyResearch(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.researchService.updateMyResearch(req.user.tenantId, id, body, req.user);
  }

  @Delete('me/:id')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  deleteMyResearch(@Param('id') id: string, @Req() req: any) {
    return this.researchService.deleteMyResearch(req.user.tenantId, id, req.user);
  }

  @Get('summary')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  getSummary(@Query('year') year: string, @Req() req: any) {
    return this.researchService.getSummary(req.user.tenantId, year);
  }

  @Get()
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  findAll(@Query() query: any, @Req() req: any) {
    return this.researchService.findAll(req.user.tenantId, query);
  }

  @Patch(':id/verify')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  verify(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.researchService.verify(req.user.tenantId, id, body, req.user);
  }
}
