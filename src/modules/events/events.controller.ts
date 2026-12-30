import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { EventsService } from './events.service';

@Controller('events')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Get()
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  findAll(@Query() query: any, @Req() req: any) {
    return this.eventsService.findAll(req.user.tenantId, query);
  }

  @Get('summary')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  getSummary(@Query('year') year: string, @Req() req: any) {
    return this.eventsService.getSummary(req.user.tenantId, year);
  }

  @Get('student/:studentId')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN', 'STUDENT')
  getStudentActivities(@Param('studentId') studentId: string, @Req() req: any) {
    return this.eventsService.getStudentActivities(req.user.tenantId, studentId, req.user);
  }

  @Get(':id')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  findOne(@Param('id') id: string, @Req() req: any) {
    return this.eventsService.findOne(req.user.tenantId, id);
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  create(@Body() body: any, @Req() req: any) {
    return this.eventsService.create(req.user.tenantId, body, req.user);
  }

  @Put(':id')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  update(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.eventsService.update(req.user.tenantId, id, body, req.user);
  }

  @Delete(':id')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  remove(@Param('id') id: string, @Req() req: any) {
    return this.eventsService.remove(req.user.tenantId, id);
  }

  @Post(':id/participants')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  addParticipants(@Param('id') id: string, @Body() body: any, @Req() req: any) {
    return this.eventsService.addParticipants(req.user.tenantId, id, body, req.user);
  }

  @Delete(':id/participants/:participantId')
  @Roles('CAMPUS_ADMIN', 'FACULTY', 'STAFF', 'SUPER_ADMIN')
  removeParticipant(
    @Param('id') id: string,
    @Param('participantId') participantId: string,
    @Req() req: any,
  ) {
    return this.eventsService.removeParticipant(req.user.tenantId, id, participantId, req.user);
  }

  @Patch(':id/approve')
  @Roles('CAMPUS_ADMIN', 'STAFF', 'SUPER_ADMIN')
  approve(@Param('id') id: string, @Req() req: any) {
    return this.eventsService.approve(req.user.tenantId, id, req.user);
  }
}
