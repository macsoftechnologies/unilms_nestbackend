import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';

const ALLOWED_STATUSES = new Set(['EMPLOYED', 'HIGHER_STUDIES', 'ENTREPRENEUR', 'OTHER', 'UNKNOWN']);
const ALLOWED_CONTRIB_TYPES = new Set(['MONETARY', 'IN_KIND', 'LECTURE', 'MENTORING']);

@Injectable()
export class AlumniService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, body: any) {
    const passingYear = Number(body?.passingYear);
    if (!body?.passingYear || !Number.isFinite(passingYear) || passingYear < 1950 || passingYear > 2100) {
      throw new BadRequestException('Valid passingYear is required.');
    }
    let studentId = body?.studentId ? String(body.studentId).trim() : '';
    let programId = body?.programId ? String(body.programId).trim() : '';

    if (!studentId && (body?.rollNumber || body?.email)) {
      const stu = await this.prisma.studentProfile.findFirst({
        where: {
          tenantId,
          OR: [
            ...(body?.rollNumber ? [{ rollNumber: String(body.rollNumber).trim() }] : []),
            ...(body?.email ? [{ email: String(body.email).trim() }] : []),
          ],
        },
        select: { id: true, programId: true },
      });
      if (stu) {
        studentId = stu.id;
        if (!programId && stu.programId) programId = stu.programId;
      }
    }
    if (!studentId) {
      throw new BadRequestException('Select an existing student or provide a matching Roll Number / Email.');
    }
    await assertSameTenant(this.prisma, tenantId, [
      ['studentProfile', studentId, 'Student'],
      ...(programId ? [['program', programId, 'Program'] as [string, string, string]] : []),
    ]);
    if (!programId) {
      const stu = await this.prisma.studentProfile.findFirst({ where: { id: studentId, tenantId }, select: { programId: true } });
      if (stu?.programId) programId = stu.programId;
    }
    if (!programId) {
      throw new BadRequestException('programId is required to register an alumni profile.');
    }

    const existing = await this.prisma.alumniProfile.findFirst({
      where: { tenantId, studentId },
    });
    const statusVal = body?.status ? String(body.status).toUpperCase() : 'UNKNOWN';
    if (existing) {
      return this.prisma.alumniProfile.update({
        where: { id: existing.id },
        data: {
          passingYear,
          status: statusVal,
          organisation: body?.organisation ? String(body.organisation).trim() : null,
          role: body?.roleTitle || body?.role ? String(body.roleTitle || body.role).trim() : null,
          city: body?.city ? String(body.city).trim() : null,
        },
      });
    }

