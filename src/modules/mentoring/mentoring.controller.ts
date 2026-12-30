import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { MentoringService } from './mentoring.service';

@Controller('mentoring')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
export class MentoringController {
  constructor(private readonly mentoringService: MentoringService) {}

  @Get('assignments')
  getAssignments(@Query() query: any, @Req() req: any) {
    return this.mentoringService.getAssignments(req.user.tenantId, query, req.user);
  }

  @Post('assign')
  bulkAssign(@Body() body: any, @Req() req: any) {
    return this.mentoringService.bulkAssign(req.user.tenantId, body, req.user);
  }

  @Delete('assignments/:id')
  unassign(@Param('id') id: string, @Req() req: any) {
    return this.mentoringService.unassign(req.user.tenantId, id, req.user);
  }

  @Get('my-mentees')
  getMyMentees(@Query() query: any, @Req() req: any) {
    return this.mentoringService.getMyMentees(req.user.tenantId, query, req.user);
  }

  @Get('at-risk')
  getAtRisk(@Query() query: any, @Req() req: any) {
    return this.mentoringService.getAtRiskMentees(req.user.tenantId, query, req.user);
  }

  @Get('meetings')
  getMeetings(@Query() query: any, @Req() req: any) {
    return this.mentoringService.getMeetings(req.user.tenantId, query, req.user);
  }

  @Post('meetings')
  createMeeting(@Body() body: any, @Req() req: any) {
    return this.mentoringService.createMeeting(req.user.tenantId, body, req.user);
  }

  @Patch('meetings/:id')
  updateMeeting(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.mentoringService.updateMeeting(req.user.tenantId, id, body, req.user);
  }

  @Delete('meetings/:id')
  deleteMeeting(@Param('id') id: string, @Req() req: any) {
    return this.mentoringService.deleteMeeting(req.user.tenantId, id, req.user);
  }
}
