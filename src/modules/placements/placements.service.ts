import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameTenant } from '../../common/tenant-scope';
import { AuditService } from '../../common/audit/audit.service';
import {
  computeStudentCgpaAndBacklogs,
  evaluateDriveEligibility,
} from '../../common/helpers/student-academics.helper';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';
import { sendTabularExport, formatDateDDMMYYYY, EXPORT_ROW_CAP } from '../../common/helpers/export.helper';

@Injectable()
export class PlacementsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  // Helper to resolve student (prefer Aditya Sharma 2026-UG-53)
  private async getAnchorStudent(tenantId: string) {
    let student = await this.prisma.studentProfile.findFirst({
      where: {
        tenantId,
        OR: [
          { rollNumber: '2026-UG-53' },
          { firstName: 'Aditya' }
        ]
      }
    });
    if (!student) {
      student = await this.prisma.studentProfile.findFirst({ where: { tenantId } });
    }
    return student;
  }

  // ==========================================
  // 1. CORPORATE PARTNERS / COMPANIES
  // ==========================================
  async findAllCompanies(tenantId: string) {
    return this.prisma.placementCompany.findMany({
      where: { tenantId },
      include: {
        _count: {
          select: { drives: true, offers: true }
        }
      },
      orderBy: { name: 'asc' }
    });
  }

  async createCompany(tenantId: string, dto: any) {
    if (!dto.name) throw new BadRequestException('Company name is required');
    const created = await this.prisma.placementCompany.create({
      data: {
        tenantId,
        name: dto.name,
        industry: dto.industry || 'Technology & Engineering',
        tier: dto.tier || 'Tier 1',
        hrName: dto.hrName || dto.hr_contact || null,
        hrEmail: dto.hrEmail || dto.hr_email || null,
        hrPhone: dto.hrPhone || dto.hr_phone || null,
        website: dto.website || null,
        location: dto.location || null,
        mouSigned: dto.mouSigned ?? dto.mou_signed ?? true,
        status: dto.status || 'Active'
      }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Companies',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Company: ${created.name} (${created.tier})`,
    });
    return created;
  }

  async updateCompany(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.placementCompany.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Partner company not found.');

    const updated = await this.prisma.placementCompany.update({
      where: { id },
      data: {
        name: dto.name !== undefined ? dto.name : existing.name,
        industry: dto.industry !== undefined ? dto.industry : existing.industry,
        tier: dto.tier !== undefined ? dto.tier : existing.tier,
        hrName: dto.hrName !== undefined ? dto.hrName : (dto.hr_contact !== undefined ? dto.hr_contact : existing.hrName),
        hrEmail: dto.hrEmail !== undefined ? dto.hrEmail : (dto.hr_email !== undefined ? dto.hr_email : existing.hrEmail),
        hrPhone: dto.hrPhone !== undefined ? dto.hrPhone : (dto.hr_phone !== undefined ? dto.hr_phone : existing.hrPhone),
        website: dto.website !== undefined ? dto.website : existing.website,
        location: dto.location !== undefined ? dto.location : existing.location,
        mouSigned: dto.mouSigned !== undefined ? dto.mouSigned : (dto.mou_signed !== undefined ? dto.mou_signed : existing.mouSigned),
        status: dto.status !== undefined ? dto.status : existing.status
      }
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Companies',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Company: ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'industry', 'tier', 'hrName', 'hrEmail', 'mouSigned', 'status'],
    });
    return updated;
  }

  async deleteCompany(tenantId: string, id: string) {
    const existing = await this.prisma.placementCompany.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Partner company not found.');

    const deleted = await this.prisma.placementCompany.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Companies',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Company deleted: ${existing.name}`,
    });
    return deleted;
  }

  // ==========================================
  // 2. RECRUITMENT DRIVES
  // ==========================================
  // ==========================================
  // 0. PLACEMENT POLICY SETTINGS (ONE-OFFER RULE)
  // ==========================================
  async getPlacementSettings(tenantId: string): Promise<{ oneOfferRule: boolean }> {
    const row = await this.prisma.platformSetting.findFirst({
      where: { key: `placements_settings:${tenantId}` },
    });
    if (row?.value && typeof row.value === 'object' && !Array.isArray(row.value)) {
      const val = row.value as Record<string, any>;
      return { oneOfferRule: val.oneOfferRule !== false };
    }
    return { oneOfferRule: true };
  }

  async updatePlacementSettings(tenantId: string, dto: { oneOfferRule?: boolean }) {
    const oneOfferRule = dto?.oneOfferRule !== false;
    const key = `placements_settings:${tenantId}`;
    await this.prisma.platformSetting.upsert({
      where: { key },
      update: { value: { oneOfferRule } },
      create: { key, value: { oneOfferRule } },
    });
    return { oneOfferRule };
  }

  private async hasStudentAcceptedOffer(tenantId: string, studentId: string): Promise<boolean> {
    const [acceptedApp, acceptedOffer] = await Promise.all([
      this.prisma.placementApplication.findFirst({
        where: { tenantId, studentId, status: 'Accepted' },
        select: { id: true },
      }),
      this.prisma.placementOffer.findFirst({
        where: { tenantId, studentId, status: 'Accepted' },
        select: { id: true },
      }),
    ]);
    return Boolean(acceptedApp || acceptedOffer);
  }

  private normalizeEligibilities(dto: any): Array<{ programId: string | null; cohortId: string | null }> {
    if (Array.isArray(dto?.eligibilities)) {
      return dto.eligibilities
        .map((e: any) => ({
          programId: e?.programId || null,
          cohortId: e?.cohortId || null,
        }))
        .filter((e: any) => e.programId || e.cohortId);
    }
    const programIds: string[] = Array.isArray(dto?.programIds) ? dto.programIds.filter(Boolean) : [];
    const cohortIds: string[] = Array.isArray(dto?.cohortIds) ? dto.cohortIds.filter(Boolean) : [];
    const rows: Array<{ programId: string | null; cohortId: string | null }> = [];
    if (programIds.length > 0 && cohortIds.length > 0) {
      for (const p of programIds) {
        for (const c of cohortIds) rows.push({ programId: p, cohortId: c });
      }
    } else {
      for (const p of programIds) rows.push({ programId: p, cohortId: null });
      for (const c of cohortIds) rows.push({ programId: null, cohortId: c });
    }
    return rows;
  }

  // ==========================================
  // 2. RECRUITMENT DRIVES
  // ==========================================
  async findAllDrives(tenantId: string, studentId?: string) {
    const drives = await this.prisma.placementDrive.findMany({
      where: { tenantId },
      include: {
        company: true,
        eligibilities: {
          include: {
            program: { select: { id: true, name: true, code: true } },
            cohort: { select: { id: true, name: true } },
          },
        },
        _count: {
          select: { applications: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!studentId) return drives;

    const student = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      select: { id: true, programId: true, cohortId: true },
    });
    if (!student) return drives;

    const [{ cgpa, activeBacklogs }, settings, hasAcceptedOffer] = await Promise.all([
      computeStudentCgpaAndBacklogs(this.prisma, tenantId, student.id),
      this.getPlacementSettings(tenantId),
      this.hasStudentAcceptedOffer(tenantId, student.id),
    ]);

    return drives.map((d) => {
      const eligibility = evaluateDriveEligibility({
        student,
        cgpa,
        activeBacklogs,
        drive: d,
        eligibilities: d.eligibilities || [],
        oneOfferEnabled: settings.oneOfferRule,
        hasAcceptedOffer,
      });
      return {
        ...d,
        eligibility: {
          ...eligibility,
          cgpa,
          activeBacklogs,
        },
      };
    });
  }

  async createDrive(tenantId: string, dto: any) {
    if (!dto.title || !dto.companyId) {
      throw new BadRequestException('Drive title and company are required');
    }

    const ctcNumeric = dto.ctcNumeric ? parseFloat(String(dto.ctcNumeric)) : (dto.ctc ? parseFloat(String(dto.ctc)) : 0);
    const eligibilities = this.normalizeEligibilities(dto);
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['placementCompany', dto.companyId, 'Recruiter']]);

    const created = await this.prisma.$transaction(async (tx) => {
      const drive = await tx.placementDrive.create({
        data: {
          tenantId,
          companyId: dto.companyId,
          title: dto.title,
          jobRole: dto.jobRole || dto.role || 'Software Engineer',
          ctcDetails: dto.ctcDetails || (ctcNumeric ? `₹${ctcNumeric} LPA` : 'Best in Industry'),
          ctcNumeric,
          driveDate: dto.driveDate ? new Date(dto.driveDate) : null,
          deadlineDate: dto.deadlineDate ? new Date(dto.deadlineDate) : null,
          requiredCgpa: dto.requiredCgpa !== undefined ? parseFloat(String(dto.requiredCgpa)) : (dto.eligibility_cgpa !== undefined ? parseFloat(String(dto.eligibility_cgpa)) : 6.5),
          maxBacklogs: dto.maxBacklogs !== undefined ? parseInt(String(dto.maxBacklogs), 10) : (dto.max_backlogs !== undefined ? parseInt(String(dto.max_backlogs), 10) : 0),
          roundsCount: dto.roundsCount !== undefined ? Math.max(1, parseInt(String(dto.roundsCount), 10)) : 2,
          location: dto.location || 'On-Campus',
          status: dto.status || 'Active',
          description: dto.description || null,
        },
      });

      if (eligibilities.length > 0) {
        await tx.placementDriveEligibility.createMany({
          data: eligibilities.map((e) => ({
            tenantId,
            driveId: drive.id,
            programId: e.programId,
            cohortId: e.cohortId,
          })),
        });
      }

      return tx.placementDrive.findUnique({
        where: { id: drive.id },
        include: {
          company: true,
          eligibilities: {
            include: {
              program: { select: { id: true, name: true, code: true } },
              cohort: { select: { id: true, name: true } },
            },
          },
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Drives',
      action: 'CREATE',
      recordId: created!.id,
      recordLabel: `Drive: ${created!.title} (${created!.company?.name || ''})`,
    });
    return created;
  }

  async updateDrive(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.placementDrive.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Placement drive not found.');

    const hasEligInput =
      Array.isArray(dto?.eligibilities) ||
      Array.isArray(dto?.programIds) ||
      Array.isArray(dto?.cohortIds);
    const eligibilities = hasEligInput ? this.normalizeEligibilities(dto) : [];
// Linked records must belong to this institution.
await assertSameTenant(this.prisma, tenantId, [['placementCompany', dto.companyId || existing.companyId, 'Recruiter']]);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.placementDrive.update({
        where: { id },
        data: {
          companyId: dto.companyId || existing.companyId,
          title: dto.title || existing.title,
          jobRole: dto.jobRole || dto.role || existing.jobRole,
          ctcDetails: dto.ctcDetails || existing.ctcDetails,
          ctcNumeric: dto.ctcNumeric !== undefined ? parseFloat(String(dto.ctcNumeric)) : existing.ctcNumeric,
          driveDate: dto.driveDate ? new Date(dto.driveDate) : existing.driveDate,
          deadlineDate: dto.deadlineDate ? new Date(dto.deadlineDate) : existing.deadlineDate,
          requiredCgpa: dto.requiredCgpa !== undefined ? parseFloat(String(dto.requiredCgpa)) : existing.requiredCgpa,
          maxBacklogs: dto.maxBacklogs !== undefined ? parseInt(String(dto.maxBacklogs), 10) : existing.maxBacklogs,
          roundsCount: dto.roundsCount !== undefined ? Math.max(1, parseInt(String(dto.roundsCount), 10)) : existing.roundsCount,
          location: dto.location !== undefined ? dto.location : existing.location,
          status: dto.status || existing.status,
          description: dto.description !== undefined ? dto.description : existing.description,
        },
      });

      if (hasEligInput) {
        await tx.placementDriveEligibility.deleteMany({ where: { tenantId, driveId: id } });
        if (eligibilities.length > 0) {
          await tx.placementDriveEligibility.createMany({
            data: eligibilities.map((e) => ({
              tenantId,
              driveId: id,
              programId: e.programId,
              cohortId: e.cohortId,
            })),
          });
        }
      }

      return tx.placementDrive.findUnique({
        where: { id },
        include: {
          company: true,
          eligibilities: {
            include: {
              program: { select: { id: true, name: true, code: true } },
              cohort: { select: { id: true, name: true } },
            },
          },
        },
      });
    });

    await this.auditService?.logDiff({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Drives',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Drive: ${updated!.title}`,
      before: existing,
      after: updated!,
      fields: ['title', 'jobRole', 'ctcDetails', 'status'],
    });
    return updated;
  }

  async deleteDrive(tenantId: string, id: string) {
    const existing = await this.prisma.placementDrive.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Placement drive not found.');

    const deleted = await this.prisma.placementDrive.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Drives',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Drive deleted: ${existing.title}`,
    });
    return deleted;
  }

  // ==========================================
  // 3. CANDIDATE APPLICATIONS & STAGE TRACKER
  // ==========================================
  async findAllApplications(tenantId: string, driveId?: string, studentId?: string, query?: any) {
    const baseWhere: any = {
      tenantId,
      ...(driveId ? { driveId } : {}),
      ...(studentId ? { studentId } : {}),
    };

    const paged = isPagedRequest(query);
    let where: any = { ...baseWhere };
    if (paged) {
      const search = String(query?.search || '').trim();
      const status = String(query?.status || '').trim();
      if (search) {
        where.OR = [
          { student: { firstName: { contains: search, mode: 'insensitive' } } },
          { student: { lastName: { contains: search, mode: 'insensitive' } } },
          { student: { rollNumber: { contains: search, mode: 'insensitive' } } },
          { drive: { title: { contains: search, mode: 'insensitive' } } },
          { drive: { company: { name: { contains: search, mode: 'insensitive' } } } },
        ];
      }
      if (status && status.toLowerCase() !== 'all') {
        if (status === 'In Progress') {
          where.status = { in: ['In Progress', 'Shortlisted'] };
        } else {
          where.status = status;
        }
      }
    }

    const { page, pageSize, skip, take, orderBy } = paged
      ? parsePaging(query, ['createdAt', 'status'], 'createdAt:desc')
      : { page: 1, pageSize: undefined, skip: undefined, take: undefined, orderBy: { createdAt: 'desc' as const } };

    const [apps, total] = await Promise.all([
      this.prisma.placementApplication.findMany({
        where,
        include: {
          drive: {
            include: {
              company: true,
              eligibilities: true,
            },
          },
          student: {
            include: {
              program: true,
              cohort: true,
            },
          },
          resumeFile: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
        },
        orderBy,
        ...(paged ? { skip, take } : {}),
      }),
      paged ? this.prisma.placementApplication.count({ where }) : Promise.resolve(0),
    ]);

    const settings = await this.getPlacementSettings(tenantId);
    const academicCache = new Map<string, { cgpa: number; activeBacklogs: number; hasAcceptedOffer: boolean }>();

    const enriched = [];
    for (const app of apps) {
      let cached = academicCache.get(app.studentId);
      if (!cached) {
        const [{ cgpa, activeBacklogs }, hasAcceptedOffer] = await Promise.all([
          computeStudentCgpaAndBacklogs(this.prisma, tenantId, app.studentId),
          this.hasStudentAcceptedOffer(tenantId, app.studentId),
        ]);
        cached = { cgpa, activeBacklogs, hasAcceptedOffer };
        academicCache.set(app.studentId, cached);
      }

      const eligibility = evaluateDriveEligibility({
        student: app.student,
        cgpa: cached.cgpa,
        activeBacklogs: cached.activeBacklogs,
        drive: { ...app.drive, deadlineDate: null }, // already applied; show academic/policy reason
        eligibilities: app.drive?.eligibilities || [],
        oneOfferEnabled: settings.oneOfferRule && app.status !== 'Accepted',
        hasAcceptedOffer: cached.hasAcceptedOffer && app.status !== 'Accepted',
      });

      enriched.push({
        ...app,
        eligibility: {
          ...eligibility,
          cgpa: cached.cgpa,
          activeBacklogs: cached.activeBacklogs,
        },
      });
    }

    if (!paged) return enriched;

    let counts: Record<string, number> | undefined;
    if (String(query?.withCounts) === 'true' || String(query?.withCounts) === '1') {
      const grouped = await this.prisma.placementApplication.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      });
      counts = { all: 0, Applied: 0, Shortlisted: 0, 'In Progress': 0, Selected: 0, Rejected: 0 };
      for (const g of grouped) {
        const c = g._count._all;
        counts.all += c;
        if (g.status === 'Shortlisted' || g.status === 'In Progress') {
          counts['In Progress'] += c;
        }
        counts[g.status] = (counts[g.status] || 0) + c;
      }
    }

    return pagedResult(enriched, total, page, pageSize!, { counts });
  }

  async exportApplications(tenantId: string, query: any, res: any) {
    const search = String(query?.search || '').trim();
    const status = String(query?.status || '').trim();
    const driveId = query?.driveId ? String(query.driveId) : undefined;
    const where: any = {
      tenantId,
      ...(driveId ? { driveId } : {}),
    };
    if (search) {
      where.OR = [
        { student: { firstName: { contains: search, mode: 'insensitive' } } },
        { student: { lastName: { contains: search, mode: 'insensitive' } } },
        { student: { rollNumber: { contains: search, mode: 'insensitive' } } },
        { drive: { title: { contains: search, mode: 'insensitive' } } },
        { drive: { company: { name: { contains: search, mode: 'insensitive' } } } },
      ];
    }
    if (status && status.toLowerCase() !== 'all') {
      where.status = status === 'In Progress' ? { in: ['In Progress', 'Shortlisted'] } : status;
    }

    const rows = await this.prisma.placementApplication.findMany({
      where,
      include: {
        drive: { include: { company: true } },
        student: { include: { program: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_ROW_CAP + 1,
    });

    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'placement-applications',
      sheetName: 'Placement Applications',
      columns: [
        { header: 'Roll Number', value: (a) => a.student?.rollNumber || 'N/A' },
        { header: 'Student Name', value: (a) => `${a.student?.firstName || ''} ${a.student?.lastName || ''}`.trim() },
        { header: 'Program', value: (a) => a.student?.program?.name || '' },
        { header: 'Company', value: (a) => a.drive?.company?.name || '' },
        { header: 'Drive Title', value: (a) => a.drive?.title || '' },
        { header: 'Current Round', value: (a) => a.currentRound || a.status || 'Applied' },
        { header: 'Status', value: (a) => a.status || 'Applied' },
        { header: 'Remarks', value: (a) => a.remarks || '' },
        { header: 'Applied Date', value: (a) => formatDateDDMMYYYY(a.createdAt) },
      ],
      rows,
    });
  }

  async createApplication(tenantId: string, dto: any, studentUserId?: string) {
    if (!dto.driveId || !dto.studentId) {
      throw new BadRequestException('Drive ID and Student ID are required');
    }

    const [drive, student, settings, hasAcceptedOffer] = await Promise.all([
      this.prisma.placementDrive.findFirst({
        where: { id: dto.driveId, tenantId },
        include: { company: true, eligibilities: true },
      }),
      this.prisma.studentProfile.findFirst({
        where: { id: dto.studentId, tenantId },
        select: { id: true, userId: true, rollNumber: true, firstName: true, lastName: true, programId: true, cohortId: true },
      }),
      this.getPlacementSettings(tenantId),
      this.hasStudentAcceptedOffer(tenantId, dto.studentId),
    ]);

    if (!drive) throw new NotFoundException('Placement drive not found.');
    if (!student) throw new NotFoundException('Student profile not found.');

    const { cgpa, activeBacklogs } = await computeStudentCgpaAndBacklogs(this.prisma, tenantId, student.id);
    const eligibility = evaluateDriveEligibility({
      student,
      cgpa,
      activeBacklogs,
      drive,
      eligibilities: drive.eligibilities || [],
      oneOfferEnabled: settings.oneOfferRule,
      hasAcceptedOffer,
    });
    if (!eligibility.eligible) {
      throw new BadRequestException(`Not eligible to apply: ${eligibility.reasonSummary}`);
    }

    let resumeFileId: string | null = dto.resumeFileId || null;
    if (resumeFileId) {
      const file = await this.prisma.storedFile.findFirst({
        where: { id: resumeFileId, tenantId },
        select: { id: true, uploadedByUserId: true },
      });
      if (!file || (studentUserId && file.uploadedByUserId && file.uploadedByUserId !== studentUserId)) {
        throw new BadRequestException('Invalid resume file.');
      }
    }

    try {
      const created = await this.prisma.placementApplication.create({
        data: {
          tenantId,
          driveId: dto.driveId,
          studentId: dto.studentId,
          currentRound: 'Applied',
          roundNumber: 0,
          status: 'Applied',
          resumeFileId,
          resumeUrl: resumeFileId ? `/files/${resumeFileId}` : (dto.resumeUrl || null),
          remarks: dto.remarks || null,
        },
        include: {
          drive: { include: { company: true } },
          student: { include: { program: true } },
          resumeFile: { select: { id: true, originalName: true } },
        },
      });
      await this.auditService?.log({
        tenantId,
        module: 'Placements & Internships',
        subModule: 'Drive Applications',
        action: 'CREATE',
        recordId: created.id,
        recordLabel: `Applied: ${created.student?.rollNumber || dto.studentId} → ${created.drive?.title || dto.driveId}`,
      });
      return created;
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictException('You have already applied to this placement drive.');
      }
      throw err;
    }
  }

  private assertAllowedStageTransition(
    currentStatus: string,
    currentRoundNum: number,
    roundsCount: number,
    targetStatus: string,
  ): { nextStatus: string; nextRoundNum: number; nextRoundLabel: string } {
    const cur = String(currentStatus || '').trim();
    const tgt = String(targetStatus || '').trim();
    const maxRounds = Math.max(1, Number(roundsCount || 2));

    if (cur === 'Rejected' || cur === 'Accepted' || cur === 'Declined') {
      throw new BadRequestException(`Application is already in terminal stage "${cur}".`);
    }

    if (tgt === 'Rejected') {
      if (cur === 'Offer issued') {
        throw new BadRequestException('Cannot reject after Offer issued; student can Accept or Decline.');
      }
      return { nextStatus: 'Rejected', nextRoundNum: currentRoundNum, nextRoundLabel: 'Rejected' };
    }

    if (cur === 'Applied') {
      if (tgt !== 'Shortlisted') {
        throw new BadRequestException(`Invalid stage transition: "${cur}" can only move to "Shortlisted" or "Rejected".`);
      }
      return { nextStatus: 'Shortlisted', nextRoundNum: 0, nextRoundLabel: 'Shortlisted' };
    }

    if (cur === 'Shortlisted') {
      if (tgt !== 'Round 1') {
        throw new BadRequestException(`Invalid stage transition: "Shortlisted" can only move to "Round 1" or "Rejected".`);
      }
      return { nextStatus: 'Round 1', nextRoundNum: 1, nextRoundLabel: 'Round 1' };
    }

    if (cur.startsWith('Round ')) {
      const k = currentRoundNum > 0 ? currentRoundNum : parseInt(cur.replace('Round ', ''), 10) || 1;
      if (k < maxRounds) {
        const expectedNext = `Round ${k + 1}`;
        if (tgt !== expectedNext) {
          throw new BadRequestException(`Invalid stage transition: "${cur}" can only move to "${expectedNext}" or "Rejected".`);
        }
        return { nextStatus: expectedNext, nextRoundNum: k + 1, nextRoundLabel: expectedNext };
      }
      if (tgt !== 'Selected') {
        throw new BadRequestException(`Invalid stage transition: "${cur}" (final round) can only move to "Selected" or "Rejected".`);
      }
      return { nextStatus: 'Selected', nextRoundNum: k, nextRoundLabel: 'Selected' };
    }

    if (cur === 'Selected') {
      if (tgt !== 'Offer issued') {
        throw new BadRequestException('Invalid stage transition: "Selected" can only move to "Offer issued" or "Rejected".');
      }
      return { nextStatus: 'Offer issued', nextRoundNum: currentRoundNum, nextRoundLabel: 'Offer issued' };
    }

    if (cur === 'Offer issued') {
      if (tgt !== 'Accepted' && tgt !== 'Declined') {
        throw new BadRequestException('Invalid stage transition: "Offer issued" can only move to "Accepted" or "Declined".');
      }
      return { nextStatus: tgt, nextRoundNum: currentRoundNum, nextRoundLabel: tgt };
    }

    throw new BadRequestException(`Unsupported stage transition from "${cur}" to "${tgt}".`);
  }

  async updateApplicationStage(tenantId: string, id: string, dto: any, user?: any) {
    const existing = await this.prisma.placementApplication.findFirst({
      where: { id, tenantId },
      include: {
        drive: { include: { company: true } },
        student: { select: { id: true, userId: true, rollNumber: true, firstName: true, lastName: true, program: { select: { name: true } } } },
      },
    });
    if (!existing) throw new NotFoundException('Placement application not found.');

    const targetStatus = String(dto?.status || dto?.stage || '').trim();
    const { nextStatus, nextRoundNum, nextRoundLabel } = this.assertAllowedStageTransition(
      existing.status,
      existing.roundNumber,
      existing.drive?.roundsCount || 2,
      targetStatus,
    );

    if (nextStatus === 'Accepted') {
      const { oneOfferRule } = await this.getPlacementSettings(tenantId);
      if (oneOfferRule && (await this.hasStudentAcceptedOffer(tenantId, existing.studentId))) {
        throw new BadRequestException('This student has already accepted another offer (one-offer rule is on).');
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.placementApplication.updateMany({
        where: { id, tenantId, status: existing.status },
        data: {
          status: nextStatus,
          currentRound: nextRoundLabel,
          roundNumber: nextRoundNum,
          remarks: dto?.remarks !== undefined ? dto.remarks : existing.remarks,
        },
      });
      if (claim.count !== 1) {
        throw new BadRequestException('Application stage was updated concurrently; please refresh.');
      }

      if (nextStatus === 'Offer issued') {
        const existingOffer = await tx.placementOffer.findFirst({
          where: { tenantId, applicationId: id },
          select: { id: true },
        });
        if (!existingOffer) {
          await tx.placementOffer.create({
            data: {
              tenantId,
              studentId: existing.studentId,
              companyId: existing.drive.companyId,
              driveId: existing.driveId,
              applicationId: id,
              jobRole: existing.drive.jobRole,
              ctc: existing.drive.ctcNumeric,
              offerDate: new Date(),
              offerLetterRef: `OFR-${new Date().getUTCFullYear()}-${id.slice(0, 6).toUpperCase()}`,
              status: 'Offer issued',
              department: existing.student?.program?.name || null,
            },
          });
        }
      }

      if (nextStatus === 'Accepted' || nextStatus === 'Declined') {
        await tx.placementOffer.updateMany({
          where: { tenantId, applicationId: id },
          data: { status: nextStatus },
        });
      }

      if (existing.student?.userId) {
        await tx.notification.create({
          data: {
            tenantId,
            userId: existing.student.userId,
            title: `Placement Update: ${existing.drive?.company?.name || existing.drive?.title}`,
            message: `Your application for ${existing.drive?.jobRole} (${existing.drive?.title}) moved to: ${nextStatus}.`,
            type: 'placement',
          },
        });
      }

      return tx.placementApplication.findFirst({
        where: { id, tenantId },
        include: {
          drive: { include: { company: true } },
          student: { include: { program: true } },
        },
      });
    });

    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Drive Applications',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `${existing.student?.rollNumber || ''} (${existing.drive?.title || ''}): ${existing.status} → ${nextStatus}`,
      oldValue: existing.status,
      newValue: nextStatus,
      performedBy: user?.name || user?.email || 'TPO',
    });

    return updated;
  }

  async respondToOffer(tenantId: string, studentId: string, applicationId: string, decision?: string) {
    const clean = String(decision || '').trim();
    if (clean !== 'Accepted' && clean !== 'Declined') {
      throw new BadRequestException('Offer response must be Accepted or Declined.');
    }
    const existing = await this.prisma.placementApplication.findFirst({
      where: { id: applicationId, tenantId, studentId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Placement application not found for your account.');
    }
    return this.updateApplicationStage(tenantId, applicationId, { status: clean });
  }

  /**
   * The student's own reply to an offer, by offer id. Campus offers follow their drive
   * application; off-campus offers (no application) are updated directly. Either way the
   * one-offer rule and "reply only once" rules apply.
   */
  async respondToOfferById(tenantId: string, studentId: string, offerId: string, decision?: string, user?: any) {
    const clean = String(decision || '').trim();
    if (clean !== 'Accepted' && clean !== 'Declined') {
      throw new BadRequestException('Offer response must be Accepted or Declined.');
    }
    const offer = await this.prisma.placementOffer.findFirst({
      where: { id: offerId, tenantId, studentId },
      select: { id: true, applicationId: true },
    });
    if (!offer) {
      throw new NotFoundException('Offer not found for your account.');
    }
    if (offer.applicationId) {
      return this.respondToOffer(tenantId, studentId, offer.applicationId, clean);
    }
    return this.updateOffer(tenantId, offer.id, { status: clean }, user);
  }

  async exportShortlistCsv(tenantId: string, driveId: string): Promise<string> {
    const apps = (await this.findAllApplications(tenantId, driveId)) as any[];
    const header = ['Roll Number', 'Student Name', 'Program', 'Batch', 'CGPA', 'Active Backlogs', 'Stage', 'Eligibility'];
    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header.map(esc).join(',')];
    for (const a of apps) {
      const name = `${a.student?.firstName || ''} ${a.student?.lastName || ''}`.trim();
      lines.push(
        [
          a.student?.rollNumber || '',
          name,
          a.student?.program?.name || '',
          a.student?.cohort?.name || '',
          a.eligibility?.cgpa ?? 0,
          a.eligibility?.activeBacklogs ?? 0,
          a.status,
          a.eligibility?.reasonSummary || '',
        ]
          .map(esc)
          .join(','),
      );
    }
    return lines.join('\n');
  }

  async deleteApplication(tenantId: string, id: string, studentId?: string) {
    const existing = await this.prisma.placementApplication.findFirst({
      where: {
        id,
        tenantId,
        ...(studentId ? { studentId } : {})
      }
    });
    if (!existing) throw new NotFoundException('Placement application not found or unauthorized.');

    const deleted = await this.prisma.placementApplication.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Drive Applications',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Placement Application deleted (#${id})`,
    });
    return deleted;
  }

  // ==========================================
  // 4. PLACEMENT JOB OFFERS
  // ==========================================
  async findAllOffers(tenantId: string, studentId?: string) {
    return this.prisma.placementOffer.findMany({
      where: {
        tenantId,
        ...(studentId ? { studentId } : {})
      },
      include: {
        company: true,
        student: {
          include: { program: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  /**
   * Issue a job offer.
   * - Campus offer (default): needs the student's drive application in "Selected"; the offer is
   *   created through the normal stage change, so stage, offer and student notice stay in step.
   * - Off-campus offer: only when `offCampus: true`; recorded as "Offer issued" for an existing
   *   student and recruiter.
   * An offer is never created as "Accepted": the student (or the TPO recording the student's
   * reply) accepts it afterwards.
   */
  async createOffer(tenantId: string, dto: any, user?: any) {
    const ctc = dto?.ctc !== undefined && dto?.ctc !== '' ? Number(dto.ctc) : undefined;
    if (ctc !== undefined && (!Number.isFinite(ctc) || ctc <= 0 || ctc > 1000)) {
      throw new BadRequestException('CTC must be in lakhs per annum (LPA), between 0 and 1000.');
    }
    const offerDate = dto?.offerDate ? new Date(dto.offerDate) : undefined;
    if (offerDate && Number.isNaN(offerDate.getTime())) throw new BadRequestException('Invalid offer date.');

    if (dto?.applicationId) {
      const app = await this.prisma.placementApplication.findFirst({
        where: { id: dto.applicationId, tenantId },
        select: { id: true, status: true },
      });
      if (!app) throw new NotFoundException('Placement application not found.');
      if (app.status !== 'Selected') {
        throw new BadRequestException(
          `Only a candidate in "Selected" can be issued an offer (this application is "${app.status}").`,
        );
      }
      await this.updateApplicationStage(tenantId, app.id, { status: 'Offer issued', remarks: dto.remarks }, user);
      const offer = await this.prisma.placementOffer.findFirst({ where: { tenantId, applicationId: app.id } });
      if (!offer) throw new BadRequestException('Offer could not be created.');
      const patch: any = {};
      if (ctc !== undefined) patch.ctc = ctc;
      if (offerDate) patch.offerDate = offerDate;
      if (dto.offerLetterRef) patch.offerLetterRef = String(dto.offerLetterRef).slice(0, 100);
      if (dto.jobRole) patch.jobRole = String(dto.jobRole).slice(0, 150);
      return this.prisma.placementOffer.update({
        where: { id: offer.id },
        data: patch,
        include: { company: true, student: { include: { program: true } } },
      });
    }

    if (!dto?.offCampus) {
      throw new BadRequestException(
        'Select the student\'s drive application to issue a campus offer, or mark it as an off-campus offer.',
      );
    }
    if (!dto.studentId || !dto.companyId || !String(dto.jobRole || '').trim() || ctc === undefined) {
      throw new BadRequestException('Student, recruiter, job role and CTC are required for an off-campus offer.');
    }
    const [student, company] = await Promise.all([
      this.prisma.studentProfile.findFirst({
        where: { id: dto.studentId, tenantId },
        select: { id: true, userId: true, rollNumber: true, program: { select: { name: true } } },
      }),
      this.prisma.placementCompany.findFirst({ where: { id: dto.companyId, tenantId }, select: { id: true, name: true } }),
    ]);
    if (!student) throw new NotFoundException('Student not found.');
    if (!company) throw new NotFoundException('Recruiter not found.');

    const created = await this.prisma.placementOffer.create({
      data: {
        tenantId,
        studentId: student.id,
        companyId: company.id,
        jobRole: String(dto.jobRole).trim().slice(0, 150),
        ctc,
        offerDate: offerDate || new Date(),
        offerLetterRef: dto.offerLetterRef ? String(dto.offerLetterRef).slice(0, 100) : null,
        status: 'Offer issued',
        department: student.program?.name || null,
      },
      include: { company: true, student: { include: { program: true } } },
    });
    if (student.userId) {
      await this.prisma.notification
        .create({
          data: {
            tenantId,
            userId: student.userId,
            title: `Offer recorded: ${company.name}`,
            message: `An off-campus offer from ${company.name} (${created.jobRole}, ${ctc} LPA) has been recorded on your placement profile.`,
            type: 'placement',
          },
        })
        .catch(() => null);
    }
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Job Offers',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Off-campus offer: ${company.name} ${ctc} LPA → ${student.rollNumber}`,
    });
    return created;
  }

  /**
   * Edit offer details while it is still "Offer issued", or record the student's reply
   * (Accepted / Declined). Student and recruiter cannot be changed.
   */
  async updateOffer(tenantId: string, id: string, dto: any, user?: any) {
    const existing = await this.prisma.placementOffer.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Placement offer not found.');
    if (dto?.studentId && dto.studentId !== existing.studentId) {
      throw new BadRequestException('The student on an offer cannot be changed. Withdraw it and issue a new one.');
    }
    if (dto?.companyId && dto.companyId !== existing.companyId) {
      throw new BadRequestException('The recruiter on an offer cannot be changed. Withdraw it and issue a new one.');
    }

    const target = dto?.status ? String(dto.status).trim() : '';
    if (target && target !== existing.status) {
      if (existing.status !== 'Offer issued' || (target !== 'Accepted' && target !== 'Declined')) {
        throw new BadRequestException('An issued offer can only be marked Accepted or Declined, once.');
      }
      if (target === 'Accepted') {
        const settings = await this.getPlacementSettings(tenantId);
        if (settings.oneOfferRule && (await this.hasStudentAcceptedOffer(tenantId, existing.studentId))) {
          throw new BadRequestException('This student has already accepted another offer (one-offer rule is on).');
        }
      }
      if (existing.applicationId) {
        await this.updateApplicationStage(tenantId, existing.applicationId, { status: target }, user);
      } else {
        await this.prisma.placementOffer.update({ where: { id }, data: { status: target } });
      }
    }

    const patch: any = {};
    const editing = dto?.ctc !== undefined || dto?.offerDate || dto?.offerLetterRef !== undefined || dto?.jobRole;
    if (editing) {
      if (existing.status !== 'Offer issued') {
        throw new BadRequestException('Offer details can only be changed before the student replies.');
      }
      if (dto.ctc !== undefined && dto.ctc !== '') {
        const ctc = Number(dto.ctc);
        if (!Number.isFinite(ctc) || ctc <= 0 || ctc > 1000) throw new BadRequestException('CTC must be in LPA, between 0 and 1000.');
        patch.ctc = ctc;
      }
      if (dto.offerDate) {
        const d = new Date(dto.offerDate);
        if (Number.isNaN(d.getTime())) throw new BadRequestException('Invalid offer date.');
        patch.offerDate = d;
      }
      if (dto.offerLetterRef !== undefined) patch.offerLetterRef = dto.offerLetterRef ? String(dto.offerLetterRef).slice(0, 100) : null;
      if (dto.jobRole) patch.jobRole = String(dto.jobRole).slice(0, 150);
    }
    const updated = Object.keys(patch).length
      ? await this.prisma.placementOffer.update({
          where: { id },
          data: patch,
          include: { company: true, student: { include: { program: true } } },
        })
      : await this.prisma.placementOffer.findFirst({
          where: { id, tenantId },
          include: { company: true, student: { include: { program: true } } },
        });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Job Offers',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Offer ${updated?.offerLetterRef || id}`,
      before: existing,
      after: updated,
      fields: ['jobRole', 'ctc', 'status', 'offerLetterRef'],
    });
    return updated;
  }

  /** Withdraw an offer the student has not replied to yet. */
  async deleteOffer(tenantId: string, id: string) {
    const existing = await this.prisma.placementOffer.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Placement offer not found.');
    if (existing.status !== 'Offer issued') {
      throw new BadRequestException(`An offer that was ${existing.status.toLowerCase()} cannot be withdrawn.`);
    }

    const deleted = await this.prisma.$transaction(async (tx) => {
      if (existing.applicationId) {
        // Back to "Selected" so a corrected offer can be issued.
        await tx.placementApplication.updateMany({
          where: { id: existing.applicationId, tenantId, status: 'Offer issued' },
          data: { status: 'Selected', currentRound: 'Selected' },
        });
      }
      return tx.placementOffer.delete({ where: { id } });
    });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Job Offers',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Offer withdrawn: ${existing.offerLetterRef || id}`,
    });
    return deleted;
  }

  // ==========================================
  // 5. INTERNSHIP POSTINGS & MILESTONES
  // ==========================================
  /** Students see only open (Published) postings; staff see all. */
  private checkInternshipEligibility(
    posting: any,
    studentProfile: any,
    acadMetrics?: { cgpa: number; activeBacklogs: number },
  ): { eligible: boolean; reasons: string[] } {
    const reasons: string[] = [];
    if (!studentProfile) return { eligible: true, reasons };

    const allowedProgs = Array.isArray(posting.eligibleProgramsJson) ? (posting.eligibleProgramsJson as any[]) : [];
    if (allowedProgs.length > 0) {
      const stuProgCode = String(studentProfile.program?.code || '').toUpperCase();
      const stuProgName = String(studentProfile.program?.name || '').toLowerCase();
      const stuProgId = String(studentProfile.programId || '');
      const match = allowedProgs.some((p) => {
        const val = String(p).trim();
        return (
          val === stuProgId ||
          val.toUpperCase() === stuProgCode ||
          stuProgName.includes(val.toLowerCase()) ||
          val.toLowerCase().includes(stuProgName)
        );
      });
      if (!match) {
        reasons.push(`Restricted to: ${allowedProgs.join(', ')}`);
      }
    }
    if (posting.eligibleYear) {
      const studentYear = Math.ceil(Number(studentProfile.currentSemester || 1) / 2);
      if (studentYear < posting.eligibleYear) {
        reasons.push(`Requires Year ${posting.eligibleYear}+ (you are Year ${studentYear})`);
      }
    }
    if (acadMetrics) {
      if (posting.minCgpa !== null && acadMetrics.cgpa > 0 && acadMetrics.cgpa < Number(posting.minCgpa)) {
        reasons.push(`Min CGPA ${Number(posting.minCgpa).toFixed(2)} (you have ${acadMetrics.cgpa.toFixed(2)})`);
      }
      if (posting.maxBacklogs !== null && acadMetrics.activeBacklogs > Number(posting.maxBacklogs)) {
        reasons.push(`Max backlogs ${posting.maxBacklogs} (you have ${acadMetrics.activeBacklogs})`);
      }
    }
    return { eligible: reasons.length === 0, reasons };
  }

  async findAllInternships(tenantId: string, opts?: { onlyPublished?: boolean; studentId?: string }) {
    const postings = await this.prisma.internshipPosting.findMany({
      where: { tenantId, ...(opts?.onlyPublished ? { status: 'Published' } : {}) },
      include: {
        milestones: { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] },
        _count: { select: { applications: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!opts?.studentId) return postings;

    const [studentProfile, acadMetrics] = await Promise.all([
      this.prisma.studentProfile.findFirst({
        where: { id: opts.studentId, tenantId },
        include: { program: { select: { id: true, code: true, name: true } } },
      }),
      computeStudentCgpaAndBacklogs(this.prisma, tenantId, opts.studentId),
    ]);

    return postings.map((p) => ({
      ...p,
      eligibility: this.checkInternshipEligibility(p, studentProfile, acadMetrics),
    }));
  }

  private parseInternshipDto(dto: any, existing?: any) {
    const pick = (...keys: string[]) => {
      for (const k of keys) if (dto?.[k] !== undefined && dto?.[k] !== '') return dto[k];
      return undefined;
    };
    const companyName = pick('companyName', 'company_name');
    const roleTitle = pick('roleTitle', 'role_title');
    const workMode = pick('workMode', 'work_mode');
    const stipendRaw = pick('stipendAmount', 'stipend');
    const seatsRaw = pick('totalSeats', 'total_seats');
    const startRaw = pick('startDate', 'start_date');
    const endRaw = pick('endDate', 'end_date');
    const out: any = {};
    if (companyName !== undefined) out.companyName = String(companyName).trim().slice(0, 255);
    if (roleTitle !== undefined) out.roleTitle = String(roleTitle).trim().slice(0, 150);
    if (workMode !== undefined) {
      if (!['Hybrid', 'On-site', 'Remote'].includes(String(workMode))) {
        throw new BadRequestException('Work mode must be Hybrid, On-site or Remote.');
      }
      out.workMode = String(workMode);
    }
    if (dto?.location !== undefined) out.location = dto.location ? String(dto.location).slice(0, 255) : null;
    if (stipendRaw !== undefined) {
      const v = Number(stipendRaw);
      if (!Number.isFinite(v) || v < 0) throw new BadRequestException('Stipend must be 0 or more.');
      out.stipendAmount = v;
    }
    if (seatsRaw !== undefined) {
      const v = Number(seatsRaw);
      if (!Number.isInteger(v) || v < 1 || v > 10000) throw new BadRequestException('Seats must be a whole number of at least 1.');
      out.totalSeats = v;
    }
    if (startRaw !== undefined) out.startDate = new Date(startRaw);
    if (endRaw !== undefined) out.endDate = new Date(endRaw);
    const start = out.startDate ?? existing?.startDate;
    const end = out.endDate ?? existing?.endDate;
    if ((out.startDate && Number.isNaN(out.startDate.getTime())) || (out.endDate && Number.isNaN(out.endDate.getTime()))) {
      throw new BadRequestException('Invalid start or end date.');
    }
    if (start && end && end < start) throw new BadRequestException('End date cannot be before start date.');
    if (dto?.status !== undefined) {
      if (!['Draft', 'Published', 'Closed'].includes(String(dto.status))) {
        throw new BadRequestException('Status must be Draft, Published or Closed.');
      }
      out.status = String(dto.status);
    }
    return out;
  }

  async createInternship(tenantId: string, dto: any) {
    const data = this.parseInternshipDto(dto);
    if (!data.companyName) throw new BadRequestException('Company name is required.');
    if (!data.roleTitle) throw new BadRequestException('Role title is required.');
    if (!data.totalSeats) throw new BadRequestException('Number of seats is required.');

    const created = await this.prisma.internshipPosting.create({
      data: {
        tenantId,
        companyName: data.companyName,
        roleTitle: data.roleTitle,
        workMode: data.workMode || 'Hybrid',
        location: data.location ?? null,
        stipendAmount: data.stipendAmount ?? 0,
        totalSeats: data.totalSeats,
        availableSeats: data.totalSeats,
        startDate: data.startDate ?? null,
        endDate: data.endDate ?? null,
        applicationDeadline: dto?.applicationDeadline ? new Date(dto.applicationDeadline) : null,
        eligibleProgramsJson: Array.isArray(dto?.eligiblePrograms) ? dto.eligiblePrograms : undefined,
        eligibleYear: dto?.eligibleYear ? Number(dto.eligibleYear) : null,
        minCgpa: dto?.minCgpa !== undefined && dto?.minCgpa !== '' ? Number(dto.minCgpa) : null,
        maxBacklogs: dto?.maxBacklogs !== undefined && dto?.maxBacklogs !== '' ? Number(dto.maxBacklogs) : 0,
        milestonesJson: null,
        status: data.status || 'Published',
      },
    });

    // Milestones are real records (students submit against them); weights sum to 100%.
    const rawMilestones: any[] = Array.isArray(dto?.milestones) ? dto.milestones.slice(0, 20) : [];
    const cleaned = rawMilestones
      .map((t: any) => ({
        title: String(typeof t === 'string' ? t : t?.title || '').trim(),
        description: typeof t === 'object' ? (t.description || null) : null,
        dueDate: typeof t === 'object' && t.dueDate ? new Date(t.dueDate) : null,
        weight: typeof t === 'object' && t.weight !== undefined ? Number(t.weight) : undefined,
        fileRequired: typeof t === 'object' && t.fileRequired !== undefined ? Boolean(t.fileRequired) : true,
      }))
      .filter((m) => m.title.length > 0);
    if (cleaned.length) {
      const hasExplicitWeights = cleaned.every((m) => m.weight !== undefined && Number.isFinite(m.weight));
      if (hasExplicitWeights) {
        const totalW = cleaned.reduce((s, m) => s + Number(m.weight || 0), 0);
        if (Math.round(totalW) !== 100) {
          throw new BadRequestException(`Milestone weights must total 100% (currently ${totalW}%).`);
        }
      }
      const n = cleaned.length;
      const baseW = Math.floor(100 / n);
      const remW = 100 - baseW * n;
      await this.prisma.internshipMilestone.createMany({
        data: cleaned.map((m, idx) => ({
          tenantId,
          postingId: created.id,
          title: m.title.slice(0, 255),
          description: m.description,
          dueDate: m.dueDate,
          fileRequired: m.fileRequired,
          order: idx + 1,
          weight: m.weight !== undefined ? m.weight : baseW + (idx === n - 1 ? remW : 0),
        })),
      });
    }

    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Internships',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Internship: ${created.companyName} - ${created.roleTitle}`,
    });
    return created;
  }

  async updateInternship(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.internshipPosting.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Internship posting not found.');
    const data = this.parseInternshipDto(dto, existing);

    // Changing total seats moves available seats by the same amount; never below seats already filled.
    if (data.totalSeats !== undefined) {
      const filled = existing.totalSeats - existing.availableSeats;
      if (data.totalSeats < filled) {
        throw new BadRequestException(`${filled} seat(s) are already filled; total seats cannot be lower than that.`);
      }
      data.availableSeats = data.totalSeats - filled;
    }

    const updated = await this.prisma.internshipPosting.update({ where: { id }, data });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Internships',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Internship: ${updated.companyName} - ${updated.roleTitle}`,
      before: existing,
      after: updated,
      fields: ['companyName', 'roleTitle', 'stipendAmount', 'totalSeats', 'availableSeats', 'status'],
    });
    return updated;
  }

  async deleteInternship(tenantId: string, id: string) {
    const existing = await this.prisma.internshipPosting.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Internship posting not found.');
    const active = await this.prisma.internshipApplication.count({
      where: { tenantId, postingId: id, status: { in: ['Selected', 'Accepted'] } },
    });
    if (active > 0) {
      throw new BadRequestException('Students are already selected for this internship. Set it to Closed instead of deleting.');
    }

    const deleted = await this.prisma.internshipPosting.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Internships',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Internship deleted: ${existing.companyName} - ${existing.roleTitle}`,
    });
    return deleted;
  }

  // ==========================================
  // 5B. INTERNSHIP WORKSPACE, MILESTONES, MENTOR & SUPERVISOR TOKEN
  // ==========================================
  async applyForInternship(tenantId: string, postingId: string, studentId: string, userId?: string, dto?: any) {
    const posting = await this.prisma.internshipPosting.findFirst({ where: { id: postingId, tenantId } });
    if (!posting) throw new NotFoundException('Internship posting not found.');
    if (posting.status !== 'Published') throw new BadRequestException('This internship is not open for applications.');
    if (posting.availableSeats <= 0) throw new BadRequestException('All seats for this internship are filled.');
    const deadlineDate = posting.applicationDeadline || posting.startDate;
    if (deadlineDate && new Date(deadlineDate).getTime() < Date.now() - 24 * 60 * 60 * 1000) {
      throw new BadRequestException('The application deadline for this internship has passed.');
    }

    // Eligibility enforcement (branch, year, min CGPA, max backlogs)
    const studentProfile = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
      include: { program: { select: { id: true, code: true, name: true } } },
    });
    if (studentProfile) {
      const needsMetrics = posting.minCgpa !== null || posting.maxBacklogs !== null;
      const acadMetrics = needsMetrics ? await computeStudentCgpaAndBacklogs(this.prisma, tenantId, studentId) : undefined;
      const elig = this.checkInternshipEligibility(posting, studentProfile, acadMetrics);
      if (!elig.eligible) {
        throw new BadRequestException(elig.reasons[0] || 'You are not eligible for this internship.');
      }
    }

    if (dto?.resumeFileId) {
      const f = await this.prisma.storedFile.findFirst({
        where: { id: dto.resumeFileId, tenantId },
        select: { id: true, uploadedByUserId: true },
      });
      if (!f || (userId && f.uploadedByUserId && f.uploadedByUserId !== userId)) {
        throw new BadRequestException('Invalid resume file.');
      }
    }

    try {
      return await this.prisma.internshipApplication.create({
        data: {
          tenantId,
          postingId,
          studentId,
          status: 'Applied',
          resumeFileId: dto?.resumeFileId || null,
          remarks: dto?.remarks || null,
        },
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictException('You have already applied to this internship.');
      }
      throw err;
    }
  }

  async getInternshipMentors(tenantId: string) {
    return this.prisma.staffProfile.findMany({
      where: {
        tenantId,
        OR: [
          { staffType: { in: ['Teaching', 'teaching', 'Faculty', 'faculty', 'FACULTY'] } },
          { designation: { contains: 'Prof', mode: 'insensitive' } },
          { designation: { contains: 'Lecturer', mode: 'insensitive' } },
          { user: { role: 'FACULTY' } },
        ],
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        designation: true,
        department: { select: { code: true, name: true } },
      },
      orderBy: { firstName: 'asc' },
    });
  }

  async getInternshipApplications(tenantId: string, user?: any, query?: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const userId = user?.id || user?.userId || user?.sub;
    const baseWhere: any = { tenantId };
    if (role === 'FACULTY' && userId) {
      const staff = await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } });
      if (!staff) {
        return isPagedRequest(query) ? pagedResult([], 0, 1, 25, { counts: { all: 0 } }) : [];
      }
      baseWhere.mentorStaffId = staff.id;
    }

    const paged = isPagedRequest(query);
    const where: any = { ...baseWhere };
    if (paged) {
      const search = String(query?.search || '').trim();
      const status = String(query?.status || '').trim();
      const postingId = String(query?.postingId || '').trim();
      const needsAction = String(query?.needsAction || '').toLowerCase() === 'true' || query?.needsAction === true;
      if (search) {
        where.OR = [
          { student: { firstName: { contains: search, mode: 'insensitive' } } },
          { student: { lastName: { contains: search, mode: 'insensitive' } } },
          { student: { rollNumber: { contains: search, mode: 'insensitive' } } },
          { posting: { companyName: { contains: search, mode: 'insensitive' } } },
          { posting: { roleTitle: { contains: search, mode: 'insensitive' } } },
        ];
      }
      if (status && status.toLowerCase() !== 'all') {
        where.status = status;
      }
      if (postingId && postingId.toLowerCase() !== 'all') {
        where.postingId = postingId;
      }
      if (needsAction) {
        where.AND = [
          ...(where.AND || []),
          {
            OR: [
              {
                status: 'Accepted',
                OR: [
                  { mentorStaffId: null },
                  { supervisorTokens: { none: { revokedAt: null } } },
                ],
              },
              { submissions: { some: { status: { not: 'Reviewed' } } } },
            ],
          },
        ];
      }
    }

    const { page, pageSize, skip, take, orderBy } = paged
      ? parsePaging(query, ['createdAt', 'status'], 'createdAt:desc')
      : { page: 1, pageSize: undefined, skip: undefined, take: undefined, orderBy: { createdAt: 'desc' as const } };

    const [items, total] = await Promise.all([
      this.prisma.internshipApplication.findMany({
        where,
        include: {
          posting: { include: { milestones: { orderBy: { order: 'asc' } } } },
          student: {
            select: {
              id: true,
              rollNumber: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
              program: { select: { name: true } },
              cohort: { select: { name: true } },
              section: { select: { name: true } },
            },
          },
          mentor: { select: { id: true, firstName: true, lastName: true, designation: true } },
          resumeFile: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } },
          submissions: {
            include: {
              milestone: true,
              file: { select: { id: true, originalName: true } },
            },
          },
          supervisorTokens: {
            where: { revokedAt: null },
            select: { id: true, supervisorName: true, supervisorEmail: true, expiresAt: true, createdAt: true },
          },
        },
        orderBy,
        ...(paged ? { skip, take } : {}),
      }),
      paged ? this.prisma.internshipApplication.count({ where }) : Promise.resolve(0),
    ]);

    if (!paged) return items;

    let counts: Record<string, number> | undefined;
    if (String(query?.withCounts) === 'true' || String(query?.withCounts) === '1') {
      const [grouped, needsActionCount] = await Promise.all([
        this.prisma.internshipApplication.groupBy({
          by: ['status'],
          where: baseWhere,
          _count: { _all: true },
        }),
        this.prisma.internshipApplication.count({
          where: {
            ...baseWhere,
            OR: [
              {
                status: 'Accepted',
                OR: [
                  { mentorStaffId: null },
                  { supervisorTokens: { none: { revokedAt: null } } },
                ],
              },
              { submissions: { some: { status: { not: 'Reviewed' } } } },
            ],
          },
        }),
      ]);
      counts = { all: 0, Applied: 0, Selected: 0, Accepted: 0, Completed: 0, Rejected: 0, Declined: 0, NeedsAction: needsActionCount };
      for (const g of grouped) {
        counts.all += g._count._all;
        counts[g.status] = g._count._all;
      }
    }

    return pagedResult(items, total, page, pageSize!, { counts });
  }

  async exportInternshipApplications(tenantId: string, user: any, query: any, res: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const userId = user?.id || user?.userId || user?.sub;
    const where: any = { tenantId };
    if (role === 'FACULTY' && userId) {
      const staff = await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } });
      if (staff) where.mentorStaffId = staff.id;
      else where.id = '00000000-0000-0000-0000-000000000000';
    }
    const search = String(query?.search || '').trim();
    const status = String(query?.status || '').trim();
    const postingId = String(query?.postingId || '').trim();
    if (search) {
      where.OR = [
        { student: { firstName: { contains: search, mode: 'insensitive' } } },
        { student: { lastName: { contains: search, mode: 'insensitive' } } },
        { student: { rollNumber: { contains: search, mode: 'insensitive' } } },
        { posting: { companyName: { contains: search, mode: 'insensitive' } } },
        { posting: { roleTitle: { contains: search, mode: 'insensitive' } } },
      ];
    }
    if (status && status.toLowerCase() !== 'all') where.status = status;
    if (postingId && postingId.toLowerCase() !== 'all') where.postingId = postingId;

    const rows = await this.prisma.internshipApplication.findMany({
      where,
      include: {
        posting: { select: { companyName: true, roleTitle: true } },
        student: { select: { rollNumber: true, firstName: true, lastName: true, program: { select: { name: true } } } },
        mentor: { select: { firstName: true, lastName: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_ROW_CAP + 1,
    });

    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'internship-applications',
      sheetName: 'Internship Applications',
      columns: [
        { header: 'Roll Number', value: (a) => a.student?.rollNumber || 'N/A' },
        { header: 'Student Name', value: (a) => `${a.student?.firstName || ''} ${a.student?.lastName || ''}`.trim() },
        { header: 'Program', value: (a) => a.student?.program?.name || '' },
        { header: 'Company', value: (a) => a.posting?.companyName || '' },
        { header: 'Role', value: (a) => a.posting?.roleTitle || '' },
        { header: 'Status', value: (a) => a.status || 'Applied' },
        { header: 'Faculty Mentor', value: (a) => (a.mentor ? `${a.mentor.firstName} ${a.mentor.lastName || ''}`.trim() : 'Unassigned') },
        { header: 'Applied Date', value: (a) => formatDateDDMMYYYY(a.createdAt) },
      ],
      rows,
    });
  }

  /** Student's own internship applications, newest first. */
  async getMyInternshipApplications(tenantId: string, studentId: string) {
    return this.prisma.internshipApplication.findMany({
      where: { tenantId, studentId },
      include: {
        posting: true,
        mentor: { select: { id: true, firstName: true, lastName: true, designation: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * TPO decision on an internship application. Allowed moves:
   *   Applied → Selected | Rejected;  Selected → Accepted | Rejected.
   * Selecting takes a seat; rejecting a selected student gives it back. The student is notified.
   */
  async updateInternshipApplication(
    tenantId: string,
    id: string,
    dto: { status?: string; mentorStaffId?: string | null; remarks?: string; rejectionReason?: string; offerLetterFileId?: string },
  ) {
    const app = await this.prisma.internshipApplication.findFirst({
      where: { id, tenantId },
      include: { posting: true, student: { select: { userId: true } } },
    });
    if (!app) throw new NotFoundException('Internship application not found.');

    if (dto.mentorStaffId) {
      const staff = await this.prisma.staffProfile.findFirst({
        where: { id: dto.mentorStaffId, tenantId },
        select: { id: true },
      });
      if (!staff) throw new BadRequestException('Selected mentor staff not found.');
    }

    const target = dto.status ? String(dto.status) : '';
    if (target && target !== app.status) {
      const allowed: Record<string, string[]> = {
        Applied: ['Selected', 'Rejected'],
        Selected: ['Accepted', 'Rejected'],
        Accepted: ['Completed'],
      };
      if (!(allowed[app.status] || []).includes(target)) {
        throw new BadRequestException(`An application in "${app.status}" cannot move to "${target}".`);
      }
      if (target === 'Rejected' && !String(dto.rejectionReason || dto.remarks || '').trim()) {
        throw new BadRequestException('A rejection reason is required.');
      }
      if (target === 'Completed') {
        // Completion needs every milestone of the posting reviewed.
        const [milestones, reviewed] = await Promise.all([
          this.prisma.internshipMilestone.count({ where: { tenantId, postingId: app.postingId } }),
          this.prisma.internshipMilestoneSubmission.count({
            where: { tenantId, applicationId: app.id, status: 'Reviewed' },
          }),
        ]);
        if (milestones === 0) throw new BadRequestException('Add milestones to this internship before marking it complete.');
        if (reviewed < milestones) {
          throw new BadRequestException(`${milestones - reviewed} milestone(s) are not reviewed yet.`);
        }
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (target === 'Selected' && app.status === 'Applied') {
        const taken = await tx.internshipPosting.updateMany({
          where: { id: app.postingId, tenantId, availableSeats: { gt: 0 } },
          data: { availableSeats: { decrement: 1 } },
        });
        if (taken.count !== 1) throw new BadRequestException('No seats left for this internship.');
      }
      if (target === 'Rejected' && app.status === 'Selected') {
        await tx.internshipPosting.update({
          where: { id: app.postingId },
          data: { availableSeats: { increment: 1 } },
        });
      }
      const claim = await tx.internshipApplication.updateMany({
        where: { id, tenantId, status: app.status },
        data: {
          ...(target ? { status: target } : {}),
          ...(dto.mentorStaffId !== undefined ? { mentorStaffId: dto.mentorStaffId || null } : {}),
          ...(dto.remarks !== undefined ? { remarks: dto.remarks } : {}),
          ...(dto.rejectionReason !== undefined ? { rejectionReason: dto.rejectionReason } : target === 'Rejected' && dto.remarks ? { rejectionReason: dto.remarks } : {}),
          ...(dto.offerLetterFileId !== undefined ? { offerLetterFileId: dto.offerLetterFileId || null } : {}),
        },
      });
      if (claim.count !== 1) throw new BadRequestException('This application was changed by someone else; please refresh.');
      if (target && app.student?.userId) {
        await tx.notification.create({
          data: {
            tenantId,
            userId: app.student.userId,
            title: `Internship update: ${app.posting.companyName}`,
            message: `Your application for ${app.posting.roleTitle} at ${app.posting.companyName} is now: ${target}.`,
            type: 'placement',
          },
        });
      }
      return tx.internshipApplication.findFirst({
        where: { id, tenantId },
        include: {
          posting: true,
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
          mentor: { select: { id: true, firstName: true, lastName: true } },
        },
      });
    });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Internship Applications',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Internship application ${app.status}${target ? ` → ${target}` : ''}`,
      oldValue: app.status,
      newValue: target || app.status,
    });
    return updated;
  }

  /** Student accepts or declines an internship they were selected for. */
  async respondToInternship(
    tenantId: string,
    studentId: string,
    id: string,
    decision?: string,
    reason?: string,
    joiningLetterFileId?: string,
  ) {
    const clean = String(decision || '').trim();
    if (clean !== 'Accepted' && clean !== 'Declined') {
      throw new BadRequestException('Response must be Accepted or Declined.');
    }
    if (clean === 'Declined' && !String(reason || '').trim()) {
      throw new BadRequestException('Please provide a reason for declining the internship offer.');
    }
    const app = await this.prisma.internshipApplication.findFirst({ where: { id, tenantId, studentId } });
    if (!app) throw new NotFoundException('Internship application not found for your account.');
    if (app.status !== 'Selected') throw new BadRequestException('You can only respond after you are selected.');
    return this.prisma.$transaction(async (tx) => {
      if (clean === 'Declined') {
        await tx.internshipPosting.update({ where: { id: app.postingId }, data: { availableSeats: { increment: 1 } } });
      } else if (clean === 'Accepted') {
        // Accepting closes student's other pending/selected applications
        const others = await tx.internshipApplication.findMany({
          where: { tenantId, studentId, id: { not: id }, status: { in: ['Applied', 'Selected'] } },
        });
        for (const o of others) {
          if (o.status === 'Selected') {
            await tx.internshipPosting.update({ where: { id: o.postingId }, data: { availableSeats: { increment: 1 } } });
          }
          await tx.internshipApplication.update({
            where: { id: o.id },
            data: { status: 'Declined', declineReason: 'Auto-closed upon accepting another internship offer.' },
          });
        }
      }
      return tx.internshipApplication.update({
        where: { id },
        data: {
          status: clean,
          ...(clean === 'Declined' ? { declineReason: String(reason).trim() } : {}),
          ...(joiningLetterFileId ? { joiningLetterFileId } : {}),
        },
        include: { posting: true },
      });
    });
  }

  async createInternshipMilestone(
    tenantId: string,
    postingId: string,
    user: any,
    dto: { title: string; description?: string; dueDate?: string; weight?: number; order?: number; fileRequired?: boolean },
  ) {
    const posting = await this.prisma.internshipPosting.findFirst({ where: { id: postingId, tenantId } });
    if (!posting) throw new NotFoundException('Internship posting not found.');
    const title = String(dto?.title || '').trim();
    if (!title) throw new BadRequestException('Milestone title is required.');

    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    if (role === 'FACULTY') {
      const userId = user?.id || user?.userId || user?.sub;
      const staff = userId ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } }) : null;
      const assigned = staff
        ? await this.prisma.internshipApplication.findFirst({
            where: { tenantId, postingId, mentorStaffId: staff.id },
            select: { id: true },
          })
        : null;
      if (!assigned) {
        throw new ForbiddenException('Only TPO or the assigned faculty mentor can define milestones for this posting.');
      }
    }

    return this.prisma.internshipMilestone.create({
      data: {
        tenantId,
        postingId,
        title,
        description: dto?.description || null,
        dueDate: dto?.dueDate ? new Date(dto.dueDate) : null,
        weight: dto?.weight !== undefined ? Number(dto.weight) : 10,
        order: dto?.order !== undefined ? Number(dto.order) : 1,
        fileRequired: dto?.fileRequired !== undefined ? Boolean(dto.fileRequired) : true,
      },
    });
  }

  async updateInternshipMilestone(tenantId: string, milestoneId: string, user: any, dto: any) {
    const ms = await this.prisma.internshipMilestone.findFirst({ where: { id: milestoneId, tenantId } });
    if (!ms) throw new NotFoundException('Internship milestone not found.');
    return this.prisma.internshipMilestone.update({
      where: { id: milestoneId },
      data: {
        ...(dto?.title ? { title: String(dto.title).trim() } : {}),
        ...(dto?.description !== undefined ? { description: dto.description || null } : {}),
        ...(dto?.dueDate !== undefined ? { dueDate: dto.dueDate ? new Date(dto.dueDate) : null } : {}),
        ...(dto?.weight !== undefined ? { weight: Number(dto.weight) } : {}),
        ...(dto?.order !== undefined ? { order: Number(dto.order) } : {}),
        ...(dto?.fileRequired !== undefined ? { fileRequired: Boolean(dto.fileRequired) } : {}),
      },
    });
  }

  async deleteInternshipMilestone(tenantId: string, milestoneId: string, user: any) {
    const ms = await this.prisma.internshipMilestone.findFirst({ where: { id: milestoneId, tenantId } });
    if (!ms) throw new NotFoundException('Internship milestone not found.');
    const subs = await this.prisma.internshipMilestoneSubmission.count({ where: { milestoneId, tenantId } });
    if (subs > 0) {
      throw new BadRequestException('Cannot delete a milestone that already has student submissions.');
    }
    await this.prisma.internshipMilestone.delete({ where: { id: milestoneId } });
    return { deleted: true, id: milestoneId };
  }

  async getMyInternshipWorkspace(tenantId: string, studentId: string, applicationId?: string) {
    const allApps = await this.prisma.internshipApplication.findMany({
      where: {
        tenantId,
        studentId,
        status: { in: ['Selected', 'Accepted', 'Completed'] },
      },
      include: {
        posting: {
          include: {
            milestones: { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] },
          },
        },
        mentor: {
          select: { id: true, firstName: true, lastName: true, email: true, designation: true },
        },
        submissions: {
          include: {
            file: { select: { id: true, originalName: true, sizeBytes: true } },
            reviewedBy: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    const activeApp = (applicationId ? allApps.find((a) => a.id === applicationId) : null) || allApps[0] || null;
    if (!activeApp) {
      return { active: false, message: 'No active internship', application: null, applications: [], milestones: [] };
    }

    const subByMilestone = new Map(activeApp.submissions.map((s) => [s.milestoneId, s]));
    const milestones = (activeApp.posting?.milestones || []).map((m) => ({
      ...m,
      submission: subByMilestone.get(m.id) || null,
    }));

    return {
      active: true,
      applications: allApps.map((a) => ({
        id: a.id,
        status: a.status,
        companyName: a.posting?.companyName || '',
        roleTitle: a.posting?.roleTitle || '',
      })),
      application: {
        id: activeApp.id,
        status: activeApp.status,
        certificateNumber: activeApp.certificateNumber || null,
        certificateIssuedAt: activeApp.certificateIssuedAt || null,
        finalReportFileId: activeApp.finalReportFileId || null,
        finalReportNote: activeApp.finalReportNote || null,
        weeklyLogsJson: Array.isArray(activeApp.weeklyLogsJson) ? activeApp.weeklyLogsJson : [],
        reportScore: activeApp.reportScore ?? null,
        vivaScore: activeApp.vivaScore ?? null,
        creditsEarned: activeApp.creditsEarned ?? null,
        offerLetterFileId: activeApp.offerLetterFileId || null,
        joiningLetterFileId: activeApp.joiningLetterFileId || null,
        posting: activeApp.posting,
        mentor: activeApp.mentor
          ? {
              id: activeApp.mentor.id,
              name: `${activeApp.mentor.firstName} ${activeApp.mentor.lastName || ''}`.trim(),
              designation: activeApp.mentor.designation,
              email: activeApp.mentor.email,
            }
          : null,
      },
      milestones,
    };
  }

  async submitMilestone(
    tenantId: string,
    studentId: string,
    userId: string | undefined,
    milestoneId: string,
    dto: { fileId?: string; note?: string },
  ) {
    const milestone = await this.prisma.internshipMilestone.findFirst({
      where: { id: milestoneId, tenantId },
    });
    if (!milestone) throw new NotFoundException('Internship milestone not found.');

    const activeApp = await this.prisma.internshipApplication.findFirst({
      where: {
        tenantId,
        studentId,
        postingId: milestone.postingId,
        status: 'Accepted',
      },
    });
    if (!activeApp) {
      throw new ForbiddenException('Accept the internship first; milestones open after you accept.');
    }

    const cleanNote = String(dto?.note || '').trim();
    if (!dto?.fileId && !cleanNote) {
      throw new BadRequestException('Please attach a deliverable file or enter a progress note before submitting.');
    }
    if (milestone.fileRequired && !dto?.fileId && !cleanNote) {
      throw new BadRequestException('Deliverable file is required for this milestone.');
    }

    if (dto?.fileId) {
      const f = await this.prisma.storedFile.findFirst({
        where: { id: dto.fileId, tenantId },
        select: { id: true, uploadedByUserId: true },
      });
      if (!f || (userId && f.uploadedByUserId && f.uploadedByUserId !== userId)) {
        throw new BadRequestException('Invalid submission file.');
      }
    }

    return this.prisma.internshipMilestoneSubmission.upsert({
      where: {
        applicationId_milestoneId: {
          applicationId: activeApp.id,
          milestoneId,
        },
      },
      update: {
        fileId: dto?.fileId || null,
        note: dto?.note || null,
        status: 'Submitted',
      },
      create: {
        tenantId,
        applicationId: activeApp.id,
        milestoneId,
        studentId,
        fileId: dto?.fileId || null,
        note: dto?.note || null,
        status: 'Submitted',
      },
    });
  }

  async reviewMilestoneSubmission(
    tenantId: string,
    user: any,
    submissionId: string,
    dto: { score?: number; feedback?: string; decision?: string },
  ) {
    const sub = await this.prisma.internshipMilestoneSubmission.findFirst({
      where: { id: submissionId, tenantId },
      include: {
        application: { select: { id: true, mentorStaffId: true } },
        milestone: { select: { id: true, title: true, weight: true } },
      },
    });
    if (!sub) throw new NotFoundException('Milestone submission not found.');

    const role = String(user?.baseRole || user?.role || '').toUpperCase().replace(/-/g, '_');
    const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
    const userId = user?.id || user?.userId || user?.sub;
    const staff = userId
      ? await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } })
      : null;

    if (!isAdmin && role === 'FACULTY') {
      if (!staff || sub.application.mentorStaffId !== staff.id) {
        throw new ForbiddenException('You can only review and score your own mentees milestones.');
      }
    }

    const decision = String(dto?.decision || 'Approved').trim();
    const isRevision = decision.toLowerCase().includes('revision');
    const score = dto?.score !== undefined && dto?.score !== null ? Number(dto.score) : undefined;
    if (!isRevision && (score === undefined || !Number.isFinite(score) || score < 0 || score > 100)) {
      throw new BadRequestException('Score must be between 0 and 100.');
    }
    if (isRevision && !String(dto?.feedback || '').trim()) {
      throw new BadRequestException('Feedback reason is required when requesting a revision.');
    }

    const activeSupCount = await this.prisma.internshipSupervisorToken.count({
      where: { tenantId, applicationId: sub.application.id, revokedAt: null, expiresAt: { gt: new Date() } },
    });
    const mentorScoreVal = score !== undefined ? Math.round(score) : sub.mentorScore;
    const mentorStatusVal = isRevision ? 'Revision Requested' : 'Approved';
    const nextOverallStatus = isRevision
      ? 'Revision Requested'
      : activeSupCount === 0 || sub.supervisorStatus === 'Approved'
      ? 'Reviewed'
      : 'Submitted';
    const combinedScore =
      nextOverallStatus === 'Reviewed'
        ? sub.supervisorScore !== null && sub.supervisorScore !== undefined && mentorScoreVal !== null && mentorScoreVal !== undefined
          ? Math.round((Number(mentorScoreVal) + Number(sub.supervisorScore)) / 2)
          : (mentorScoreVal ?? sub.supervisorScore ?? 0)
        : mentorScoreVal;

    const reviewed = await this.prisma.internshipMilestoneSubmission.update({
      where: { id: submissionId },
      data: {
        score: combinedScore ?? null,
        feedback: dto?.feedback || sub.feedback || null,
        mentorStatus: mentorStatusVal,
        mentorScore: mentorScoreVal ?? null,
        mentorFeedback: dto?.feedback || null,
        status: nextOverallStatus,
        reviewedByStaffId: staff?.id || null,
        reviewedAt: new Date(),
      },
      include: { student: { select: { userId: true } } },
    });
    if (reviewed.student?.userId) {
      await this.prisma.notification
        .create({
          data: {
            tenantId,
            userId: reviewed.student.userId,
            title: 'Internship milestone reviewed',
            message: `"${sub.milestone.title}" was reviewed: ${Math.round(score)}/100.`,
            type: 'placement',
          },
        })
        .catch(() => null);
    }
    return reviewed;
  }

  async createSupervisorToken(
    tenantId: string,
    applicationId: string,
    dto: { supervisorName?: string; supervisorEmail?: string; expiresInDays?: number },
  ) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: applicationId, tenantId } });
    if (!app) throw new NotFoundException('Internship application not found.');

    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const days = Math.max(1, Math.min(90, Number(dto?.expiresInDays || 14)));
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    const created = await this.prisma.internshipSupervisorToken.create({
      data: {
        tenantId,
        applicationId,
        tokenHash,
        supervisorName: dto?.supervisorName || null,
        supervisorEmail: dto?.supervisorEmail || null,
        expiresAt,
      },
    });

    return {
      tokenId: created.id,
      token: rawToken,
      expiresAt: created.expiresAt,
      portalPath: `/unilms/supervisor/portal?token=${rawToken}`,
    };
  }

  async revokeSupervisorToken(tenantId: string, tokenId: string) {
    const res = await this.prisma.internshipSupervisorToken.updateMany({
      where: { id: tokenId, tenantId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (res.count === 0) throw new NotFoundException('Active supervisor token not found.');
    return { revoked: true, tokenId };
  }

  private async verifySupervisorToken(rawToken: string) {
    const clean = String(rawToken || '').trim();
    if (!clean) throw new ForbiddenException('Supervisor token is required.');
    const tokenHash = crypto.createHash('sha256').update(clean).digest('hex');
    const rec = await this.prisma.internshipSupervisorToken.findFirst({
      where: { tokenHash },
      include: {
        application: {
          include: {
            student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
            posting: { include: { milestones: { orderBy: { order: 'asc' } } } },
            submissions: {
              include: {
                milestone: true,
                file: { select: { id: true, originalName: true } },
              },
            },
          },
        },
      },
    });
    if (!rec || rec.revokedAt || new Date() > new Date(rec.expiresAt)) {
      throw new ForbiddenException('Supervisor link is invalid, expired, or has been revoked.');
    }
    return rec;
  }

  async getSupervisorPortal(rawToken: string) {
    const rec = await this.verifySupervisorToken(rawToken);
    // Strip faculty mentor's scores/feedback so the industry supervisor scores independently
    const sanitizedSubs = (rec.application.submissions || []).map((s: any) => ({
      id: s.id,
      milestoneId: s.milestoneId,
      milestone: s.milestone,
      file: s.file,
      note: s.note,
      status: s.status,
      supervisorStatus: s.supervisorStatus,
      supervisorScore: s.supervisorScore,
      supervisorFeedback: s.supervisorFeedback,
      reviewedBySupervisor: s.reviewedBySupervisor,
      updatedAt: s.updatedAt,
    }));
    return {
      supervisorName: rec.supervisorName,
      expiresAt: rec.expiresAt,
      student: rec.application.student,
      posting: rec.application.posting,
      milestones: rec.application.posting.milestones,
      submissions: sanitizedSubs,
      finalEval: rec.application.supervisorFinalEvalJson || null,
    };
  }

  async scoreMilestoneAsSupervisor(
    rawToken: string,
    submissionId: string,
    dto: { score?: number; feedback?: string; decision?: string },
  ) {
    const rec = await this.verifySupervisorToken(rawToken);
    const sub = await this.prisma.internshipMilestoneSubmission.findFirst({
      where: { id: submissionId, applicationId: rec.applicationId, tenantId: rec.tenantId },
    });
    if (!sub) {
      throw new ForbiddenException('Submission does not belong to this supervisor token.');
    }
    const decision = String(dto?.decision || 'Approved').trim();
    const isRevision = decision.toLowerCase().includes('revision');
    const score = dto?.score !== undefined && dto?.score !== null ? Number(dto.score) : undefined;
    if (!isRevision && (score === undefined || !Number.isFinite(score) || score < 0 || score > 100)) {
      throw new BadRequestException('Score must be between 0 and 100.');
    }
    if (isRevision && !String(dto?.feedback || '').trim()) {
      throw new BadRequestException('Feedback reason is required when requesting a revision.');
    }
    const supScoreVal = score !== undefined ? Math.round(score) : sub.supervisorScore;
    const supStatusVal = isRevision ? 'Revision Requested' : 'Approved';
    const nextOverallStatus = isRevision
      ? 'Revision Requested'
      : sub.mentorStatus === 'Approved'
      ? 'Reviewed'
      : 'Submitted';
    const combinedScore =
      nextOverallStatus === 'Reviewed'
        ? sub.mentorScore !== null && sub.mentorScore !== undefined && supScoreVal !== null && supScoreVal !== undefined
          ? Math.round((Number(sub.mentorScore) + Number(supScoreVal)) / 2)
          : (supScoreVal ?? sub.mentorScore ?? 0)
        : supScoreVal;

    return this.prisma.internshipMilestoneSubmission.update({
      where: { id: submissionId },
      data: {
        score: combinedScore ?? null,
        supervisorStatus: supStatusVal,
        supervisorScore: supScoreVal ?? null,
        supervisorFeedback: dto?.feedback || null,
        status: nextOverallStatus,
        reviewedBySupervisor: rec.supervisorName || rec.supervisorEmail || 'Industry Supervisor',
        reviewedAt: new Date(),
      },
    });
  }

  async submitSupervisorFinalEval(rawToken: string, dto: any) {
    const rec = await this.verifySupervisorToken(rawToken);
    const evalPayload = {
      attendanceRating: Number(dto?.attendanceRating || 0),
      technicalRating: Number(dto?.technicalRating || 0),
      teamworkRating: Number(dto?.teamworkRating || 0),
      communicationRating: Number(dto?.communicationRating || 0),
      comments: String(dto?.comments || '').trim(),
      submittedAt: new Date().toISOString(),
      supervisorName: rec.supervisorName || rec.supervisorEmail || 'Industry Supervisor',
    };
    return this.prisma.internshipApplication.update({
      where: { id: rec.applicationId },
      data: { supervisorFinalEvalJson: evalPayload as any },
      select: { id: true, supervisorFinalEvalJson: true },
    });
  }

  async addInternshipWeeklyLog(
    tenantId: string,
    studentId: string,
    applicationId: string,
    dto: { week?: number | string; hours?: number; summary: string; attendancePct?: number },
  ) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: applicationId, tenantId, studentId } });
    if (!app) throw new NotFoundException('Internship application not found.');
    const summary = String(dto?.summary || '').trim();
    if (!summary) throw new BadRequestException('Weekly log summary is required.');
    const existingLogs = Array.isArray(app.weeklyLogsJson) ? (app.weeklyLogsJson as any[]) : [];
    const nextLogs = [
      ...existingLogs,
      {
        week: dto?.week || existingLogs.length + 1,
        hours: Number(dto?.hours || 40),
        attendancePct: Number(dto?.attendancePct ?? 100),
        summary,
        loggedAt: new Date().toISOString(),
      },
    ];
    return this.prisma.internshipApplication.update({
      where: { id: applicationId },
      data: { weeklyLogsJson: nextLogs as any },
      select: { id: true, weeklyLogsJson: true },
    });
  }

  async submitInternshipFinalReport(
    tenantId: string,
    studentId: string,
    applicationId: string,
    dto: { finalReportFileId?: string; finalReportNote?: string },
  ) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: applicationId, tenantId, studentId } });
    if (!app) throw new NotFoundException('Internship application not found.');
    if (!dto?.finalReportFileId && !String(dto?.finalReportNote || '').trim()) {
      throw new BadRequestException('Upload your final report file or enter a summary note.');
    }
    return this.prisma.internshipApplication.update({
      where: { id: applicationId },
      data: {
        ...(dto?.finalReportFileId ? { finalReportFileId: dto.finalReportFileId } : {}),
        ...(dto?.finalReportNote ? { finalReportNote: String(dto.finalReportNote).trim() } : {}),
      },
    });
  }

  async gradeFinalInternship(
    tenantId: string,
    user: any,
    applicationId: string,
    dto: { reportScore?: number; vivaScore?: number; creditsEarned?: number },
  ) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: applicationId, tenantId } });
    if (!app) throw new NotFoundException('Internship application not found.');
    return this.prisma.internshipApplication.update({
      where: { id: applicationId },
      data: {
        ...(dto?.reportScore !== undefined ? { reportScore: Number(dto.reportScore) } : {}),
        ...(dto?.vivaScore !== undefined ? { vivaScore: Number(dto.vivaScore) } : {}),
        ...(dto?.creditsEarned !== undefined ? { creditsEarned: Number(dto.creditsEarned) } : {}),
      },
    });
  }

  async completeInternshipWithCertificate(tenantId: string, applicationId: string, dto: { creditsEarned?: number }) {
    const app = await this.prisma.internshipApplication.findFirst({
      where: { id: applicationId, tenantId },
      include: { posting: true, student: true },
    });
    if (!app) throw new NotFoundException('Internship application not found.');

    const [milestones, reviewed] = await Promise.all([
      this.prisma.internshipMilestone.count({ where: { tenantId, postingId: app.postingId } }),
      this.prisma.internshipMilestoneSubmission.count({
        where: { tenantId, applicationId: app.id, status: 'Reviewed' },
      }),
    ]);
    if (milestones === 0) throw new BadRequestException('Add milestones to this internship before issuing completion certificate.');
    if (reviewed < milestones) {
      throw new BadRequestException(`${milestones - reviewed} milestone(s) are not reviewed yet.`);
    }

    const certNum = app.certificateNumber || `INT-CERT-${new Date().getUTCFullYear()}-${app.id.slice(0, 6).toUpperCase()}`;
    const resolvedCredits =
      dto?.creditsEarned !== undefined && dto?.creditsEarned !== null && String(dto.creditsEarned) !== ''
        ? Number(dto.creditsEarned)
        : (app.creditsEarned ?? (app.posting as any)?.credits ?? 4);
    const updated = await this.prisma.internshipApplication.update({
      where: { id: applicationId },
      data: {
        status: 'Completed',
        certificateNumber: certNum,
        certificateIssuedAt: new Date(),
        creditsEarned: Number.isFinite(resolvedCredits) ? resolvedCredits : 4,
      },
      include: { posting: true, student: true, mentor: true },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Internship Completion',
      action: 'UPDATE',
      recordId: applicationId,
      recordLabel: `Internship Certified: ${certNum} for ${app.student?.rollNumber || app.studentId}`,
    });

    return updated;
  }
}
