import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import {
  computeStudentCgpaAndBacklogs,
  evaluateDriveEligibility,
} from '../../common/helpers/student-academics.helper';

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
        location: dto.location || 'Pan-India',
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
  async findAllApplications(tenantId: string, driveId?: string, studentId?: string) {
    const apps = await this.prisma.placementApplication.findMany({
      where: {
        tenantId,
        ...(driveId ? { driveId } : {}),
        ...(studentId ? { studentId } : {}),
      },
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
      orderBy: { createdAt: 'desc' },
    });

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
    return enriched;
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

  async exportShortlistCsv(tenantId: string, driveId: string): Promise<string> {
    const apps = await this.findAllApplications(tenantId, driveId);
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

  async createOffer(tenantId: string, dto: any) {
    if (!dto.studentId || !dto.companyId || !dto.jobRole) {
      throw new BadRequestException('Student ID, Company ID and Job Role are required');
    }

    const ctc = dto.ctc ? parseFloat(String(dto.ctc)) : 10.0;

    const created = await this.prisma.placementOffer.create({
      data: {
        tenantId,
        studentId: dto.studentId,
        companyId: dto.companyId,
        jobRole: dto.jobRole,
        ctc,
        offerDate: dto.offerDate ? new Date(dto.offerDate) : new Date(),
        offerLetterRef: dto.offerLetterRef || dto.ref_no || `OFFER-${Date.now().toString().slice(-4)}`,
        status: dto.status || 'Accepted',
        department: dto.department || 'Computer Science & Engineering'
      },
      include: {
        company: true,
        student: { include: { program: true } }
      }
    });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Job Offers',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Offer ${created.offerLetterRef}: ${created.company?.name || ''} ₹${ctc}LPA → ${created.student?.rollNumber || dto.studentId}`,
    });
    return created;
  }

  async updateOffer(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.placementOffer.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Placement offer not found.');

    const updated = await this.prisma.placementOffer.update({
      where: { id },
      data: {
        companyId: dto.companyId || existing.companyId,
        studentId: dto.studentId || existing.studentId,
        jobRole: dto.jobRole || existing.jobRole,
        ctc: dto.ctc !== undefined ? parseFloat(String(dto.ctc)) : existing.ctc,
        offerDate: dto.offerDate ? new Date(dto.offerDate) : existing.offerDate,
        offerLetterRef: dto.offerLetterRef || existing.offerLetterRef,
        status: dto.status || existing.status,
        department: dto.department || existing.department
      },
      include: {
        company: true,
        student: { include: { program: true } }
      }
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Job Offers',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Offer ${updated.offerLetterRef}`,
      before: existing,
      after: updated,
      fields: ['jobRole', 'ctc', 'status'],
    });
    return updated;
  }

  async deleteOffer(tenantId: string, id: string) {
    const existing = await this.prisma.placementOffer.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Placement offer not found.');

    const deleted = await this.prisma.placementOffer.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Job Offers',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Offer deleted: ${existing.offerLetterRef}`,
    });
    return deleted;
  }

  // ==========================================
  // 5. INTERNSHIP POSTINGS & MILESTONES
  // ==========================================
  async findAllInternships(tenantId: string) {
    return this.prisma.internshipPosting.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' }
    });
  }

  async createInternship(tenantId: string, dto: any) {
    if (!dto.companyName && !dto.company_name) {
      throw new BadRequestException('Company name is required');
    }

    const milestones = dto.milestones || [
      dto.milestone_1 || dto.milestone1 || 'Mid-term Technical Presentation',
      dto.milestone_2 || dto.milestone2 || 'Final Production PR Merge & Review'
    ];

    const created = await this.prisma.internshipPosting.create({
      data: {
        tenantId,
        companyName: dto.companyName || dto.company_name,
        roleTitle: dto.roleTitle || dto.role_title || 'Software Engineering Intern',
        workMode: dto.workMode || dto.work_mode || 'Hybrid',
        location: dto.location || 'Pan-India',
        stipendAmount: dto.stipendAmount ? parseFloat(String(dto.stipendAmount)) : (dto.stipend ? parseFloat(String(dto.stipend)) : 50000.0),
        totalSeats: dto.totalSeats !== undefined ? parseInt(String(dto.totalSeats), 10) : (dto.total_seats !== undefined ? parseInt(String(dto.total_seats), 10) : 5),
        availableSeats: dto.availableSeats !== undefined ? parseInt(String(dto.availableSeats), 10) : (dto.available_seats !== undefined ? parseInt(String(dto.available_seats), 10) : 5),
        startDate: dto.startDate ? new Date(dto.startDate) : (dto.start_date ? new Date(dto.start_date) : null),
        endDate: dto.endDate ? new Date(dto.endDate) : (dto.end_date ? new Date(dto.end_date) : null),
        milestonesJson: JSON.stringify(milestones),
        status: dto.status || 'Published'
      }
    });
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

    let milestonesJson = existing.milestonesJson;
    if (dto.milestones) {
      milestonesJson = JSON.stringify(dto.milestones);
    } else if (dto.milestone_1 || dto.milestone1 || dto.milestone_2 || dto.milestone2) {
      const current = existing.milestonesJson ? JSON.parse(existing.milestonesJson) : [];
      const m1 = dto.milestone_1 || dto.milestone1 || current[0] || 'Milestone 1';
      const m2 = dto.milestone_2 || dto.milestone2 || current[1] || 'Milestone 2';
      milestonesJson = JSON.stringify([m1, m2]);
    }

    const updated = await this.prisma.internshipPosting.update({
      where: { id },
      data: {
        companyName: dto.companyName || dto.company_name || existing.companyName,
        roleTitle: dto.roleTitle || dto.role_title || existing.roleTitle,
        workMode: dto.workMode || dto.work_mode || existing.workMode,
        location: dto.location !== undefined ? dto.location : existing.location,
        stipendAmount: dto.stipendAmount !== undefined ? parseFloat(String(dto.stipendAmount)) : (dto.stipend !== undefined ? parseFloat(String(dto.stipend)) : existing.stipendAmount),
        totalSeats: dto.totalSeats !== undefined ? parseInt(String(dto.totalSeats), 10) : (dto.total_seats !== undefined ? parseInt(String(dto.total_seats), 10) : existing.totalSeats),
        availableSeats: dto.availableSeats !== undefined ? parseInt(String(dto.availableSeats), 10) : (dto.available_seats !== undefined ? parseInt(String(dto.available_seats), 10) : existing.availableSeats),
        startDate: dto.startDate ? new Date(dto.startDate) : (dto.start_date ? new Date(dto.start_date) : existing.startDate),
        endDate: dto.endDate ? new Date(dto.endDate) : (dto.end_date ? new Date(dto.end_date) : existing.endDate),
        milestonesJson,
        status: dto.status || existing.status
      }
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Internships',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Internship: ${updated.companyName} - ${updated.roleTitle}`,
      before: existing,
      after: updated,
      fields: ['companyName', 'roleTitle', 'stipendAmount', 'availableSeats', 'status'],
    });
    return updated;
  }

  async deleteInternship(tenantId: string, id: string) {
    const existing = await this.prisma.internshipPosting.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Internship posting not found.');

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

  async getInternshipApplications(tenantId: string, user?: any) {
    const role = String(user?.baseRole || user?.role || '').toUpperCase();
    const userId = user?.id || user?.userId || user?.sub;
    const where: any = { tenantId };
    if (role === 'FACULTY' && userId) {
      const staff = await this.prisma.staffProfile.findFirst({ where: { tenantId, userId }, select: { id: true } });
      if (!staff) return [];
      where.mentorStaffId = staff.id;
    }

    return this.prisma.internshipApplication.findMany({
      where,
      include: {
        posting: { include: { milestones: { orderBy: { order: 'asc' } } } },
        student: { select: { id: true, rollNumber: true, firstName: true, lastName: true, program: { select: { name: true } } } },
        mentor: { select: { id: true, firstName: true, lastName: true, designation: true } },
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
      orderBy: { createdAt: 'desc' },
    });
  }

  async updateInternshipApplication(
    tenantId: string,
    id: string,
    dto: { status?: string; mentorStaffId?: string | null; remarks?: string },
  ) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id, tenantId } });
    if (!app) throw new NotFoundException('Internship application not found.');

    if (dto.mentorStaffId) {
      const staff = await this.prisma.staffProfile.findFirst({
        where: { id: dto.mentorStaffId, tenantId },
        select: { id: true },
      });
      if (!staff) throw new BadRequestException('Selected mentor staff not found.');
    }

    return this.prisma.internshipApplication.update({
      where: { id },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.mentorStaffId !== undefined ? { mentorStaffId: dto.mentorStaffId || null } : {}),
        ...(dto.remarks !== undefined ? { remarks: dto.remarks } : {}),
      },
      include: {
        posting: true,
        student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
        mentor: { select: { id: true, firstName: true, lastName: true } },
      },
    });
  }

  async createInternshipMilestone(
    tenantId: string,
    postingId: string,
    user: any,
    dto: { title: string; description?: string; dueDate?: string; weight?: number; order?: number },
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
      },
    });
  }

  async getMyInternshipWorkspace(tenantId: string, studentId: string) {
    const activeApp = await this.prisma.internshipApplication.findFirst({
      where: {
        tenantId,
        studentId,
        status: { in: ['Selected', 'Accepted'] },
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

    if (!activeApp) {
      return { active: false, message: 'No active internship', application: null, milestones: [] };
    }

    const subByMilestone = new Map(activeApp.submissions.map((s) => [s.milestoneId, s]));
    const milestones = (activeApp.posting?.milestones || []).map((m) => ({
      ...m,
      submission: subByMilestone.get(m.id) || null,
    }));

    return {
      active: true,
      application: {
        id: activeApp.id,
        status: activeApp.status,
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
        status: { in: ['Selected', 'Accepted'] },
      },
    });
    if (!activeApp) {
      throw new ForbiddenException('No active (Selected or Accepted) internship found for this milestone.');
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
    dto: { score: number; feedback?: string },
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

    const score = Number(dto?.score);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new BadRequestException('Score must be between 0 and 100.');
    }

    return this.prisma.internshipMilestoneSubmission.update({
      where: { id: submissionId },
      data: {
        score,
        feedback: dto?.feedback || null,
        status: 'Reviewed',
        reviewedByStaffId: staff?.id || null,
        reviewedAt: new Date(),
      },
    });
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
    return {
      supervisorName: rec.supervisorName,
      expiresAt: rec.expiresAt,
      student: rec.application.student,
      posting: rec.application.posting,
      milestones: rec.application.posting.milestones,
      submissions: rec.application.submissions,
    };
  }

  async scoreMilestoneAsSupervisor(
    rawToken: string,
    submissionId: string,
    dto: { score: number; feedback?: string },
  ) {
    const rec = await this.verifySupervisorToken(rawToken);
    const sub = await this.prisma.internshipMilestoneSubmission.findFirst({
      where: { id: submissionId, applicationId: rec.applicationId, tenantId: rec.tenantId },
    });
    if (!sub) {
      throw new ForbiddenException('Submission does not belong to this supervisor token.');
    }
    const score = Number(dto?.score);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new BadRequestException('Score must be between 0 and 100.');
    }
    return this.prisma.internshipMilestoneSubmission.update({
      where: { id: submissionId },
      data: {
        score,
        feedback: dto?.feedback || null,
        status: 'Reviewed',
        reviewedBySupervisor: rec.supervisorName || rec.supervisorEmail || 'Industry Supervisor',
        reviewedAt: new Date(),
      },
    });
  }
}
