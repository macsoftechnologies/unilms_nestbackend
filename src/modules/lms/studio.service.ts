import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../common/redis/redis.service';
import { AuditService } from '../../common/audit/audit.service';
import { AccessService } from '../../common/access/access.service';
import { notifyCreator, notifySuperAdmins } from '../../common/helpers/platform-notify.helper';

/**
 * Course Studio: authoring and review of LMS courses.
 *
 * Who writes courses
 *  - Platform content creators (no college): their courses have no college and reach colleges
 *    only through licences given by the Super Admin.
 *  - College users of an LMS college (faculty, administrators, staff with the LMS course
 *    permission): their courses belong to that college.
 *
 * Status:  Draft → In review → Published   (or → Changes requested → In review …)
 *          Published → Archived
 * Editing is allowed only in Draft and Changes requested.
 *
 * Who reviews
 *  - Creator courses: the Super Admin.
 *  - College courses: the college's administrators (or staff with the LMS course permission).
 *
 * Students see a course only when it is Published and either belongs to their college or is
 * licensed to it (see LmsService).
 */

export type StudioActor =
  | { kind: 'superadmin'; name: string }
  | { kind: 'creator'; creatorId: string; name: string; tenantId: string | null }
  | { kind: 'college'; tenantId: string; userId: string; name: string; canReview: boolean };

export const COURSE_STATUSES = ['Draft', 'In review', 'Changes requested', 'Published', 'Archived'] as const;
const EDITABLE = new Set(['Draft', 'Changes requested']);
const LESSON_TYPES = ['VIDEO', 'ARTICLE', 'QUIZ'];

/** Turns a YouTube or Vimeo link into provider + id + embeddable player URL. */
export function parseVideoLink(raw: string): { provider: 'youtube' | 'vimeo'; ref: string; embedUrl: string } {
  const input = String(raw || '').trim();
  if (!input) throw new BadRequestException('Video link is required for a video lesson.');
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new BadRequestException('Video link must be a full YouTube or Vimeo address.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BadRequestException('Video link must be a web address.');
  }
  const host = url.hostname.replace(/^www\.|^m\./, '').toLowerCase();
  const ytId = /^[A-Za-z0-9_-]{11}$/;

  if (host === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    if (ytId.test(id)) return { provider: 'youtube', ref: id, embedUrl: `https://www.youtube-nocookie.com/embed/${id}` };
  }
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    let id = url.searchParams.get('v') || '';
    const m = url.pathname.match(/^\/(embed|shorts|live|v)\/([A-Za-z0-9_-]{11})/);
    if (!id && m) id = m[2];
    if (ytId.test(id)) return { provider: 'youtube', ref: id, embedUrl: `https://www.youtube-nocookie.com/embed/${id}` };
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = url.pathname.match(/(?:^\/|\/video\/)(\d{5,12})(?:\/([0-9a-f]{6,20}))?/);
    if (m) {
      const hash = m[2] || url.searchParams.get('h') || '';
      return {
        provider: 'vimeo',
        ref: hash ? `${m[1]}:${hash}` : m[1],
        embedUrl: `https://player.vimeo.com/video/${m[1]}${hash ? `?h=${hash}` : ''}`,
      };
    }
  }
  throw new BadRequestException('Only YouTube (public or unlisted) and Vimeo video links are supported.');
}

