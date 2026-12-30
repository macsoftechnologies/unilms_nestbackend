import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';

const ALLOWED_TYPES = new Set([
  'JOURNAL',
  'CONFERENCE',
  'BOOK',
  'CHAPTER',
  'PATENT_FILED',
  'PATENT_GRANTED',
  'FUNDED_PROJECT',
  'CONSULTANCY',
  'PHD_GUIDED',
  'AWARD',
  'FDP_ATTENDED',
  'FDP_ORGANISED',
]);

const ALLOWED_INDEXING = new Set(['SCOPUS', 'WOS', 'UGC_CARE', 'OTHER', 'NONE']);

@Injectable()
export class ResearchService {
  constructor(private readonly prisma: PrismaService) {}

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

  private async resolveStaff(tenantId: string, user: any) {
    const userId = user?.id || user?.userId || user?.sub;
    if (!userId) return null;
    return this.prisma.staffProfile.findFirst({
      where: { tenantId, userId },
      select: { id: true, firstName: true, lastName: true, employeeCode: true, departmentId: true },
    });
  }

  private validatePayload(body: any, isCreate: boolean) {
    const data: any = {};
    if (isCreate || body?.type !== undefined) {
      const type = String(body?.type || '').toUpperCase();
      if (!ALLOWED_TYPES.has(type)) throw new BadRequestException('Invalid research output type.');
      data.type = type;
    }
    if (isCreate || body?.title !== undefined) {
      const title = String(body?.title || '').trim();
      if (!title) throw new BadRequestException('Title is required.');
      data.title = title;
    }
    if (isCreate || body?.academicYear !== undefined) {
      const academicYear = String(body?.academicYear || '').trim();
      if (!academicYear) throw new BadRequestException('Academic year is required.');
      data.academicYear = academicYear;
    }
    if (body?.indexing !== undefined) {
      const indexing = String(body.indexing || 'NONE').toUpperCase();
      if (!ALLOWED_INDEXING.has(indexing)) throw new BadRequestException('Invalid indexing value.');
      data.indexing = indexing;
    }
    if (body?.venue !== undefined) data.venue = body.venue ? String(body.venue).trim() : null;
    if (body?.issnIsbn !== undefined) data.issnIsbn = body.issnIsbn ? String(body.issnIsbn).trim() : null;
    if (body?.publishedOn !== undefined) {
      data.publishedOn = body.publishedOn ? new Date(body.publishedOn) : null;
    }
    if (body?.coAuthors !== undefined) data.coAuthors = body.coAuthors ? String(body.coAuthors).trim() : null;
    if (body?.doiUrl !== undefined) data.doiUrl = body.doiUrl ? String(body.doiUrl).trim() : null;
    if (body?.amount !== undefined) {
      data.amount = body.amount !== '' && body.amount !== null ? Number(body.amount) : null;
    }
    if (body?.agency !== undefined) data.agency = body.agency ? String(body.agency).trim() : null;
    if (body?.fileIds !== undefined && Array.isArray(body.fileIds)) {
      data.fileIds = body.fileIds.map(String);
    }
    return data;
  }

  async getMyResearch(tenantId: string, query: any, user: any) {
    const staff = await this.resolveStaff(tenantId, user);
    if (!staff) return [];

    const where: any = { tenantId, staffId: staff.id };
    if (query?.type) where.type = String(query.type).toUpperCase();
    if (query?.academicYear) where.academicYear = String(query.academicYear);
    if (query?.status) where.status = String(query.status).toUpperCase();

    const rows = await this.prisma.researchOutput.findMany({
      where,
      orderBy: [{ publishedOn: 'desc' }, { createdAt: 'desc' }],
    });

    return rows.map((r) => ({
      ...r,
      amount: r.amount !== null ? Number(r.amount) : null,
    }));
  }

  async createMyResearch(tenantId: string, body: any, user: any) {
    const staff = await this.resolveStaff(tenantId, user);
    if (!staff) {
      throw new ForbiddenException('Only staff/faculty with a staff profile can submit research outputs.');
    }
    const data = this.validatePayload(body, true);
    return this.prisma.researchOutput.create({
      data: {
        tenantId,
        staffId: staff.id,
        status: 'SUBMITTED',
        ...data,
      },
    });
  }

  async updateMyResearch(tenantId: string, id: string, body: any, user: any) {
    const staff = await this.resolveStaff(tenantId, user);
    const existing = await this.prisma.researchOutput.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Research record not found.');
    if (!this.isAdminUser(user) && existing.staffId !== staff?.id) {
      throw new ForbiddenException('You can only edit your own research entries.');
    }
    if (existing.status === 'VERIFIED' && !this.isAdminUser(user)) {
      throw new BadRequestException('Verified entries cannot be edited.');
    }

    const data = this.validatePayload(body, false);
    // Re-submit on edit if previously rejected
    if (existing.status === 'REJECTED') {
      data.status = 'SUBMITTED';
      data.remarks = null;
    }

    return this.prisma.researchOutput.update({ where: { id }, data });
  }

