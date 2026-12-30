import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../common/decorators/roles.decorator';
import { SeatingService } from './seating.service';

@ApiTags('Exam Seating')
@ApiBearerAuth()
@Controller('examinations/seating')
export class SeatingController {
  constructor(private readonly seatingService: SeatingService) {}

  @Get('rooms')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  listRooms(@Req() req: any) {
    return this.seatingService.listRooms(req.tenantId);
  }

  @Post('rooms')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  createRoom(@Req() req: any, @Body() dto: any) {
    return this.seatingService.createRoom(req.tenantId, dto);
  }

  @Patch('rooms/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  updateRoom(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    return this.seatingService.updateRoom(req.tenantId, id, dto);
  }

  @Delete('rooms/:id')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  deleteRoom(@Req() req: any, @Param('id') id: string) {
    return this.seatingService.deleteRoom(req.tenantId, id);
  }

  @Post('rooms/import-halls')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  importHalls(@Req() req: any) {
    return this.seatingService.importFromLectureHalls(req.tenantId);
  }

  @Post('generate')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  generate(@Req() req: any, @Body() dto: any) {
    return this.seatingService.generateSeating(req.tenantId, dto);
  }

  @Post('publish')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  publish(@Req() req: any, @Body() dto: any) {
    return this.seatingService.setPublished(req.tenantId, dto, true);
  }

  @Post('unpublish')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  unpublish(@Req() req: any, @Body() dto: any) {
    return this.seatingService.setPublished(req.tenantId, dto, false);
  }

  @Get('plan')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  getPlan(@Req() req: any, @Query() query: any) {
    return this.seatingService.getPlan(req.tenantId, query);
  }

  @Get('export')
  @Roles('SUPER_ADMIN', 'CAMPUS_ADMIN', 'STAFF')
  exportPlan(@Req() req: any, @Query() query: any, @Res() res: any) {
    return this.seatingService.exportPlan(req.tenantId, query, res);
  }
}