@Injectable()
export class StudioService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly access: AccessService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // ------------------------------------------------------------------ actor & access

  async resolveActor(user: any): Promise<StudioActor> {
    const role = String(user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'SUPER_ADMIN') return { kind: 'superadmin', name: user?.name || user?.email || 'Super Admin' };

    if (role === 'CREATOR' && !user?.tenantId) {
      const creator = await this.prisma.contentCreator.findUnique({
        where: { id: user.creatorId || user.userId || user.id || user.sub },
        select: { id: true, name: true, tenantId: true, status: true },
      });
      if (!creator || String(creator.status).toLowerCase() !== 'active') {
        throw new ForbiddenException('Your creator account is not active.');
      }
      return { kind: 'creator', creatorId: creator.id, name: creator.name, tenantId: creator.tenantId };
    }

    const tenantId = user?.tenantId;
    const userId = user?.userId || user?.id || user?.sub;
    if (!tenantId || !userId) throw new ForbiddenException('Sign in to use the course studio.');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { lmsEnabled: true, lmsFeatures: true } });
    if (!tenant?.lmsEnabled) {
      throw new ForbiddenException({
        message: "The LMS module is not included in your institution's plan.",
        error: 'MODULE_NOT_IN_PLAN',
      });
    }
    const base = String(user?.baseRole || role).toUpperCase();
    const isAdmin = base === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    const canReview = isAdmin || (await this.access.hasAnyPermission(tenantId, userId, ['lms_courses']).catch(() => false));
    if (!isAdmin && base !== 'FACULTY' && !canReview) {
      throw new ForbiddenException('Only faculty and LMS administrators can author courses.');
    }
    return { kind: 'college', tenantId, userId, name: user?.name || user?.email || '', canReview };
  }

  private ownsCourse(actor: StudioActor, course: { creatorId: string | null; tenantId: string | null; authorUserId: string | null }) {
    if (actor.kind === 'creator') return course.creatorId === actor.creatorId;
    if (actor.kind === 'college') {
      return !course.creatorId && course.tenantId === actor.tenantId && (course.authorUserId === actor.userId || actor.canReview);
    }
    return false;
  }

  private canReviewCourse(actor: StudioActor, course: { creatorId: string | null; tenantId: string | null }) {
    if (course.creatorId || !course.tenantId) return actor.kind === 'superadmin';
    return actor.kind === 'superadmin' || (actor.kind === 'college' && actor.canReview && actor.tenantId === course.tenantId);
  }

  private async loadCourse(id: string) {
    const course = await this.prisma.lmsCourse.findUnique({
      where: { id },
      include: {
        creator: { select: { id: true, name: true, email: true } },
        tenant: { select: { id: true, name: true, code: true } },
        modules: {
          orderBy: { order: 'asc' },
          include: { lessons: { orderBy: { order: 'asc' } } },
        },
        licenses: {
          include: { tenant: { select: { id: true, name: true, code: true } } },
          orderBy: { createdAt: 'desc' },
        },
        _count: { select: { enrollments: true } },
      },
    });
    if (!course) throw new NotFoundException('Course not found.');
    return course;
  }

  private async getViewable(actor: StudioActor, id: string) {
    const course = await this.loadCourse(id);
    if (!this.ownsCourse(actor, course) && !this.canReviewCourse(actor, course)) {
      throw new ForbiddenException('You do not have access to this course.');
    }
    return course;
  }

  private async getEditable(actor: StudioActor, id: string) {
    const course = await this.loadCourse(id);
    if (!this.ownsCourse(actor, course)) throw new ForbiddenException('You can only change your own courses.');
    if (!EDITABLE.has(course.status)) {
      throw new BadRequestException(
        course.status === 'In review'
          ? 'This course is in review. Withdraw it from review to make changes.'
          : `A ${course.status.toLowerCase()} course cannot be edited.`,
      );
    }
    return course;
  }

  private async invalidate(courseId?: string) {
    await this.redis.delByPattern('lms:courses:*').catch(() => null);
    if (courseId) await this.redis.delByPattern(`lms:course:*:${courseId}`).catch(() => null);
  }

  private audit(tenantId: string | null, action: string, recordId: string, label: string) {
    if (!tenantId) return Promise.resolve();
    return (
      this.auditService
        ?.log({ tenantId, module: 'LMS', subModule: 'Course Studio', action, recordId, recordLabel: label })
        .catch(() => null) || Promise.resolve()
    );
  }

  // ------------------------------------------------------------------ courses

  async listMyCourses(actor: StudioActor, scope?: string) {
    let where: any;
    if (actor.kind === 'creator') where = { creatorId: actor.creatorId };
    else if (actor.kind === 'college') {
      where = { tenantId: actor.tenantId, creatorId: null };
      if (!(actor.canReview && scope === 'all')) where.authorUserId = actor.userId;
    } else where = {};
    const courses = await this.prisma.lmsCourse.findMany({
      where,
      include: {
        creator: { select: { id: true, name: true } },
        tenant: { select: { id: true, name: true, code: true } },
        modules: { select: { id: true, _count: { select: { lessons: true } } } },
        licenses: { where: { status: 'Active' }, select: { id: true } },
        _count: { select: { enrollments: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const completed = courses.length
      ? await this.prisma.lmsCourseEnrollment.groupBy({
          by: ['courseId'],
          where: { courseId: { in: courses.map((c) => c.id) }, status: 'COMPLETED' },
          _count: { _all: true },
        })
      : [];
    const doneMap = new Map(completed.map((c: any) => [c.courseId, c._count._all]));
    const liveIds = Array.from(new Set(courses.map((c) => c.revisionOfId).filter(Boolean))) as string[];
    const liveRows = liveIds.length
      ? await this.prisma.lmsCourse.findMany({ where: { id: { in: liveIds } }, select: { id: true, title: true } })
      : [];
    const titleById = new Map(liveRows.map((r) => [r.id, { id: r.id, title: r.title }]));
    return courses.map((c) => ({
      id: c.id,
      title: c.title,
      category: c.category,
      level: c.level,
      thumbnail: c.thumbnail,
      status: c.status,
      reviewNote: c.reviewNote,
      owner: c.tenant ? { kind: 'college', ...c.tenant } : { kind: 'platform' },
      creator: c.creator,
      modules: c.modules.length,
      lessons: c.modules.reduce((t, m) => t + m._count.lessons, 0),
      activeLicences: c.licenses.length,
      enrolments: c._count.enrollments,
      completions: doneMap.get(c.id) || 0,
      updatedAt: c.updatedAt,
      publishedAt: c.publishedAt,
      revisionOfId: c.revisionOfId,
      revisionOf: c.revisionOfId ? titleById.get(c.revisionOfId) || null : null,
    }));
  }

  async getCourse(actor: StudioActor, id: string) {
    const course = await this.getViewable(actor, id);
    const openRevision =
      course.status === 'Published'
        ? await this.prisma.lmsCourse.findFirst({
            where: { revisionOfId: course.id, status: { in: ['Draft', 'Changes requested', 'In review'] } },
            select: { id: true, status: true },
          })
        : null;
    const revisionOf = course.revisionOfId
      ? await this.prisma.lmsCourse.findUnique({ where: { id: course.revisionOfId }, select: { id: true, title: true } })
      : null;
    return {
      ...course,
      editable: this.ownsCourse(actor, course) && EDITABLE.has(course.status),
      canReview: this.canReviewCourse(actor, course),
      canStartNewVersion: this.ownsCourse(actor, course) && course.status === 'Published' && !course.revisionOfId,
      openRevision,
      revisionOf,
    };
  }

  /**
   * Start (or continue) a new version of a published course. The live course stays published;
   * the author edits a draft copy, which goes through review and is applied on approval.
   */
  async startNewVersion(actor: StudioActor, id: string) {
    const course = await this.loadCourse(id);
    if (!this.ownsCourse(actor, course)) throw new ForbiddenException('You can only change your own courses.');
    if (course.status !== 'Published') throw new BadRequestException('Only a published course can get a new version.');
    if (course.revisionOfId) throw new BadRequestException('This is already a new version of another course.');
    const open = await this.prisma.lmsCourse.findFirst({
      where: { revisionOfId: id, status: { in: ['Draft', 'Changes requested', 'In review'] } },
    });
    if (open) return open;

    const draft = await this.prisma.$transaction(async (tx) => {
      const copy = await tx.lmsCourse.create({
        data: {
          tenantId: course.tenantId,
          title: course.title,
          slug: `${course.slug}-v${Date.now().toString(36)}`.slice(0, 255),
          description: course.description,
          category: course.category,
          level: course.level,
          thumbnail: course.thumbnail,
          instructorId: course.instructorId,
          creatorId: course.creatorId,
          authorUserId: course.authorUserId,
          status: 'Draft',
          isPublished: false,
          revisionOfId: course.id,
        },
      });
      for (const m of course.modules) {
        const mod = await tx.lmsCourseModule.create({
          data: { tenantId: m.tenantId, courseId: copy.id, title: m.title, order: m.order, sourceModuleId: m.id },
        });
        for (const l of m.lessons) {
          await tx.lmsCourseLesson.create({
            data: {
              tenantId: l.tenantId,
              moduleId: mod.id,
              title: l.title,
              contentType: l.contentType,
              videoUrl: l.videoUrl,
              videoProvider: l.videoProvider,
              videoRef: l.videoRef,
              durationSec: l.durationSec,
              durationMinutes: l.durationMinutes,
              textContent: l.textContent,
              quizJson: l.quizJson === null ? undefined : (l.quizJson as any),
              order: l.order,
              sourceLessonId: l.id,
            },
          });
        }
      }
      return copy;
    });
    await this.audit(course.tenantId, 'CREATE', draft.id, `New version started: ${course.title}`);
    return draft;
  }

  /**
   * Apply an approved new version to its live course: course details, modules and lessons are
   * updated in place (same ids, so students keep their progress), new ones are added and removed
   * ones deleted. The draft copy is then removed. The live course never stops being published.
   */
  private async applyNewVersion(revision: Awaited<ReturnType<StudioService['loadCourse']>>, note: string | null) {
    const liveId = revision.revisionOfId as string;
    const live = await this.loadCourse(liveId);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.lmsCourse.update({
        where: { id: liveId },
        data: {
          title: revision.title,
          description: revision.description,
          category: revision.category,
          level: revision.level,
          thumbnail: revision.thumbnail,
          reviewNote: note,
          reviewedAt: now,
        },
      });

      const liveModuleIds = new Set(live.modules.map((m) => m.id));
      const liveLessonIds = new Set(live.modules.flatMap((m) => m.lessons.map((l) => l.id)));
      const moduleMap = new Map<string, string>();
      for (const m of revision.modules) {
        if (m.sourceModuleId && liveModuleIds.has(m.sourceModuleId)) {
          await tx.lmsCourseModule.update({ where: { id: m.sourceModuleId }, data: { title: m.title, order: m.order } });
          moduleMap.set(m.id, m.sourceModuleId);
        } else {
          const created = await tx.lmsCourseModule.create({
            data: { tenantId: live.tenantId, courseId: liveId, title: m.title, order: m.order },
          });
          moduleMap.set(m.id, created.id);
        }
      }

      const keptLessons = new Set<string>();
      for (const m of revision.modules) {
        const targetModuleId = moduleMap.get(m.id) as string;
        for (const l of m.lessons) {
          const data = {
            moduleId: targetModuleId,
            title: l.title,
            contentType: l.contentType,
            videoUrl: l.videoUrl,
            videoProvider: l.videoProvider,
            videoRef: l.videoRef,
            durationSec: l.durationSec,
            durationMinutes: l.durationMinutes,
            textContent: l.textContent,
            quizJson: l.quizJson === null ? undefined : (l.quizJson as any),
            order: l.order,
          };
          if (l.sourceLessonId && liveLessonIds.has(l.sourceLessonId) && !keptLessons.has(l.sourceLessonId)) {
            await tx.lmsCourseLesson.update({ where: { id: l.sourceLessonId }, data });
            keptLessons.add(l.sourceLessonId);
          } else {
            await tx.lmsCourseLesson.create({ data: { ...data, tenantId: live.tenantId } });
          }
        }
      }

      const removedLessons = Array.from(liveLessonIds).filter((lid) => !keptLessons.has(lid));
      if (removedLessons.length) await tx.lmsCourseLesson.deleteMany({ where: { id: { in: removedLessons } } });
      const keptModules = new Set(moduleMap.values());
      const removedModules = Array.from(liveModuleIds).filter((mid) => !keptModules.has(mid));
      if (removedModules.length) await tx.lmsCourseModule.deleteMany({ where: { id: { in: removedModules } } });

      await tx.lmsCourse.delete({ where: { id: revision.id } });
    });
    await this.invalidate(liveId);
    await this.invalidate(revision.id);
    return this.prisma.lmsCourse.findUnique({ where: { id: liveId } });
  }


  private cleanCourseFields(dto: any, partial: boolean) {
    const out: any = {};
    if (!partial || dto?.title !== undefined) {
      const title = String(dto?.title || '').trim();
      if (title.length < 3) throw new BadRequestException('Course title must be at least 3 characters.');
      out.title = title.slice(0, 255);
    }
    if (!partial || dto?.description !== undefined) {
      const description = String(dto?.description || '').trim();
      if (description.length < 20) throw new BadRequestException('Describe the course in at least 20 characters.');
      out.description = description.slice(0, 5000);
    }
    if (!partial || dto?.category !== undefined) {
      const category = String(dto?.category || '').trim();
      if (!category) throw new BadRequestException('Category is required.');
      out.category = category.slice(0, 100);
    }
    if (dto?.level !== undefined || !partial) {
      const level = String(dto?.level || 'Beginner');
      if (!['Beginner', 'Intermediate', 'Advanced'].includes(level)) {
        throw new BadRequestException('Level must be Beginner, Intermediate or Advanced.');
      }
      out.level = level;
    }
    if (dto?.thumbnail !== undefined) {
      const t = String(dto.thumbnail || '').trim();
      if (t && !/^https:\/\/\S+$/i.test(t)) throw new BadRequestException('Cover image must be an https:// link.');
      out.thumbnail = t || null;
    }
    return out;
  }

  async createCourse(actor: StudioActor, dto: any) {
    if (actor.kind === 'superadmin') throw new ForbiddenException('Super Admin reviews courses; creators write them.');
    const fields = this.cleanCourseFields(dto, false);
    const slugBase = fields.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '').slice(0, 200) || 'course';
    const slug = `${slugBase}-${Date.now().toString(36)}`;
    const created = await this.prisma.lmsCourse.create({
      data: {
        ...fields,
        slug,
        status: 'Draft',
        isPublished: false,
        tenantId: actor.kind === 'college' ? actor.tenantId : actor.tenantId,
        creatorId: actor.kind === 'creator' ? actor.creatorId : null,
        authorUserId: actor.kind === 'college' ? actor.userId : null,
      },
    });
    await this.audit(created.tenantId, 'CREATE', created.id, `Course draft: ${created.title}`);
    return created;
  }

  async updateCourse(actor: StudioActor, id: string, dto: any) {
    await this.getEditable(actor, id);
    const updated = await this.prisma.lmsCourse.update({ where: { id }, data: this.cleanCourseFields(dto, true) });
    await this.invalidate(id);
    return updated;
  }

  async deleteCourse(actor: StudioActor, id: string) {
    const course = await this.loadCourse(id);
    if (!this.ownsCourse(actor, course)) throw new ForbiddenException('You can only delete your own courses.');
    if (course.publishedAt || course._count.enrollments > 0 || course.licenses.length > 0) {
      throw new BadRequestException('A course that was published, licensed or has enrolments cannot be deleted. Archive it instead.');
    }
    await this.prisma.lmsCourse.delete({ where: { id } });
    await this.invalidate(id);
    return { deleted: true };
  }

  // ------------------------------------------------------------------ modules & lessons

  async addModule(actor: StudioActor, courseId: string, dto: any) {
    const course = await this.getEditable(actor, courseId);
    const title = String(dto?.title || '').trim();
    if (!title) throw new BadRequestException('Module title is required.');
    const order = (course.modules.reduce((m, x) => Math.max(m, x.order), 0) || 0) + 1;
    return this.prisma.lmsCourseModule.create({
      data: { courseId, tenantId: course.tenantId, title: title.slice(0, 255), order },
      include: { lessons: true },
    });
  }

  private async moduleWithCourse(moduleId: string) {
    const mod = await this.prisma.lmsCourseModule.findUnique({ where: { id: moduleId }, select: { id: true, courseId: true } });
    if (!mod) throw new NotFoundException('Module not found.');
    return mod;
  }

  async updateModule(actor: StudioActor, moduleId: string, dto: any) {
    const mod = await this.moduleWithCourse(moduleId);
    await this.getEditable(actor, mod.courseId);
    const title = String(dto?.title || '').trim();
    if (!title) throw new BadRequestException('Module title is required.');
    return this.prisma.lmsCourseModule.update({ where: { id: moduleId }, data: { title: title.slice(0, 255) } });
  }

  async deleteModule(actor: StudioActor, moduleId: string) {
    const mod = await this.moduleWithCourse(moduleId);
    await this.getEditable(actor, mod.courseId);
    await this.prisma.lmsCourseModule.delete({ where: { id: moduleId } });
    return { deleted: true };
  }

  private cleanLesson(dto: any, existing?: any) {
    const type = String(dto?.contentType ?? existing?.contentType ?? 'VIDEO').toUpperCase();
    if (!LESSON_TYPES.includes(type)) throw new BadRequestException('Lesson type must be VIDEO, ARTICLE or QUIZ.');
    const title = String(dto?.title ?? existing?.title ?? '').trim();
    if (!title) throw new BadRequestException('Lesson title is required.');
    const durationSec = Number(dto?.durationSec ?? existing?.durationSec);
    if (!Number.isInteger(durationSec) || durationSec < 30 || durationSec > 6 * 3600) {
      throw new BadRequestException('Lesson length must be between 30 seconds and 6 hours (used to track progress).');
    }
    const data: any = {
      title: title.slice(0, 255),
      contentType: type,
      durationSec,
      durationMinutes: Math.max(1, Math.ceil(durationSec / 60)),
      videoUrl: null,
      videoProvider: null,
      videoRef: null,
      textContent: null,
      quizJson: null,
    };
    if (type === 'VIDEO') {
      const link = dto?.videoLink ?? dto?.videoUrl ?? existing?.videoUrl;
      const v = parseVideoLink(link);
      data.videoUrl = v.embedUrl;
      data.videoProvider = v.provider;
      data.videoRef = v.ref;
      const notes = dto?.textContent ?? existing?.textContent;
      if (notes) data.textContent = String(notes).slice(0, 50000);
    } else if (type === 'ARTICLE') {
      const text = String(dto?.textContent ?? existing?.textContent ?? '').trim();
      if (text.length < 20) throw new BadRequestException('Article text must be at least 20 characters.');
      data.textContent = text.slice(0, 100000);
    } else {
      const quiz = dto?.quizJson ?? existing?.quizJson;
      const list = Array.isArray(quiz) ? quiz : Array.isArray(quiz?.questions) ? quiz.questions : null;
      if (!list || list.length === 0) throw new BadRequestException('A quiz needs at least one question.');
      data.quizJson = list.slice(0, 50).map((q: any, i: number) => {
        const question = String(q?.question || '').trim();
        const options = Array.isArray(q?.options) ? q.options.map((o: any) => String(o || '').trim()).filter(Boolean) : [];
        const correctIndex = Number(q?.correctIndex);
        if (!question) throw new BadRequestException(`Question ${i + 1} has no text.`);
        if (options.length < 2 || options.length > 6) throw new BadRequestException(`Question ${i + 1} needs 2 to 6 options.`);
        if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
          throw new BadRequestException(`Question ${i + 1}: mark the correct option.`);
        }
        return { question: question.slice(0, 1000), options: options.map((o: string) => o.slice(0, 500)), correctIndex };
      });
    }
    return data;
  }

  async addLesson(actor: StudioActor, moduleId: string, dto: any) {
    const mod = await this.moduleWithCourse(moduleId);
    const course = await this.getEditable(actor, mod.courseId);
    const data = this.cleanLesson(dto);
    const module = course.modules.find((m) => m.id === moduleId);
    const order = ((module?.lessons || []).reduce((m, l) => Math.max(m, l.order), 0) || 0) + 1;
    return this.prisma.lmsCourseLesson.create({ data: { ...data, moduleId, tenantId: course.tenantId, order } });
  }

  private async lessonWithCourse(lessonId: string) {
    const lesson = await this.prisma.lmsCourseLesson.findUnique({
      where: { id: lessonId },
      include: { module: { select: { courseId: true } } },
    });
    if (!lesson) throw new NotFoundException('Lesson not found.');
    return lesson;
  }

  async updateLesson(actor: StudioActor, lessonId: string, dto: any) {
    const lesson = await this.lessonWithCourse(lessonId);
    await this.getEditable(actor, lesson.module.courseId);
    const data = this.cleanLesson(dto, lesson);
    return this.prisma.lmsCourseLesson.update({ where: { id: lessonId }, data });
  }

  async deleteLesson(actor: StudioActor, lessonId: string) {
    const lesson = await this.lessonWithCourse(lessonId);
    await this.getEditable(actor, lesson.module.courseId);
    await this.prisma.lmsCourseLesson.delete({ where: { id: lessonId } });
    return { deleted: true };
  }

  /** Sets module order and lesson order (lessons may move between modules of the same course). */
  async reorder(actor: StudioActor, courseId: string, dto: { modules?: { id: string; lessonIds?: string[] }[] }) {
    const course = await this.getEditable(actor, courseId);
    const list = Array.isArray(dto?.modules) ? dto.modules : [];
    const moduleIds = new Set(course.modules.map((m) => m.id));
    const lessonIds = new Set(course.modules.flatMap((m) => m.lessons.map((l) => l.id)));
    if (list.length !== moduleIds.size || list.some((m) => !moduleIds.has(m.id))) {
      throw new BadRequestException('Send every module of the course exactly once.');
    }
    const sentLessons = list.flatMap((m) => m.lessonIds || []);
    if (sentLessons.length !== lessonIds.size || sentLessons.some((l) => !lessonIds.has(l)) || new Set(sentLessons).size !== sentLessons.length) {
      throw new BadRequestException('Send every lesson of the course exactly once.');
    }
    await this.prisma.$transaction(
      list.flatMap((m, mi) => [
        this.prisma.lmsCourseModule.update({ where: { id: m.id }, data: { order: mi + 1 } }),
        ...(m.lessonIds || []).map((lid, li) =>
          this.prisma.lmsCourseLesson.update({ where: { id: lid }, data: { moduleId: m.id, order: li + 1 } }),
        ),
      ]),
    );
    return this.getCourse(actor, courseId);
  }

  // ------------------------------------------------------------------ review workflow

  async submitForReview(actor: StudioActor, id: string) {
    const course = await this.getEditable(actor, id);
    const lessons = course.modules.flatMap((m) => m.lessons);
    if (course.modules.length === 0 || lessons.length === 0) {
      throw new BadRequestException('Add at least one module with one lesson before submitting.');
    }
    const empty = course.modules.filter((m) => m.lessons.length === 0).map((m) => m.title);
    if (empty.length) throw new BadRequestException(`These modules have no lessons: ${empty.join(', ')}.`);
    const badVideo = lessons.filter((l) => l.contentType === 'VIDEO' && (!l.videoProvider || !l.durationSec));
    if (badVideo.length) {
      throw new BadRequestException(`Re-save these video lessons with a valid link and length: ${badVideo.map((l) => l.title).join(', ')}.`);
    }
    const updated = await this.prisma.lmsCourse.update({
      where: { id },
      data: { status: 'In review', submittedAt: new Date() },
    });
    await this.audit(course.tenantId, 'UPDATE', id, `Course submitted for review: ${course.title}`);
    await this.notifyReviewers(course);
    return updated;
  }

  async withdrawFromReview(actor: StudioActor, id: string) {
    const course = await this.loadCourse(id);
    if (!this.ownsCourse(actor, course)) throw new ForbiddenException('You can only change your own courses.');
    if (course.status !== 'In review') throw new BadRequestException('Only a course in review can be withdrawn.');
    return this.prisma.lmsCourse.update({ where: { id }, data: { status: 'Draft' } });
  }

  private async notifyReviewers(course: { tenantId: string | null; creatorId: string | null; title: string; creator?: { name: string } | null }) {
    if (course.creatorId || !course.tenantId) {
      await notifySuperAdmins(
        this.prisma,
        'Course awaiting review',
        `"${course.title}"${course.creator?.name ? ` by ${course.creator.name}` : ''} was submitted for review.`,
        'lms',
      );
      return;
    }
    const admins = await this.prisma.user.findMany({
      where: { tenantId: course.tenantId, role: 'CAMPUS_ADMIN', status: 'active' },
      select: { id: true },
      take: 20,
    });
    if (!admins.length) return;
    await this.prisma.notification
      .createMany({
        data: admins.map((a) => ({
          tenantId: course.tenantId as string,
          userId: a.id,
          title: 'Course awaiting review',
          message: `"${course.title}" was submitted for review in the course studio.`,
          type: 'lms',
        })),
      })
      .catch(() => null);
  }

  async reviewQueue(actor: StudioActor) {
    let where: any;
    if (actor.kind === 'superadmin') where = { status: 'In review', creatorId: { not: null } };
    else if (actor.kind === 'college' && actor.canReview) where = { status: 'In review', tenantId: actor.tenantId, creatorId: null };
    else throw new ForbiddenException('You do not review courses.');
    return this.prisma.lmsCourse.findMany({
      where,
      include: {
        creator: { select: { id: true, name: true, email: true } },
        tenant: { select: { id: true, name: true, code: true } },
        modules: { select: { id: true, _count: { select: { lessons: true } } } },
      },
      orderBy: { submittedAt: 'asc' },
    });
  }

  async review(actor: StudioActor, id: string, dto: { decision?: string; note?: string }) {
    const course = await this.loadCourse(id);
    if (!this.canReviewCourse(actor, course)) throw new ForbiddenException('You cannot review this course.');
    if (course.status !== 'In review') throw new BadRequestException('Only a course in review can be approved or sent back.');
    const decision = String(dto?.decision || '').toLowerCase();
    const note = String(dto?.note || '').trim();
    if (decision !== 'approve' && decision !== 'changes') throw new BadRequestException('Decision must be approve or changes.');
    if (decision === 'changes' && note.length < 5) throw new BadRequestException('Tell the author what to change.');
    const now = new Date();
    if (decision === 'approve' && course.revisionOfId) {
      const live = await this.applyNewVersion(course, note || null);
      await this.audit(course.tenantId, 'APPROVE', course.revisionOfId, `New version published: ${course.title}`);
      await notifyCreator(this.prisma, course.creatorId, 'New course version published', `The new version of "${course.title}" is now live.`, 'lms');
      if (course.authorUserId && course.tenantId) {
        await this.prisma.notification
          .create({
            data: {
              tenantId: course.tenantId,
              userId: course.authorUserId,
              title: 'New course version published',
              message: `The new version of "${course.title}" is now live.`,
              type: 'lms',
            },
          })
          .catch(() => null);
      }
      return live;
    }
    const updated = await this.prisma.lmsCourse.update({
      where: { id },
      data:
        decision === 'approve'
          ? { status: 'Published', isPublished: true, reviewNote: note || null, reviewedAt: now, publishedAt: course.publishedAt || now }
          : { status: 'Changes requested', isPublished: false, reviewNote: note, reviewedAt: now },
    });
    await this.invalidate(id);
    await this.audit(course.tenantId, decision === 'approve' ? 'APPROVE' : 'REJECT', id, `Course ${decision === 'approve' ? 'published' : 'sent back'}: ${course.title}`);
    await notifyCreator(
      this.prisma,
      course.creatorId,
      decision === 'approve' ? 'Course published' : 'Course needs changes',
      decision === 'approve' ? `"${course.title}" is now published.` : `"${course.title}": ${note}`,
      decision === 'approve' ? 'lms' : 'warning',
    );
    if (course.authorUserId && course.tenantId) {
      await this.prisma.notification
        .create({
          data: {
            tenantId: course.tenantId,
            userId: course.authorUserId,
            title: decision === 'approve' ? 'Course published' : 'Course needs changes',
            message: decision === 'approve' ? `"${course.title}" is now published.` : `"${course.title}": ${note}`,
            type: 'lms',
          },
        })
        .catch(() => null);
    }
    return updated;
  }

  async archive(actor: StudioActor, id: string) {
    const course = await this.loadCourse(id);
    if (!this.ownsCourse(actor, course) && !this.canReviewCourse(actor, course)) {
      throw new ForbiddenException('You cannot archive this course.');
    }
    if (course.status !== 'Published') throw new BadRequestException('Only a published course can be archived.');
    const updated = await this.prisma.lmsCourse.update({ where: { id }, data: { status: 'Archived', isPublished: false } });
    await this.invalidate(id);
    return updated;
  }

  /** Super Admin / college reviewer reopens a published or archived course for edits (it is hidden from students meanwhile). */
  async reopen(actor: StudioActor, id: string, dto: { note?: string }) {
    const course = await this.loadCourse(id);
    if (!this.canReviewCourse(actor, course)) throw new ForbiddenException('Only the reviewer can reopen a course.');
    if (!['Published', 'Archived'].includes(course.status)) throw new BadRequestException('Only a published or archived course can be reopened.');
    const reason = String(dto?.note || '').trim() || 'Reopened for changes.';
    const updated = await this.prisma.lmsCourse.update({
      where: { id },
      data: { status: 'Changes requested', isPublished: false, reviewNote: reason },
    });
    await this.invalidate(id);
    const title = 'Course reopened for changes';
    const message = `"${course.title}" is hidden from students until it is approved again. ${reason}`;
    await notifyCreator(this.prisma, course.creatorId, title, message, 'warning');
    if (course.authorUserId && course.tenantId) {
      await this.prisma.notification
        .create({ data: { tenantId: course.tenantId, userId: course.authorUserId, title, message, type: 'warning' } })
        .catch(() => null);
    }
    return updated;
  }

  // ------------------------------------------------------------------ licences (Super Admin)

  async listLicences(actor: StudioActor, courseId: string) {
    if (actor.kind !== 'superadmin') throw new ForbiddenException('Only the Super Admin manages licences.');
    const course = await this.loadCourse(courseId);
    return course.licenses;
  }

  async grantLicence(actor: StudioActor, courseId: string, tenantId: string) {
    if (actor.kind !== 'superadmin') throw new ForbiddenException('Only the Super Admin manages licences.');
    const course = await this.loadCourse(courseId);
    if (course.status !== 'Published') throw new BadRequestException('Only a published course can be licensed.');
    if (course.tenantId && course.tenantId === tenantId) throw new BadRequestException('The course already belongs to this college.');
    const tenant = await this.prisma.tenant.findFirst({ where: { id: tenantId, deletedAt: null }, select: { id: true, name: true } });
    if (!tenant) throw new NotFoundException('College not found.');
    const licence = await this.prisma.lmsCourseLicense.upsert({
      where: { courseId_tenantId: { courseId, tenantId } },
      create: { courseId, tenantId, assignedBy: actor.name, status: 'Active' },
      update: { status: 'Active', assignedBy: actor.name },
    });
    await this.invalidate(courseId);
    await this.audit(tenantId, 'CREATE', licence.id, `Course licensed: ${course.title}`);
    await notifyCreator(this.prisma, course.creatorId, 'Course licensed to a college', `"${course.title}" is now available to ${tenant.name}.`, 'lms');
    const admins = await this.prisma.user.findMany({ where: { tenantId, role: 'CAMPUS_ADMIN', status: 'active' }, select: { id: true }, take: 20 });
    if (admins.length) {
      await this.prisma.notification
        .createMany({
          data: admins.map((a) => ({
            tenantId,
            userId: a.id,
            title: 'New LMS course available',
            message: `"${course.title}" has been added to your college's course library.`,
            type: 'lms',
          })),
        })
        .catch(() => null);
    }
    return licence;
  }

  async revokeLicence(actor: StudioActor, licenceId: string) {
    if (actor.kind !== 'superadmin') throw new ForbiddenException('Only the Super Admin manages licences.');
    const lic = await this.prisma.lmsCourseLicense.findUnique({ where: { id: licenceId } });
    if (!lic) throw new NotFoundException('Licence not found.');
    const updated = await this.prisma.lmsCourseLicense.update({ where: { id: licenceId }, data: { status: 'Revoked' } });
    await this.invalidate(lic.courseId);
    const course = await this.prisma.lmsCourse.findUnique({ where: { id: lic.courseId }, select: { title: true, creatorId: true } });
    const college = await this.prisma.tenant.findUnique({ where: { id: lic.tenantId }, select: { name: true } });
    await notifyCreator(this.prisma, course?.creatorId, 'Course licence ended', `"${course?.title || 'Your course'}" is no longer available to ${college?.name || 'a college'}.`, 'info');
    return updated;
  }

  // ------------------------------------------------------------------ analytics

  /** Enrolments and completion per college. No student names or contact details. */
  async analytics(actor: StudioActor, courseId: string) {
    const course = await this.getViewable(actor, courseId);
    const rows = await this.prisma.lmsCourseEnrollment.groupBy({
      by: ['tenantId', 'status'],
      where: { courseId },
      _count: { _all: true },
      _avg: { progressPct: true },
    });
    const tenantIds = Array.from(new Set(rows.map((r) => r.tenantId)));
    const tenants = tenantIds.length
      ? await this.prisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true, code: true } })
      : [];
    const byTenant = new Map<string, any>();
    for (const r of rows) {
      const t = byTenant.get(r.tenantId) || { enrolments: 0, completed: 0, progressSum: 0 };
      t.enrolments += r._count._all;
      if (r.status === 'COMPLETED') t.completed += r._count._all;
      t.progressSum += Number(r._avg.progressPct || 0) * r._count._all;
      byTenant.set(r.tenantId, t);
    }
    const colleges = tenants.map((t) => {
      const v = byTenant.get(t.id);
      return {
        college: t.name,
        code: t.code,
        enrolments: v.enrolments,
        completed: v.completed,
        completionPct: v.enrolments ? Math.round((v.completed / v.enrolments) * 1000) / 10 : 0,
        averageProgressPct: v.enrolments ? Math.round((v.progressSum / v.enrolments) * 10) / 10 : 0,
      };
    });
    const total = colleges.reduce((s, c) => s + c.enrolments, 0);
    const done = colleges.reduce((s, c) => s + c.completed, 0);
    return {
      course: { id: course.id, title: course.title, status: course.status },
      activeLicences: course.licenses.filter((l) => l.status === 'Active').length,
      totals: { enrolments: total, completed: done, completionPct: total ? Math.round((done / total) * 1000) / 10 : 0 },
      colleges,
    };
  }

  // ------------------------------------------------------------------ Super Admin: colleges for licensing
  async collegesForLicensing(actor: StudioActor) {
    if (actor.kind !== 'superadmin') throw new ForbiddenException('Only the Super Admin manages licences.');
    return this.prisma.tenant.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, code: true, lmsEnabled: true, lmsFeatures: true },
      orderBy: { name: 'asc' },
    });
  }
}