    return this.prisma.alumniProfile.create({
      data: {
        tenantId,
        studentId,
        programId,
        passingYear,
        status: statusVal,
        organisation: body?.organisation ? String(body.organisation).trim() : null,
        role: body?.roleTitle || body?.role ? String(body.roleTitle || body.role).trim() : null,
        city: body?.city ? String(body.city).trim() : null,
      },
    });
  }

  async findAll(tenantId: string, query: any) {
    const where: any = { tenantId };
    if (query?.passingYear || query?.year) {
      const y = Number(query.passingYear || query.year);
      if (Number.isFinite(y)) where.passingYear = y;
    }
    if (query?.programId) where.programId = String(query.programId);
    if (query?.status) where.status = String(query.status).toUpperCase();
    if (query?.organisation && String(query.organisation).trim()) {
      where.organisation = { contains: String(query.organisation).trim(), mode: 'insensitive' };
    }
    if (query?.search && String(query.search).trim()) {
      const q = String(query.search).trim();
      where.OR = [
        { organisation: { contains: q, mode: 'insensitive' } },
        { role: { contains: q, mode: 'insensitive' } },
        { city: { contains: q, mode: 'insensitive' } },
        { student: { rollNumber: { contains: q, mode: 'insensitive' } } },
        { student: { firstName: { contains: q, mode: 'insensitive' } } },
        { student: { lastName: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const paged = isPagedRequest(query);
    const { page, pageSize, skip, take } = parsePaging(query, ['passingYear', 'updatedAt'], 'passingYear:desc');

    const [rows, total] = await Promise.all([
      this.prisma.alumniProfile.findMany({
        where,
        include: {
          student: {
            select: {
              id: true,
              rollNumber: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
            },
          },
          program: { select: { id: true, code: true, name: true } },
          _count: { select: { contributions: true } },
        },
        orderBy: [{ passingYear: 'desc' }, { updatedAt: 'desc' }],
        ...(paged ? { skip, take } : {}),
      }),
      this.prisma.alumniProfile.count({ where }),
    ]);

    const items = rows.map((a) => ({
      ...a,
      name: `${a.student.firstName} ${a.student.lastName || ''}`.trim(),
      rollNumber: a.student.rollNumber,
      email: a.student.email,
      phone: a.student.phone,
      contributionCount: a._count.contributions,
    }));

    return paged ? pagedResult(items, total, page, pageSize) : items;
  }

  async getMyProfile(tenantId: string, user: any) {
    const userId = user?.id || user?.userId || user?.sub;
    const student = await this.prisma.studentProfile.findFirst({
      where: { tenantId, userId },
      include: {
        program: { select: { id: true, code: true, name: true } },
        alumniProfile: {
          include: {
            contributions: { orderBy: { date: 'desc' } },
          },
        },
      },
    });
    if (!student) {
      throw new NotFoundException('Student profile not found.');
    }
    if (student.status !== 'Graduated' && !student.alumniProfile) {
      throw new ForbiddenException('Alumni profile is only available for graduated students.');
    }

    if (!student.alumniProfile) {
      const created = await this.prisma.alumniProfile.create({
        data: {
          tenantId,
          studentId: student.id,
          passingYear: new Date().getFullYear(),
          programId: student.programId,
          status: 'UNKNOWN',
        },
        include: { contributions: true },
      });
      return {
        ...created,
        name: `${student.firstName} ${student.lastName || ''}`.trim(),
        rollNumber: student.rollNumber,
        program: student.program,
      };
    }

    return {
      ...student.alumniProfile,
      contributions: student.alumniProfile.contributions.map((c) => ({
        ...c,
        amount: c.amount !== null ? Number(c.amount) : null,
      })),
      name: `${student.firstName} ${student.lastName || ''}`.trim(),
      rollNumber: student.rollNumber,
      program: student.program,
    };
  }

  async updateMyProfile(tenantId: string, body: any, user: any) {
    const profile = await this.getMyProfile(tenantId, user);
    const data: any = {};
    if (body?.status !== undefined) {
      const status = String(body.status).toUpperCase();
      if (!ALLOWED_STATUSES.has(status)) throw new BadRequestException('Invalid alumni status.');
      data.status = status;
    }
    if (body?.organisation !== undefined) {
      data.organisation = body.organisation ? String(body.organisation).trim() : null;
    }
    if (body?.role !== undefined) {
      data.role = body.role ? String(body.role).trim() : null;
    }
    if (body?.city !== undefined) {
      data.city = body.city ? String(body.city).trim() : null;
    }
    if (body?.linkedinUrl !== undefined) {
      data.linkedinUrl = body.linkedinUrl ? String(body.linkedinUrl).trim() : null;
    }

    return this.prisma.alumniProfile.update({
      where: { id: profile.id },
      data,
    });
  }

  async getProgression(tenantId: string, passingYear?: string) {
    const where: any = { tenantId };
    if (passingYear) {
      const y = Number(passingYear);
      if (Number.isFinite(y)) where.passingYear = y;
    }

    const [profiles, contributions] = await Promise.all([
      this.prisma.alumniProfile.findMany({
        where,
        select: { status: true, passingYear: true },
      }),
      this.prisma.alumniContribution.findMany({
        where: { tenantId },
        select: { amount: true, type: true },
      }),
    ]);

    const total = profiles.length;
    const counts: Record<string, number> = {
      EMPLOYED: 0,
      HIGHER_STUDIES: 0,
      ENTREPRENEUR: 0,
      OTHER: 0,
      UNKNOWN: 0,
    };
    for (const p of profiles) {
      counts[p.status] = (counts[p.status] || 0) + 1;
    }

    const pct = (n: number) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);
    const totalMonetary = contributions.reduce((sum, c) => sum + (Number(c.amount) || 0), 0);

    return {
      passingYear: passingYear ? Number(passingYear) : 'ALL',
      totalAlumni: total,
      counts,
      employedPct: pct(counts.EMPLOYED),
      higherStudiesPct: pct(counts.HIGHER_STUDIES),
      entrepreneurPct: pct(counts.ENTREPRENEUR),
      knownProgressionPct: pct(counts.EMPLOYED + counts.HIGHER_STUDIES + counts.ENTREPRENEUR),
      contributionCount: contributions.length,
      totalMonetaryContribution: Math.round(totalMonetary * 100) / 100,
    };
  }

  async getContributions(tenantId: string, query: any) {
    const where: any = { tenantId };
    if (query?.alumniId) where.alumniId = String(query.alumniId);
    if (query?.type) where.type = String(query.type).toUpperCase();

    const rows = await this.prisma.alumniContribution.findMany({
      where,
      include: {
        alumni: {
          include: {
            student: { select: { rollNumber: true, firstName: true, lastName: true } },
            program: { select: { code: true, name: true } },
          },
        },
      },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    });

    return rows.map((c) => ({
      ...c,
      amount: c.amount !== null ? Number(c.amount) : null,
      alumniName: `${c.alumni.student.firstName} ${c.alumni.student.lastName || ''}`.trim(),
      rollNumber: c.alumni.student.rollNumber,
      passingYear: c.alumni.passingYear,
    }));
  }

  async createContribution(tenantId: string, body: any) {
    const alumniId = String(body?.alumniId || '');
    const alumni = await this.prisma.alumniProfile.findFirst({ where: { id: alumniId, tenantId } });
    if (!alumni) throw new NotFoundException('Alumni profile not found.');

    const type = String(body?.type || 'MONETARY').toUpperCase();
    if (!ALLOWED_CONTRIB_TYPES.has(type)) {
      throw new BadRequestException('Invalid contribution type.');
    }
    const date = body?.date ? new Date(body.date) : new Date();
    if (Number.isNaN(date.getTime())) throw new BadRequestException('Invalid contribution date.');

    return this.prisma.alumniContribution.create({
      data: {
        tenantId,
        alumniId,
        date,
        type,
        amount: body?.amount !== undefined && body?.amount !== '' ? Number(body.amount) : null,
        description: body?.description ? String(body.description).trim() : null,
      },
    });
  }

  async deleteContribution(tenantId: string, id: string) {
    const existing = await this.prisma.alumniContribution.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Contribution not found.');
    await this.prisma.alumniContribution.delete({ where: { id } });
    return { deleted: true };
  }
}
