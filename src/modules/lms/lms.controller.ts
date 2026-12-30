import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Body,
  Param,
  Query,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiHeader } from '@nestjs/swagger';
import { LmsService } from './lms.service';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Tenant } from '@prisma/client';
import { RequiresModule } from '../../common/decorators/requires-module.decorator';
import { RequiresLmsFeature } from '../../common/decorators/requires-lms-feature.decorator';

@ApiTags('Phase 8: Student LMS & Creator Studio')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier (e.g. AIT, SXG, HAE)' })
@RequiresModule('lms')
@Controller('lms')
export class LmsController {
  constructor(private readonly lmsService: LmsService) {}

  private ensureTenant(tenant?: Tenant, user?: any): string {
    const id = tenant?.id || user?.tenantId;
    if (!id) {
      throw new UnauthorizedException('Tenant context required for LMS operations.');
    }
    return id;
  }

  /** Publishing directly is for college administrators; faculty submit through the course studio review. */
  private assertMayPublish(user: any, dto: any) {
    if (dto?.isPublished === undefined) return;
    const base = String(user?.baseRole || user?.role || '').toUpperCase();
    const isAdmin = base === 'CAMPUS_ADMIN' || base === 'SUPER_ADMIN' || Boolean(user?.isOrgAdmin) || Boolean(user?.actingAsAdmin && base !== 'FACULTY');
    if (!isAdmin) throw new ForbiddenException('Submit the course for review in the course studio; an administrator publishes it.');
  }

  @Get('courses')
  @RequiresLmsFeature('masterclasses')
  @ApiOperation({ summary: 'Browse published or draft LMS online courses' })
  async findCourses(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Query('category') category?: string,
    @Query('isPublished') isPublished?: string,
    @Query('search') search?: string,
  ) {
    const isStudent = String(user?.role || '').toUpperCase() === 'STUDENT';
    // Students only ever see published courses.
    const pub = isStudent ? true : isPublished !== undefined ? isPublished === 'true' : undefined;
    return this.lmsService.findCourses(this.ensureTenant(tenant, user), { category, isPublished: pub, search });
  }

  @Get('courses/:id')
  @RequiresLmsFeature('masterclasses')
  @ApiOperation({ summary: 'Get course curriculum structure with modules and lessons' })
  async getCourseById(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    const isStudent = String(user?.role || '').toUpperCase() === 'STUDENT';
    return this.lmsService.getCourseById(this.ensureTenant(tenant, user), id, { publishedOnly: isStudent });
  }

  @Post('courses')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Create new course in Creator Studio' })
  async createCourse(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    this.assertMayPublish(user, dto);
    return this.lmsService.createCourse(this.ensureTenant(tenant, user), { ...dto, authorUserId: user?.userId || user?.id });
  }

  @Put('courses/:id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Update course details in Creator Studio' })
  async updateCourse(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    this.assertMayPublish(user, dto);
    return this.lmsService.updateCourse(this.ensureTenant(tenant, user), id, dto);
  }

  @Post('courses/:id/modules')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Add learning module to a course' })
  async addModule(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.lmsService.addModule(this.ensureTenant(tenant, user), id, dto);
  }

  @Post('modules/:id/lessons')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Add video or text lesson to a module' })
  async addLesson(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.lmsService.addLesson(this.ensureTenant(tenant, user), id, dto);
  }

  @Post('courses/:id/enroll')
  @RequiresLmsFeature('masterclasses')
  @Roles('STUDENT', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'Enroll student into a course' })
  async enrollCourse(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body('studentId') studentId?: string,
  ) {
    const role = (user?.role || '').toUpperCase().replace(/-/g, '_');
    let targetStudentId: string;
    if (role === 'STUDENT') {
      if (!user?.studentId) {
        throw new ForbiddenException('Student profile not linked to your account.');
      }
      targetStudentId = user.studentId;
    } else {
      if (!studentId) {
        throw new BadRequestException('studentId is required when enrolling a student.');
      }
      targetStudentId = studentId;
    }
    return this.lmsService.enrollCourse(this.ensureTenant(tenant, user), id, targetStudentId);
  }

  @Get('my-courses')
  @RequiresLmsFeature('masterclasses')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Get enrolled courses and server-computed progress for signed-in student' })
  async getMyCourses(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.lmsService.getMyCourses(this.ensureTenant(tenant, user), user.studentId);
  }

  @Patch('courses/:id/progress')
  @RequiresLmsFeature('masterclasses')
  @ApiOperation({ summary: 'Blocked: course progress is computed on the server from completed lessons' })
  async updateProgress() {
    throw new ForbiddenException('Course progress cannot be set directly; it is calculated by the server from completed lessons.');
  }

  @Post('lessons/:lessonId/progress')
  @RequiresLmsFeature('masterclasses')
  @Roles('STUDENT')
  @ApiOperation({ summary: 'Record video/lesson heartbeat progress (server caps watched time to real elapsed time)' })
  async recordLessonProgress(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: any,
    @Param('lessonId') lessonId: string,
    @Body() dto: { deltaSeconds?: number; positionSeconds?: number },
  ) {
    if (!user?.studentId) throw new ForbiddenException('Student profile not linked.');
    return this.lmsService.recordLessonProgress(this.ensureTenant(tenant, user), user.studentId, lessonId, dto);
  }

  @Post('courses/:id/license')
  @RequiresLmsFeature('creatorContent')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'License a platform/creator course to a specific college tenant' })
  async licenseCourse(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { tenantId: string },
  ) {
    return this.lmsService.licenseCourseToTenant(id, dto.tenantId, user?.name || user?.email);
  }
}
