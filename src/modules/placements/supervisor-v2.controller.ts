import { Body, Controller, Get, Headers, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { RateLimit, RateLimitGuard } from '../../common/security/rate-limit.guard';
import { InternshipV2Service } from './internship-v2.service';

@ApiTags('External Internship Supervisor Portal')
@Controller('placements/supervisor')
export class SupervisorV2Controller {
  constructor(private readonly service: InternshipV2Service) {}

  @Public()
  @Get('portal')
  @RateLimit({ name: 'supervisor_portal', windowSeconds: 60, perIdentifier: 120, perAddress: 240 })
  @UseGuards(RateLimitGuard)
  getPortal(@Headers('x-supervisor-token') token: string, @Req() req: any) {
    return this.service.getSupervisorPortal(token, req.ip);
  }

  @Public()
  @Post('submissions/:id/sign-off')
  @RateLimit({ name: 'supervisor_portal', windowSeconds: 60, perIdentifier: 120, perAddress: 240 })
  @UseGuards(RateLimitGuard)
  signOff(@Headers('x-supervisor-token') token: string, @Param('id') id: string, @Body() dto: any, @Req() req: any) {
    return this.service.supervisorSignOff(token, id, dto, req.ip);
  }

  @Public()
  @Post('tasks')
  @RateLimit({ name: 'supervisor_portal', windowSeconds: 60, perIdentifier: 60, perAddress: 120 })
  @UseGuards(RateLimitGuard)
  addCompanyTask(@Headers('x-supervisor-token') token: string, @Body() dto: any, @Req() req: any) {
    return this.service.supervisorAddCompanyTask(token, dto, req.ip);
  }

  @Public()
  @Post('submissions/:id/comments')
  @RateLimit({ name: 'supervisor_portal', windowSeconds: 60, perIdentifier: 120, perAddress: 240 })
  @UseGuards(RateLimitGuard)
  addComment(@Headers('x-supervisor-token') token: string, @Param('id') id: string, @Body() dto: { message: string }, @Req() req: any) {
    return this.service.supervisorAddComment(token, id, dto.message, req.ip);
  }

  @Public()
  @Post('mid-review')
  @RateLimit({ name: 'supervisor_portal', windowSeconds: 60, perIdentifier: 30, perAddress: 60 })
  @UseGuards(RateLimitGuard)
  midReview(@Headers('x-supervisor-token') token: string, @Body() dto: any, @Req() req: any) {
    return this.service.supervisorMidReview(token, dto, req.ip);
  }

  @Public()
  @Post('final-signoff')
  @RateLimit({ name: 'supervisor_portal', windowSeconds: 60, perIdentifier: 30, perAddress: 60 })
  @UseGuards(RateLimitGuard)
  finalSignoff(@Headers('x-supervisor-token') token: string, @Body() dto: any, @Req() req: any) {
    return this.service.supervisorFinalSignoff(token, dto, req.ip);
  }
}
