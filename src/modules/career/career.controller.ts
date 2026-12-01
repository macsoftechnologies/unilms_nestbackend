import {
  Controller,
  Get,
  Put,
  Post,
  Patch,
  Body,
  Param,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiHeader, ApiOperation } from '@nestjs/swagger';
import { CareerService } from './career.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequiresModule } from '../../common/decorators/requires-module.decorator';
import { Tenant } from '@prisma/client';

@ApiTags('Career & Portfolio')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@RequiresModule('lms')
@Controller('career')
export class CareerController {
  constructor(private readonly careerService: CareerService) {}

  private getTenantId(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) throw new UnauthorizedException('Tenant context required.');
    return id;
  }

  @Get('me')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Get signed-in student career profile & resume data' })
  async getMyProfile(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.careerService.getMyProfile(tenantId, user.studentId);
  }

  @Put('me')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Save signed-in student career profile & portfolio JSON' })
  async upsertMyProfile(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.careerService.upsertMyProfile(tenantId, user.studentId, dto);
  }

  @Post('me/generate-resume')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Generate PDF resume on server and store as resume file' })
  async generateResume(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    const userId = user?.id || user?.userId || user?.sub;
    return this.careerService.generateResumePdf(tenantId, user.studentId, userId);
  }

  @Patch('me/portfolio')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Enable or disable public portfolio link' })
  async togglePortfolio(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Body() dto: { isPublic: boolean },
  ) {
    const tenantId = this.getTenantId(tenant, user);
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.careerService.togglePortfolioSharing(tenantId, user.studentId, Boolean(dto?.isPublic));
  }

  @Get('students/:studentId')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'STAFF', 'FACULTY')
  @ApiOperation({ summary: 'TPO/Staff read-only view of a student career profile' })
  async getStudentProfile(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('studentId') studentId: string,
  ) {
    const tenantId = this.getTenantId(tenant, user);
    return this.careerService.getStudentProfileForTpo(tenantId, studentId);
  }

  @Get('portfolio/:slug')
  @Public()
  @ApiOperation({ summary: 'Public portfolio view (only when sharing is enabled; omits phone & email)' })
  async getPublicPortfolio(@Param('slug') slug: string) {
    return this.careerService.getPublicPortfolio(slug);
  }
}
