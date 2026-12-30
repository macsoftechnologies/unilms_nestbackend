import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { AuditService } from '../../common/audit/audit.service';
import { isLmsFeatureOn } from '../../common/constants/lms-features';

@Injectable()
export class LmsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // 1. COURSES & CREATOR STUDIO
  async findCourses(tenantId: string, query?: { category?: string; isPublished?: boolean; search?: string }) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { lmsEnabled: true, lmsFeatures: true },
    });
    const includeCreatorCourses = isLmsFeatureOn(tenant, 'creatorContent');
    const cacheKey = `lms:courses:${tenantId}:${includeCreatorCourses}:${JSON.stringify(query || {})}`;
    const cached = await this.redis.get<any>(cacheKey);
    if (cached) {
      return cached;
    }

    // Own college's courses, plus platform courses licensed to the college when creatorContent is on.
    const scopeOr: any[] = [{ tenantId }];
    if (includeCreatorCourses) {
      scopeOr.push({ licenses: { some: { tenantId, status: 'Active' } }, status: 'Published' });
    }
    const where: any = {
      AND: [{ OR: scopeOr }],
    };
    if (query?.category && query.category !== 'all') where.category = query.category;
    if (query?.isPublished !== undefined) where.isPublished = query.isPublished;
    if (query?.search) {
      where.AND.push({
        OR: [
          { title: { contains: query.search, mode: 'insensitive' } },
          { description: { contains: query.search, mode: 'insensitive' } },
        ],
      });
    }

    const courses = await this.prisma.lmsCourse.findMany({
      where,
      include: {
        instructor: true,
        modules: {
          include: {
            lessons: {
              orderBy: { order: 'asc' },
            },
          },
          orderBy: { order: 'asc' },
        },
        _count: {
          select: { enrollments: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    await this.redis.set(cacheKey, courses, 900);
    return courses;
  }

  async getCourseById(tenantId: string, id: string, opts?: { publishedOnly?: boolean }) {
    const cacheKey = `lms:course:${tenantId}:${id}`;
    const cached = await this.redis.get<any>(cacheKey);
    if (cached) {
      if (opts?.publishedOnly && !cached.isPublished) throw new NotFoundException('Course not found.');
      return cached;
    }

    const course = await this.prisma.lmsCourse.findFirst({
      where: {
        id,
        OR: [
          { tenantId },
          { licenses: { some: { tenantId, status: 'Active' } }, status: 'Published' },
        ],
      },
      include: {
        instructor: true,
        modules: {
          include: {
            lessons: {
              orderBy: { order: 'asc' },
            },
          },
          orderBy: { order: 'asc' },
        },
        _count: {
          select: { enrollments: true },
        },
      },
    });
    if (!course) throw new NotFoundException('Course not found.');

    await this.redis.set(cacheKey, course, 900);
    if (opts?.publishedOnly && !course.isPublished) throw new NotFoundException('Course not found.');
    return course;
  }

  async createCourse(tenantId: string, data: any) {
    const slug = (data.title || 'course')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '') + '-' + Date.now().toString().slice(-4);

    const created = await this.prisma.lmsCourse.create({
      data: {
        tenantId,
        title: data.title,
        slug,
        description: data.description || '',
        category: data.category || 'General',
        level: data.level || 'Beginner',
        thumbnail: data.thumbnail || null,
        instructorId: data.instructorId || null,
        authorUserId: data.authorUserId || null,
        isPublished: Boolean(data.isPublished),
        status: data.isPublished ? 'Published' : 'Draft',
        publishedAt: data.isPublished ? new Date() : null,
      },
      include: {
        instructor: true,
        modules: true,
      },
    });

    // Invalidate course list caches for this tenant
    await this.redis.delByPattern(`lms:courses:${tenantId}:*`);
    await this.auditService?.log({
      tenantId,
      module: 'LMS',
      subModule: 'Courses',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `LMS Course: ${created.title} (${created.category})`,
    });
    return created;
  }

  async updateCourse(tenantId: string, id: string, data: any) {
    const existing = await this.prisma.lmsCourse.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('Course not found.');

    const updated = await this.prisma.lmsCourse.update({
      where: { id },
      data: {
        title: data.title || existing.title,
        description: data.description || existing.description,
        category: data.category || existing.category,
        level: data.level || existing.level,
        thumbnail: data.thumbnail !== undefined ? data.thumbnail : existing.thumbnail,
        isPublished: data.isPublished !== undefined ? Boolean(data.isPublished) : existing.isPublished,
        // Keep the review status in step when a college administrator publishes directly.
        ...(data.isPublished !== undefined
          ? Boolean(data.isPublished)
            ? { status: 'Published', publishedAt: existing.publishedAt || new Date() }
            : { status: existing.status === 'Published' ? 'Archived' : existing.status }
          : {}),
      },
    });

    // Invalidate single course and list caches
    await this.redis.del(`lms:course:${tenantId}:${id}`);
    await this.redis.delByPattern(`lms:courses:${tenantId}:*`);
    await this.auditService?.logDiff({
      tenantId,
      module: 'LMS',
      subModule: 'Courses',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `LMS Course: ${updated.title}`,
      before: existing,
      after: updated,
      fields: ['title', 'category', 'level', 'isPublished'],
    });
    return updated;
  }

  async addModule(tenantId: string, courseId: string, data: any) {
    const course = await this.prisma.lmsCourse.findFirst({
      where: { id: courseId, tenantId },
    });
    if (!course) throw new NotFoundException('Course not found.');

    const count = await this.prisma.lmsCourseModule.count({
      where: { courseId, tenantId },
    });

    const moduleRecord = await this.prisma.lmsCourseModule.create({
      data: {
        tenantId,
        courseId,
        title: data.title || `Module ${count + 1}`,
        order: data.order || count + 1,
      },
    });

    // Invalidate course cache
    await this.redis.del(`lms:course:${tenantId}:${courseId}`);
    await this.redis.delByPattern(`lms:courses:${tenantId}:*`);
    await this.auditService?.log({
      tenantId,
      module: 'LMS',
      subModule: 'Course Modules',
      action: 'CREATE',
      recordId: moduleRecord.id,
      recordLabel: `Module "${moduleRecord.title}" added to "${course.title}"`,
    });
    return moduleRecord;
  }

  async addLesson(tenantId: string, moduleId: string, data: any) {
    const mod = await this.prisma.lmsCourseModule.findFirst({
      where: { id: moduleId, tenantId },
    });
    if (!mod) throw new NotFoundException('Module not found.');

    const count = await this.prisma.lmsCourseLesson.count({
      where: { moduleId, tenantId },
    });

    const lesson = await this.prisma.lmsCourseLesson.create({
      data: {
        tenantId,
        moduleId,
        title: data.title,
        contentType: data.contentType || 'VIDEO',
        videoUrl: data.videoUrl || null,
        durationMinutes: Number(data.durationMinutes) || 10,
        textContent: data.textContent || null,
        quizJson: data.quizJson ?? null,
        order: data.order || count + 1,
      },
    });

    // Invalidate caches
    await this.redis.del(`lms:course:${tenantId}:${mod.courseId}`);
    await this.redis.delByPattern(`lms:courses:${tenantId}:*`);
    await this.auditService?.log({
      tenantId,
      module: 'LMS',
      subModule: 'Lessons',
      action: 'CREATE',
      recordId: lesson.id,
      recordLabel: `Lesson "${lesson.title}" (${lesson.contentType}) added to "${mod.title}"`,
    });
    return lesson;
  }

  // 2. ENROLLMENTS & SERVER-CALCULATED LESSON PROGRESS
  async enrollCourse(tenantId: string, courseId: string, studentId: string) {
    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: { id: true },
    });
    if (!student) {
      throw new NotFoundException('Student not found in this institution.');
    }

    const course = await this.prisma.lmsCourse.findFirst({
      where: {
        id: courseId,
        isPublished: true,
        OR: [
          { tenantId },
          { licenses: { some: { tenantId, status: 'Active' } } },
        ],
      },
      select: { id: true, title: true },
    });
    if (!course) {
      throw new ForbiddenException('Course is not available or licensed for your institution.');
    }

    const enrollment = await this.prisma.lmsCourseEnrollment.upsert({
      where: {
        tenantId_courseId_studentId: {
          tenantId,
          courseId,
          studentId,
        },
      },
      create: {
        tenantId,
        courseId,
        studentId,
        progressPct: 0.0,
        status: 'IN_PROGRESS',
      },
      update: {},
      include: {
        course: true,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'LMS',
      subModule: 'Enrollments',
      action: 'CREATE',
      recordId: enrollment.id,
      recordLabel: `Student ${studentId} enrolled in "${enrollment.course?.title || courseId}"`,
    });
    return enrollment;
  }

  async getMyCourses(tenantId: string, studentId: string) {
    const [enrollments, progressRows] = await Promise.all([
      this.prisma.lmsCourseEnrollment.findMany({
        where: { tenantId, studentId },
        include: {
          course: {
            include: {
              instructor: true,
              modules: {
                include: { lessons: { orderBy: { order: 'asc' } } },
                orderBy: { order: 'asc' },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.lmsLessonProgress.findMany({
        where: { tenantId, studentId },
        select: { lessonId: true, secondsWatched: true, lastPositionSeconds: true, completedAt: true },
      }),
    ]);

    const progMap = new Map(progressRows.map((p) => [p.lessonId, p]));
    return enrollments.map((e) => ({
      ...e,
      lessonProgress: (e.course?.modules || []).flatMap((m) =>
        (m.lessons || []).map((l) => progMap.get(l.id)).filter(Boolean),
      ),
    }));
  }

  async recordLessonProgress(
    tenantId: string,
    studentId: string,
    lessonId: string,
    dto: { deltaSeconds?: number; positionSeconds?: number },
  ) {
    const lesson = await this.prisma.lmsCourseLesson.findFirst({
      where: { id: lessonId },
      include: {
        module: {
          include: {
            course: {
              include: {
                modules: { include: { lessons: { select: { id: true } } } },
                licenses: { where: { tenantId, status: 'Active' }, select: { id: true } },
              },
            },
          },
        },
      },
    });
    if (!lesson || !lesson.module?.course) {
      throw new NotFoundException('Lesson not found.');
    }

    const course = lesson.module.course;
    if (course.tenantId !== tenantId && (!course.licenses || course.licenses.length === 0)) {
      throw new ForbiddenException('Course is not licensed to your institution.');
    }
    if (!course.isPublished) throw new ForbiddenException('This course is not available right now.');

    const now = new Date();
    const existing = await this.prisma.lmsLessonProgress.findUnique({
      where: { tenantId_studentId_lessonId: { tenantId, studentId, lessonId } },
    });

    const elapsedRealSec = existing?.lastHeartbeatAt
      ? Math.max(0, Math.floor((now.getTime() - new Date(existing.lastHeartbeatAt).getTime()) / 1000))
      : 30;
    const requestedDelta = Math.max(0, Number(dto?.deltaSeconds ?? 15));
    // Never credit more watched time than real wall-clock time passed (plus small 5s network jitter allowance, capped at 35s per heartbeat)
    const maxAllowedDelta = existing ? Math.min(elapsedRealSec + 5, 35) : Math.min(requestedDelta, 35);
    const addedSeconds = Math.min(requestedDelta, maxAllowedDelta);

    const totalDurationSec = Math.max(30, Number(lesson.durationSec || 0) || Number(lesson.durationMinutes || 10) * 60);
    const secondsWatched = Math.min(totalDurationSec, (existing?.secondsWatched || 0) + addedSeconds);
    const completedAt = existing?.completedAt || (secondsWatched >= Math.ceil(totalDurationSec * 0.9) ? now : null);
    const lastPositionSeconds = Math.max(0, Math.min(totalDurationSec, Number(dto?.positionSeconds ?? secondsWatched)));

    const lessonProg = await this.prisma.lmsLessonProgress.upsert({
      where: { tenantId_studentId_lessonId: { tenantId, studentId, lessonId } },
      create: {
        tenantId,
        studentId,
        courseId: course.id,
        lessonId,
        secondsWatched,
        lastPositionSeconds,
        lastHeartbeatAt: now,
        completedAt,
      },
      update: {
        secondsWatched,
        lastPositionSeconds,
        lastHeartbeatAt: now,
        ...(completedAt && !existing?.completedAt ? { completedAt } : {}),
      },
    });

    // Recompute course progress strictly from completed lessons
    const allLessonIds = (course.modules || []).flatMap((m) => (m.lessons || []).map((l) => l.id));
    const completedCount =
      allLessonIds.length > 0
        ? await this.prisma.lmsLessonProgress.count({
            where: { tenantId, studentId, courseId: course.id, completedAt: { not: null } },
          })
        : 0;
    const progressPct = allLessonIds.length > 0 ? Math.round((completedCount / allLessonIds.length) * 10000) / 100 : 0;
    const status = progressPct >= 100 ? 'COMPLETED' : 'IN_PROGRESS';

    await this.prisma.lmsCourseEnrollment.upsert({
      where: { tenantId_courseId_studentId: { tenantId, courseId: course.id, studentId } },
      create: {
        tenantId,
        courseId: course.id,
        studentId,
        progressPct,
        status,
        completedAt: status === 'COMPLETED' ? now : null,
      },
      update: {
        progressPct,
        status,
        completedAt: status === 'COMPLETED' ? now : null,
      },
    });

    return {
      lessonProgress: lessonProg,
      courseProgressPct: progressPct,
      completedLessons: completedCount,
      totalLessons: allLessonIds.length,
    };
  }

  async licenseCourseToTenant(courseId: string, targetTenantId: string, assignedBy?: string) {
    const course = await this.prisma.lmsCourse.findUnique({ where: { id: courseId }, select: { id: true, status: true } });
    if (!course) throw new NotFoundException('Course not found.');
    if (course.status !== 'Published') {
      throw new BadRequestException('Only a published course can be licensed to a college.');
    }
    const target = await this.prisma.tenant.count({ where: { id: String(targetTenantId || '') } });
    if (!target) throw new NotFoundException('College not found.');
    return this.prisma.lmsCourseLicense.upsert({
      where: { courseId_tenantId: { courseId, tenantId: targetTenantId } },
      create: { courseId, tenantId: targetTenantId, assignedBy: assignedBy || 'Super Admin', status: 'Active' },
      update: { status: 'Active', assignedBy: assignedBy || 'Super Admin' },
    });
  }
}