  async deleteMyResearch(tenantId: string, id: string, user: any) {
    const staff = await this.resolveStaff(tenantId, user);
    const existing = await this.prisma.researchOutput.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Research record not found.');
    if (!this.isAdminUser(user) && existing.staffId !== staff?.id) {
      throw new ForbiddenException('You can only delete your own research entries.');
    }
    if (existing.status === 'VERIFIED' && !this.isAdminUser(user)) {
      throw new BadRequestException('Verified entries cannot be deleted.');
    }

    await this.prisma.researchOutput.delete({ where: { id } });
    return { deleted: true };
  }

  async findAll(tenantId: string, query: any) {
    const where: any = { tenantId };
    if (query?.type) where.type = String(query.type).toUpperCase();
    if (query?.year || query?.academicYear) {
      where.academicYear = String(query.year || query.academicYear);
    }
    if (query?.status) where.status = String(query.status).toUpperCase();
    if (query?.departmentId) {
      where.staff = { departmentId: String(query.departmentId) };
    }
    if (query?.search && String(query.search).trim()) {
      const q = String(query.search).trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { venue: { contains: q, mode: 'insensitive' } },
        { staff: { firstName: { contains: q, mode: 'insensitive' } } },
        { staff: { lastName: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const paged = isPagedRequest(query);
    const { page, pageSize, skip, take } = parsePaging(query, ['createdAt', 'publishedOn', 'title'], 'createdAt:desc');

    const [rows, total] = await Promise.all([
      this.prisma.researchOutput.findMany({
        where,
        include: {
          staff: {
            select: {
              id: true,
              employeeCode: true,
              firstName: true,
              lastName: true,
              designation: true,
              department: { select: { id: true, code: true, name: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }],
        ...(paged ? { skip, take } : {}),
      }),
      this.prisma.researchOutput.count({ where }),
    ]);

    const items = rows.map((r) => ({
      ...r,
      amount: r.amount !== null ? Number(r.amount) : null,
      facultyName: `${r.staff.firstName} ${r.staff.lastName || ''}`.trim(),
    }));

    return paged ? pagedResult(items, total, page, pageSize) : items;
  }

  async verify(tenantId: string, id: string, body: any, user: any) {
    const existing = await this.prisma.researchOutput.findFirst({
      where: { id, tenantId },
      include: { staff: { select: { id: true, departmentId: true } } },
    });
    if (!existing) throw new NotFoundException('Research record not found.');

    const callerStaff = await this.resolveStaff(tenantId, user);
    if (callerStaff && existing.staffId === callerStaff.id) {
      throw new ForbiddenException('You cannot verify your own research entry.');
    }

    if (!this.isAdminUser(user)) {
      const hodDept = callerStaff
        ? await this.prisma.department.findFirst({
            where: { tenantId, headStaffId: callerStaff.id },
            select: { id: true },
          })
        : null;
      if (!hodDept || existing.staff?.departmentId !== hodDept.id) {
        throw new ForbiddenException('Only an Admin, IQAC reviewer, or the department HOD can verify this entry.');
      }
    }

    const decision = String(body?.status || 'VERIFIED').toUpperCase();
    if (!['VERIFIED', 'REJECTED'].includes(decision)) {
      throw new BadRequestException('Status must be VERIFIED or REJECTED.');
    }

    const userId = user?.id || user?.userId || user?.sub || null;
    return this.prisma.researchOutput.update({
      where: { id },
      data: {
        status: decision,
        verifiedBy: userId,
        verifiedAt: new Date(),
        remarks: body?.remarks ? String(body.remarks).trim() : null,
      },
    });
  }

  async getSummary(tenantId: string, year?: string) {
    const where: any = { tenantId, status: 'VERIFIED' };
    if (year) where.academicYear = String(year);

    const [verifiedRows, pendingCount] = await Promise.all([
      this.prisma.researchOutput.findMany({
        where,
        include: {
          staff: {
            select: {
              department: { select: { id: true, name: true, code: true } },
            },
          },
        },
      }),
      this.prisma.researchOutput.count({
        where: { tenantId, status: 'SUBMITTED', ...(year ? { academicYear: String(year) } : {}) },
      }),
    ]);

    const byType: Record<string, number> = {};
    const byDepartment: Record<string, number> = {};
    const byIndexing: Record<string, number> = {};
    let totalFundingAmount = 0;

    for (const r of verifiedRows) {
      byType[r.type] = (byType[r.type] || 0) + 1;
      byIndexing[r.indexing] = (byIndexing[r.indexing] || 0) + 1;
      const deptName = r.staff?.department?.name || 'Unassigned';
      byDepartment[deptName] = (byDepartment[deptName] || 0) + 1;
      if (r.amount) totalFundingAmount += Number(r.amount);
    }

    return {
      academicYear: year || 'ALL',
      verifiedCount: verifiedRows.length,
      pendingCount,
      totalFundingAmount: Math.round(totalFundingAmount * 100) / 100,
      byType,
      byDepartment,
      byIndexing,
    };
  }
}
