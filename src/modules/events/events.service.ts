import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';

const ALLOWED_TYPES = new Set([
  'SEMINAR',
  'WORKSHOP',
  'FDP',
  'EXTENSION',
  'NSS',
  'NCC',
  'CULTURAL',
  'SPORTS',
  'INDUSTRIAL_VISIT',
  'GUEST_LECTURE',
  'OTHER',
]);

const ALLOWED_ROLES = new Set(['PARTICIPANT', 'ORGANISER', 'VOLUNTEER', 'WINNER']);

@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  private isAdminUser(user: any): boolean {
    const baseRole = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const effectiveRole = String(user?.role || '').toUpperCase().replace(/-/g, '_');
    return (
      baseRole === 'SUPER_ADMIN' ||
      baseRole === 'CAMPUS_ADMIN' ||
      Boolean(user?.isOrgAdmin) ||
      Boolean(user?.actingAsAdmin) ||
      (effectiveRole === 'CAMPUS_ADMIN' && baseRole === 'STAFF')
    );
  }

  private async assertCanManageEvent(tenantId: string, event: any, user: any) {
    if (this.isAdminUser(user)) return;
    const userId = user?.id || user?.userId || user?.sub;
    if (event.createdBy && userId && event.createdBy === userId) return;
    if (event.departmentId && userId) {
      const staff = await this.prisma.staffProfile.findFirst({
        where: { tenantId, userId },
        select: { id: true },
      });
      if (staff) {
        const hodDept = await this.prisma.department.findFirst({
          where: { tenantId, id: event.departmentId, headStaffId: staff.id },
          select: { id: true },
        });
        if (hodDept) return;
      }
    }
    throw new ForbiddenException('Only the event creator, department HOD, or an administrator can modify this event.');
  }

  async findAll(tenantId: string, query: any) {
    const where: any = { tenantId };
    if (query?.type) where.type = String(query.type).toUpperCase();
    if (query?.departmentId) where.departmentId = String(query.departmentId);
    if (query?.academicYear) where.academicYear = String(query.academicYear);
    if (query?.status) where.status = String(query.status).toUpperCase();
    if (query?.search && String(query.search).trim()) {
      const q = String(query.search).trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { venue: { contains: q, mode: 'insensitive' } },
        { resourcePerson: { contains: q, mode: 'insensitive' } },
      ];
    }

    const paged = isPagedRequest(query);
    const { page, pageSize, skip, take } = parsePaging(query, ['startDate', 'title', 'createdAt'], 'startDate:desc');

    const [rows, total] = await Promise.all([
      this.prisma.institutionEvent.findMany({
        where,
        include: {
          department: { select: { id: true, code: true, name: true } },
          _count: { select: { participants: true } },
        },
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        ...(paged ? { skip, take } : {}),
      }),
      this.prisma.institutionEvent.count({ where }),
    ]);

    const items = rows.map((e) => ({
      ...e,
      budget: e.budget !== null ? Number(e.budget) : null,
      participantCount: e._count.participants,
    }));

    return paged ? pagedResult(items, total, page, pageSize) : items;
  }

  async getSummary(tenantId: string, year?: string) {
    const where: any = { tenantId };
    if (year) where.academicYear = String(year);

    const events = await this.prisma.institutionEvent.findMany({
      where,
      select: {
        id: true,
        type: true,
        status: true,
        studentCount: true,
        staffCount: true,
        externalCount: true,
        academicYear: true,
      },
    });

    const byType: Record<string, { count: number; studentCount: number; staffCount: number }> = {};
    let totalStudents = 0;
    let totalStaff = 0;
    let totalExternal = 0;
    let approvedCount = 0;

    for (const ev of events) {
      if (ev.status === 'APPROVED') approvedCount += 1;
      totalStudents += ev.studentCount || 0;
      totalStaff += ev.staffCount || 0;
      totalExternal += ev.externalCount || 0;
      const t = ev.type;
      if (!byType[t]) byType[t] = { count: 0, studentCount: 0, staffCount: 0 };
      byType[t].count += 1;
      byType[t].studentCount += ev.studentCount || 0;
      byType[t].staffCount += ev.staffCount || 0;
    }

    return {
      academicYear: year || 'ALL',
      totalEvents: events.length,
      approvedEvents: approvedCount,
      extensionNssNccCount: events.filter((e) => ['EXTENSION', 'NSS', 'NCC'].includes(e.type)).length,
      totalStudents,
      totalStaff,
      totalExternal,
      byType,
    };
  }

  async getStudentActivities(tenantId: string, studentId: string, user?: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    if (role === 'STUDENT') {
      const userId = user?.id || user?.userId || user?.sub;
      const ownStudent = userId
        ? await this.prisma.studentProfile.findFirst({
            where: { tenantId, userId },
            select: { id: true },
          })
        : null;
      if (!ownStudent || ownStudent.id !== studentId) {
        throw new ForbiddenException('Students can only view their own activities.');
      }
    }

    const rows = await this.prisma.eventParticipant.findMany({
      where: {
        studentId,
        event: { tenantId },
      },
      include: {
        event: {
          include: {
            department: { select: { id: true, code: true, name: true } },
          },
        },
      },
      orderBy: { event: { startDate: 'desc' } },
    });

    return rows.map((r) => ({
      participantId: r.id,
      role: r.role,
      eventId: r.event.id,
      title: r.event.title,
      type: r.event.type,
      startDate: r.event.startDate,
      endDate: r.event.endDate,
      venue: r.event.venue,
      academicYear: r.event.academicYear,
      status: r.event.status,
      department: r.event.department,
    }));
  }

  async findOne(tenantId: string, id: string) {
    const ev = await this.prisma.institutionEvent.findFirst({
      where: { id, tenantId },
      include: {
        department: { select: { id: true, code: true, name: true } },
        participants: {
          include: {
            student: {
              select: {
                id: true,
                rollNumber: true,
                firstName: true,
                lastName: true,
                cohort: { select: { name: true } },
                section: { select: { name: true } },
              },
            },
            staff: {
              select: {
                id: true,
                employeeCode: true,
                firstName: true,
                lastName: true,
                designation: true,
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!ev) throw new NotFoundException('Event not found.');
    return {
      ...ev,
      budget: ev.budget !== null ? Number(ev.budget) : null,
    };
  }

  async create(tenantId: string, body: any, user?: any) {
    const title = String(body?.title || '').trim();
    if (!title) throw new BadRequestException('Event title is required.');

    const type = String(body?.type || 'SEMINAR').toUpperCase();
    if (!ALLOWED_TYPES.has(type)) throw new BadRequestException('Invalid event type.');

    const startDate = body?.startDate ? new Date(body.startDate) : null;
    if (!startDate || Number.isNaN(startDate.getTime())) {
      throw new BadRequestException('Valid start date is required.');
    }
    const endDate = body?.endDate ? new Date(body.endDate) : null;
    if (endDate && Number.isNaN(endDate.getTime())) {
      throw new BadRequestException('Invalid end date.');
    }

    const academicYear = String(body?.academicYear || '').trim();
    if (!academicYear) throw new BadRequestException('Academic year is required.');

    const created = await this.prisma.institutionEvent.create({
      data: {
        tenantId,
        title,
        type,
        departmentId: body?.departmentId ? String(body.departmentId) : null,
        startDate,
        endDate,
        venue: body?.venue ? String(body.venue).trim() : null,
        resourcePerson: body?.resourcePerson ? String(body.resourcePerson).trim() : null,
        collaborator: body?.collaborator ? String(body.collaborator).trim() : null,
        studentCount: Math.max(0, Number(body?.studentCount) || 0),
        staffCount: Math.max(0, Number(body?.staffCount) || 0),
        externalCount: Math.max(0, Number(body?.externalCount) || 0),
        budget: body?.budget !== undefined && body?.budget !== '' ? Number(body.budget) : null,
        reportText: body?.reportText ? String(body.reportText).trim() : null,
        fileIds: Array.isArray(body?.fileIds) ? body.fileIds.map(String) : [],
        status: ['PLANNED', 'COMPLETED'].includes(String(body?.status || '').toUpperCase())
          ? String(body.status).toUpperCase()
          : 'PLANNED',
        createdBy: user?.id || user?.userId || user?.sub || null,
        academicYear,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Events',
      subModule: 'InstitutionEvent',
      action: 'CREATE',
      recordId: created.id,
      newValue: { title: created.title, type: created.type, academicYear: created.academicYear },
      ...(user?.email || user?.name ? { performedBy: user?.email || user?.name } : {}),
    });
    return created;
  }

  async update(tenantId: string, id: string, body: any, user?: any) {
    const existing = await this.prisma.institutionEvent.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Event not found.');
    if (user) await this.assertCanManageEvent(tenantId, existing, user);

    const data: any = {};
    if (body?.title !== undefined) {
      const t = String(body.title).trim();
      if (!t) throw new BadRequestException('Event title cannot be empty.');
      data.title = t;
    }
    if (body?.type !== undefined) {
      const tp = String(body.type).toUpperCase();
      if (!ALLOWED_TYPES.has(tp)) throw new BadRequestException('Invalid event type.');
      data.type = tp;
    }
    if (body?.departmentId !== undefined) data.departmentId = body.departmentId || null;
    if (body?.startDate !== undefined) data.startDate = new Date(body.startDate);
    if (body?.endDate !== undefined) data.endDate = body.endDate ? new Date(body.endDate) : null;
    if (body?.venue !== undefined) data.venue = body.venue ? String(body.venue).trim() : null;
    if (body?.resourcePerson !== undefined) {
      data.resourcePerson = body.resourcePerson ? String(body.resourcePerson).trim() : null;
    }
    if (body?.collaborator !== undefined) {
      data.collaborator = body.collaborator ? String(body.collaborator).trim() : null;
    }
    if (body?.studentCount !== undefined) data.studentCount = Math.max(0, Number(body.studentCount) || 0);
    if (body?.staffCount !== undefined) data.staffCount = Math.max(0, Number(body.staffCount) || 0);
    if (body?.externalCount !== undefined) data.externalCount = Math.max(0, Number(body.externalCount) || 0);
    if (body?.budget !== undefined) {
      data.budget = body.budget !== '' && body.budget !== null ? Number(body.budget) : null;
    }
    if (body?.reportText !== undefined) {
      data.reportText = body.reportText ? String(body.reportText).trim() : null;
    }
    if (body?.academicYear !== undefined) data.academicYear = String(body.academicYear).trim();
    if (body?.status !== undefined && ['PLANNED', 'COMPLETED'].includes(String(body.status).toUpperCase())) {
      data.status = String(body.status).toUpperCase();
    }

    return this.prisma.institutionEvent.update({ where: { id }, data });
  }

  async remove(tenantId: string, id: string) {
    const existing = await this.prisma.institutionEvent.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Event not found.');
    await this.prisma.institutionEvent.delete({ where: { id } });
    return { deleted: true };
  }

  async addParticipants(tenantId: string, eventId: string, body: any, user?: any) {
    const ev = await this.prisma.institutionEvent.findFirst({ where: { id: eventId, tenantId } });
    if (!ev) throw new NotFoundException('Event not found.');
    if (user) await this.assertCanManageEvent(tenantId, ev, user);

    const role = String(body?.role || 'PARTICIPANT').toUpperCase();
    if (!ALLOWED_ROLES.has(role)) throw new BadRequestException('Invalid participant role.');

    let studentIds: string[] = Array.isArray(body?.studentIds) ? body.studentIds.map(String) : [];
    const staffIds: string[] = Array.isArray(body?.staffIds) ? body.staffIds.map(String) : [];

    if (body?.cohortId || body?.sectionId) {
      const batchStudents = await this.prisma.studentProfile.findMany({
        where: {
          tenantId,
          status: 'Active',
          ...(body.cohortId ? { cohortId: String(body.cohortId) } : {}),
          ...(body.sectionId ? { sectionId: String(body.sectionId) } : {}),
        },
        select: { id: true },
      });
      studentIds = Array.from(new Set([...studentIds, ...batchStudents.map((s) => s.id)]));
    }

    if (studentIds.length === 0 && staffIds.length === 0) {
      throw new BadRequestException('Select students, staff, or a batch/section to add.');
    }

    const existing = await this.prisma.eventParticipant.findMany({
      where: { eventId },
      select: { studentId: true, staffId: true },
    });
    const existingStudents = new Set(existing.map((e) => e.studentId).filter(Boolean));
    const existingStaff = new Set(existing.map((e) => e.staffId).filter(Boolean));

    const toCreate: Array<{ eventId: string; studentId?: string; staffId?: string; role: string }> = [];
    for (const sid of studentIds) {
      if (!existingStudents.has(sid)) {
        toCreate.push({ eventId, studentId: sid, role });
      }
    }
    for (const stid of staffIds) {
      if (!existingStaff.has(stid)) {
        toCreate.push({ eventId, staffId: stid, role });
      }
    }

    if (toCreate.length > 0) {
      await this.prisma.eventParticipant.createMany({ data: toCreate });
    }

    const [studentTotal, staffTotal] = await Promise.all([
      this.prisma.eventParticipant.count({ where: { eventId, studentId: { not: null } } }),
      this.prisma.eventParticipant.count({ where: { eventId, staffId: { not: null } } }),
    ]);

    await this.prisma.institutionEvent.update({
      where: { id: eventId },
      data: {
        studentCount: Math.max(ev.studentCount, studentTotal),
        staffCount: Math.max(ev.staffCount, staffTotal),
      },
    });

    return { added: toCreate.length, studentTotal, staffTotal };
  }

  async removeParticipant(tenantId: string, eventId: string, participantId: string, user?: any) {
    const ev = await this.prisma.institutionEvent.findFirst({ where: { id: eventId, tenantId } });
    if (!ev) throw new NotFoundException('Event not found.');
    if (user) await this.assertCanManageEvent(tenantId, ev, user);

    const existing = await this.prisma.eventParticipant.findFirst({
      where: { id: participantId, eventId },
    });
    if (!existing) throw new NotFoundException('Participant not found.');

    await this.prisma.eventParticipant.delete({ where: { id: participantId } });

    const [studentTotal, staffTotal] = await Promise.all([
      this.prisma.eventParticipant.count({ where: { eventId, studentId: { not: null } } }),
      this.prisma.eventParticipant.count({ where: { eventId, staffId: { not: null } } }),
    ]);
    await this.prisma.institutionEvent.update({
      where: { id: eventId },
      data: { studentCount: studentTotal, staffCount: staffTotal },
    });

    return { removed: true };
  }

  async approve(tenantId: string, id: string, user: any) {
    const ev = await this.prisma.institutionEvent.findFirst({ where: { id, tenantId } });
    if (!ev) throw new NotFoundException('Event not found.');
    const userId = user?.id || user?.userId || user?.sub || null;
    return this.prisma.institutionEvent.update({
      where: { id },
      data: { status: 'APPROVED', approvedBy: userId },
    });
  }
}
