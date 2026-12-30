import { checkEmail, checkPhone, requireText } from '../../common/helpers/input-validation.helper';
import { Injectable, NotFoundException, BadRequestException,
  ForbiddenException, ConflictException, Optional } from '@nestjs/common';
import { canonicalAcademicYear } from '../../common/helpers/academic-year.helper';
import { PrismaService } from '../../prisma/prisma.service';
import { getActiveAcademicYear } from '../../common/helpers/attendance-calc.helper';
import { generateTenantInvoiceNumber } from '../../common/helpers/invoice-number.helper';
import { assertRollNumberFree, normaliseRollNumber } from '../../common/helpers/roll-number.helper';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { Role } from '@prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { assertStudentCapacity } from '../../common/subscription/subscription.policy';
import {
  ListQuery,
  parsePaging,
  isPagedRequest,
  pagedResult,
} from '../../common/helpers/paging.helper';
import { istDateRangeBounds } from '../../common/helpers/export.helper';

@Injectable()
export class AdmissionsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) { }

  // ================= D3: MANDATORY ADMISSION DOCUMENTS =================
  static readonly STANDARD_DOC_TYPES = [
    '10th Standard Marksheet',
    '12th / Diploma Certificate',
    'Transfer Certificate',
    'Caste / Quota Certificate',
    'Aadhaar / National ID Proof',
  ];
  // Used until the college saves its own list: the two marksheets every admission needs.
  static readonly DEFAULT_MANDATORY_DOCS = ['10th Standard Marksheet', '12th / Diploma Certificate'];

  async getMandatoryDocuments(tenantId: string) {
    const row = await this.prisma.platformSetting
      .findUnique({ where: { key: `${tenantId}:admission_mandatory_documents` } })
      .catch(() => null);
    const saved = Array.isArray((row?.value as any)?.documentTypes) ? (row?.value as any).documentTypes : null;
    return {
      documentTypes: (saved ?? AdmissionsService.DEFAULT_MANDATORY_DOCS) as string[],
      availableTypes: AdmissionsService.STANDARD_DOC_TYPES,
      isDefault: saved === null,
    };
  }

  async setMandatoryDocuments(tenantId: string, documentTypes: any, user?: any) {
    if (!Array.isArray(documentTypes)) throw new BadRequestException('documentTypes must be a list.');
    const clean = Array.from(new Set(documentTypes.map((d: any) => String(d || '').trim()).filter(Boolean)));
    const unknown = clean.filter((d) => !AdmissionsService.STANDARD_DOC_TYPES.includes(d));
    if (unknown.length) throw new BadRequestException(`Unknown document type: ${unknown.join(', ')}.`);
    const key = `${tenantId}:admission_mandatory_documents`;
    await this.prisma.platformSetting.upsert({
      where: { key },
      update: { value: { documentTypes: clean } as any },
      create: { key, value: { documentTypes: clean } as any },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Settings',
      action: 'UPDATE',
      recordId: key,
      recordLabel: `Mandatory admission documents: ${clean.join(', ') || 'none'}`,
      performedBy: user?.name || user?.email,
    });
    return { documentTypes: clean, availableTypes: AdmissionsService.STANDARD_DOC_TYPES, isDefault: false };
  }

  /** Mandatory document types not yet uploaded (with a file) or verified for this application. */
  async missingMandatoryDocuments(tenantId: string, applicationId: string): Promise<string[]> {
    const { documentTypes } = await this.getMandatoryDocuments(tenantId);
    if (documentTypes.length === 0) return [];
    const docs = await this.prisma.admissionDocument.findMany({
      where: { tenantId, applicationId },
      select: { documentType: true, status: true, fileId: true },
    });
    const ok = (d: { status: string; fileId: string | null }) =>
      d.status === 'Verified' || (Boolean(d.fileId) && !['Rejected', 'Action Required'].includes(d.status));
    return documentTypes.filter((t) => !docs.some((d) => d.documentType === t && ok(d)));
  }

  private nextNumberFromCodes(codes: string[], prefix: string, startAt: number, pad: number): string {
    let maxSeq = startAt - 1;
    for (const c of codes) {
      if (c && c.startsWith(prefix)) {
        const suffix = Number.parseInt(c.slice(prefix.length), 10);
        if (!Number.isNaN(suffix) && suffix > maxSeq) maxSeq = suffix;
      }
    }
    return `${prefix}${String(maxSeq + 1).padStart(pad, '0')}`;
  }

  private generateTemporaryPassword(): string {
    return `${crypto.randomBytes(6).toString('base64url')}A1!`;
  }

  private normalizeAcademicYear(val?: string | null): string {
    // "2026-27", "2026-2027" and "2026/27" are the same academic year.
    return canonicalAcademicYear(val);
  }

  private async resolveProgram(
    tenantId: string,
    programId?: string | null,
    programName?: string | null,
    options: { required?: boolean; allowUndecided?: boolean } = {},
  ) {
    if (programId) {
      const prog = await this.prisma.program.findFirst({ where: { id: programId, tenantId } });
      if (!prog) throw new BadRequestException('Selected program does not belong to this institution.');
      return prog;
    }

    const trimmedName = (programName || '').trim();
    const isUndecided = !trimmedName || trimmedName === '-- Undecided --' || trimmedName.toLowerCase() === 'undecided';

    if (isUndecided) {
      if (options.required) {
        throw new BadRequestException('A valid degree program must be selected.');
      }
      return null;
    }

    // Legacy name/code provided without programId: match strictly within tenantId or reject unmatched text
    const matched = await this.prisma.program.findFirst({
      where: {
        tenantId,
        OR: [
          { name: { equals: trimmedName, mode: 'insensitive' } },
          { code: { equals: trimmedName, mode: 'insensitive' } },
        ],
      },
    });
    if (!matched) {
      throw new BadRequestException(`Program "${trimmedName}" does not exist in this institution. Please select a valid program.`);
    }
    return matched;
  }

  private async resolveAdmissionAcademicYear(tenantId: string, cohortId?: string | null): Promise<string> {
    if (cohortId) {
      const cohort = await this.prisma.cohort.findFirst({
        where: { id: cohortId, tenantId },
        include: { academicYear: true },
      });
      if (!cohort) {
        throw new BadRequestException('Selected batch (cohort) does not belong to this institution.');
      }
      if (cohort.academicYear?.name) {
        return cohort.academicYear.name;
      }
    }

    // No batch chosen: the college's current academic year (the batch decides the intake year otherwise).
    const currentYear = await getActiveAcademicYear(this.prisma, tenantId, true);
    if (!currentYear) {
      throw new BadRequestException('No active academic year is configured for this institution. Set one up under Academics first.');
    }
    return currentYear.name;
  }

  private parseSemesterNum(semesterName?: string | null): number {
    const m = String(semesterName || '').match(/\d+/);
    const n = m ? parseInt(m[0], 10) : 1;
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }

  private pickAdmissionFeeStructure(matches: any[], academicYearName?: string | null, entrySemester = 1) {
    if (!matches || matches.length === 0) return null;
    const sorted = [...matches].sort(
      (a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime(),
    );
    const startYear = academicYearName ? String(academicYearName).match(/\d{4}/)?.[0] : null;
    const byBatch = startYear
      ? sorted.filter((fs) => {
        if (fs.batchLabel) return String(fs.batchLabel).startsWith(startYear);
        return !fs.name?.includes('Batch ') || fs.name.includes(`Batch ${startYear}`);
      })
      : sorted;
    const pool = byBatch;
    return pool.find((fs) => Number(fs.semester) === entrySemester) || null;
  }

  private async getUniqueActiveFeeStructure(
    tenantId: string,
    programId: string,
    programLabel: string,
    academicYearName: string,
    entrySemester = 1,
  ) {
    const activeStructures = await this.prisma.feeStructure.findMany({
      where: {
        tenantId,
        programId,
        status: { equals: 'ACTIVE', mode: 'insensitive' },
      },
      orderBy: { createdAt: 'desc' },
    });
    const normTarget = this.normalizeAcademicYear(academicYearName);
    const matches = activeStructures.filter(
      (fs) => this.normalizeAcademicYear(fs.academicYear) === normTarget,
    );

    if (matches.length === 0) {
      throw new BadRequestException(
        `No active fee structure found for "${programLabel}" in academic year "${academicYearName}". Configure one in Fees first.`,
      );
    }
    return this.pickAdmissionFeeStructure(matches, academicYearName, entrySemester)!;
  }

  // ================= LEADS CRM =================
  private buildLeadWhere(tenantId: string, query?: ListQuery) {
    const where: any = { tenantId };
    if (query?.status && query.status !== 'ALL') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    if (query?.programId && query.programId !== 'ALL') {
      where.programId = query.programId;
    }
    const dateBounds = istDateRangeBounds(query?.from, query?.to);
    if (dateBounds) {
      where.createdAt = dateBounds;
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { fullName: { contains: searchTerm, mode: 'insensitive' } },
        { phone: { contains: searchTerm, mode: 'insensitive' } },
        { email: { contains: searchTerm, mode: 'insensitive' } },
        { city: { contains: searchTerm, mode: 'insensitive' } },
        { programName: { contains: searchTerm, mode: 'insensitive' } },
      ];
    }
    return where;
  }

  async findAllLeads(tenantId: string, query?: ListQuery) {
    const where = this.buildLeadWhere(tenantId, query);
    const include = { program: { select: { id: true, name: true, code: true } } };

    if (!isPagedRequest(query)) {
      return this.prisma.lead.findMany({ where, orderBy: { createdAt: 'desc' }, include });
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['createdAt', 'fullName', 'status'],
      'createdAt:desc',
    );
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;

    const [items, total, statusGroups] = await Promise.all([
      this.prisma.lead.findMany({ where, skip, take, orderBy, include }),
      this.prisma.lead.count({ where }),
      wantCounts
        ? this.prisma.lead.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } })
        : Promise.resolve(null),
    ]);

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'new')] = row._count?._all ?? 0;
      }
    }

    return pagedResult(items, total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportLeads(tenantId: string, query?: ListQuery) {
    const where = this.buildLeadWhere(tenantId, query);
    return this.prisma.lead.findMany({
      where,
      take: 50_001,
      orderBy: { createdAt: 'desc' },
      include: { program: { select: { name: true } } },
    });
  }

  async createLead(tenantId: string, dto: any) {
    if (!dto.fullName || !dto.phone) {
      throw new BadRequestException('Full name and phone number are required.');
    }
    // M6: the server checks name length, phone and email (phone "abc" was accepted).
    dto.fullName = requireText(dto.fullName, 'Full name', 150);
    checkPhone(dto.phone, 'Phone number', true);
    if (dto.email) checkEmail(dto.email, 'Email');

    const rawProgramId = dto.programId || dto.program_id || null;
    const rawProgramName = dto.programName || dto.program_name || null;
    const matchedProg = await this.resolveProgram(tenantId, rawProgramId, rawProgramName, { allowUndecided: true });

    const created = await this.prisma.lead.create({
      data: {
        tenantId,
        fullName: dto.fullName || dto.full_name,
        phone: dto.phone,
        email: dto.email || null,
        city: dto.city || null,
        programId: matchedProg?.id || null,
        programName: matchedProg?.name || null,
        source: dto.source || 'Website',
        status: dto.status || 'New',
        assignedTo: dto.assignedTo && dto.assignedTo !== '-- Unassigned --' ? dto.assignedTo : (dto.assigned_name && dto.assigned_name !== '-- Unassigned --' ? dto.assigned_name : null),
        followUpDate: dto.followUpDate || dto.follow_up_date ? new Date(dto.followUpDate || dto.follow_up_date) : null,
        notes: dto.notes || null,
        stageHistoryJson: [{ status: dto.status || 'New', date: new Date().toISOString() }],
      },
      include: { program: { select: { id: true, name: true, code: true } } },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Leads',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Lead: ${created.fullName} (${created.phone})`,
    });
    return created;
  }

  async updateLead(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.lead.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Lead #${id} not found.`);
    }
    if (String(existing.status).toLowerCase() === 'converted') {
      throw new BadRequestException('Converted leads are locked and cannot be edited.');
    }
    if (dto.status !== undefined && String(dto.status).trim().toLowerCase() === 'converted') {
      throw new BadRequestException('Cannot manually mark a lead as Converted. Use the Convert to Application action.');
    }

    let nextProgramId = existing.programId;
    let nextProgramName = existing.programName;
    const rawProgramId = dto.programId !== undefined ? dto.programId : dto.program_id;
    const rawProgramName = dto.programName !== undefined ? dto.programName : dto.program_name;

    if (rawProgramId !== undefined || rawProgramName !== undefined) {
      const matchedProg = await this.resolveProgram(tenantId, rawProgramId || null, rawProgramName || null, { allowUndecided: true });
      nextProgramId = matchedProg?.id || null;
      nextProgramName = matchedProg?.name || null;
    }

    const prevHistory = Array.isArray((existing as any).stageHistoryJson) ? (existing as any).stageHistoryJson : [];
    const nextStatus = dto.status ?? existing.status;
    const nextHistory =
      dto.status && dto.status !== existing.status
        ? [...prevHistory, { status: dto.status, from: existing.status, date: new Date().toISOString(), ...(dto.changedBy ? { by: String(dto.changedBy) } : {}) }]
        : prevHistory;
    const rawAssigned = dto.assignedTo !== undefined ? dto.assignedTo : dto.assigned_name;
    const nextAssigned =
      rawAssigned !== undefined
        ? (rawAssigned && rawAssigned !== '-- Unassigned --' && rawAssigned !== 'Unassigned' ? rawAssigned : null)
        : existing.assignedTo;

    const updated = await this.prisma.lead.update({
      where: { id },
      data: {
        fullName: dto.fullName ?? dto.full_name ?? existing.fullName,
        phone: dto.phone ?? existing.phone,
        email: dto.email !== undefined ? (dto.email || null) : existing.email,
        city: dto.city !== undefined ? dto.city : existing.city,
        programId: nextProgramId,
        programName: nextProgramName,
        source: dto.source ?? existing.source,
        status: nextStatus,
        assignedTo: nextAssigned,
        followUpDate: dto.followUpDate !== undefined
          ? (dto.followUpDate ? new Date(dto.followUpDate) : null)
          : (dto.follow_up_date !== undefined ? (dto.follow_up_date ? new Date(dto.follow_up_date) : null) : existing.followUpDate),
        notes: dto.notes !== undefined ? dto.notes : existing.notes,
        stageHistoryJson: nextHistory,
      } as any,
      include: { program: { select: { id: true, name: true, code: true } } },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Leads',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Lead: ${updated.fullName}`,
      before: existing,
      after: updated,
      fields: ['fullName', 'phone', 'email', 'status', 'assignedTo', 'programId', 'programName'],
    });
    return updated;
  }

  async convertLeadToApplication(tenantId: string, id: string, dto?: any) {
    const activeNotice = await this.prisma.privacyNotice.findFirst({
      where: { tenantId, active: true },
      orderBy: { effectiveFrom: 'desc' },
    });
    const consentGiven = dto?.consentAccepted === true;
    if (activeNotice && !consentGiven) {
      throw new BadRequestException('Privacy notice consent is required before converting a lead to an application.');
    }

    const { lead, app } = await this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findFirst({ where: { id, tenantId } });
      if (!lead) throw new NotFoundException(`Lead #${id} not found.`);
      if (String(lead.status).toLowerCase() === 'converted') {
        throw new ConflictException(`Lead "${lead.fullName}" has already been converted to an application.`);
      }

      const prevHist = Array.isArray((lead as any).stageHistoryJson) ? (lead as any).stageHistoryJson : [];
      const claimed = await tx.lead.updateMany({
        where: { id: lead.id, tenantId, status: { not: 'Converted' } },
        data: {
          status: 'Converted',
          stageHistoryJson: [...prevHist, { status: 'Converted', date: new Date().toISOString() }],
        } as any,
      });
      if (claimed.count === 0) {
        throw new ConflictException(`Lead "${lead.fullName}" has already been converted to an application.`);
      }

      let programId = lead.programId;
      let programName = lead.programName;
      if (programId) {
        const prog = await tx.program.findFirst({ where: { id: programId, tenantId } });
        if (prog) programName = prog.name;
        else programId = null;
      } else if (programName && programName !== '-- Undecided --') {
        const prog = await tx.program.findFirst({
          where: {
            tenantId,
            OR: [
              { name: { equals: programName.trim(), mode: 'insensitive' } },
              { code: { equals: programName.trim(), mode: 'insensitive' } },
            ],
          },
        });
        if (prog) {
          programId = prog.id;
          programName = prog.name;
        }
      }

      const year = new Date().getFullYear();
      const prefix = `APP-${year}-`;
      const existingApps = await tx.application.findMany({
        where: { tenantId, applicationNumber: { startsWith: prefix } },
        select: { applicationNumber: true },
      });
      const appNum = this.nextNumberFromCodes(existingApps.map(a => a.applicationNumber), prefix, 1, 4);

      const admissionType = String(dto?.admissionType || dto?.admission_type || 'REGULAR').toUpperCase() === 'LATERAL_ENTRY'
        ? 'LATERAL_ENTRY'
        : 'REGULAR';
      const entrySemester = admissionType === 'LATERAL_ENTRY'
        ? Math.max(2, Math.min(8, Number(dto?.entrySemester ?? dto?.entry_semester ?? 3) || 3))
        : 1;

      const app = await tx.application.create({
        data: {
          tenantId,
          applicationNumber: appNum,
          fullName: lead.fullName,
          email: dto?.email?.trim() || lead.email || null,
          phone: lead.phone,
          programId,
          programName,
          admissionCategory: dto?.admissionCategory || 'General',
          admissionType,
          entrySemester,
          status: 'Submitted',
        },
        include: {
          program: { select: { id: true, name: true, code: true } },
        },
      });

      return { lead, app };
    });

    if (consentGiven) {
      let givenBy = String(dto?.givenBy || 'SELF').toUpperCase();
      if (dto?.dob) {
        const dobDt = new Date(dto.dob);
        if (!Number.isNaN(dobDt.getTime())) {
          const age = (Date.now() - dobDt.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
          if (age < 18) givenBy = 'GUARDIAN';
        }
      }
      await this.prisma.consentRecord.create({
        data: {
          tenantId,
          subjectType: 'APPLICANT',
          subjectId: app.id,
          noticeVersion: activeNotice?.version || '1.0',
          purposes: {
            academic: true,
            photos: Boolean(dto?.consentPurposes?.photos),
            marketing: Boolean(dto?.consentPurposes?.marketing),
          } as any,
          givenBy,
        },
      });
    }

    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Leads',
      action: 'APPROVE',
      recordId: id,
      recordLabel: `Lead "${lead.fullName}" converted to Application ${app.applicationNumber}`,
      fieldChanged: 'status',
      oldValue: lead.status,
      newValue: 'Converted',
    });

    return { lead: { ...lead, status: 'Converted' }, application: app };
  }

  async deleteLead(tenantId: string, id: string) {
    const existing = await this.prisma.lead.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Lead #${id} not found.`);
    }

    const deleted = await this.prisma.lead.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Leads',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Lead deleted: ${existing.fullName} (${existing.phone})`,
      oldValue: existing.fullName,
    });
    return deleted;
  }

  // ================= APPLICATIONS =================
  private buildApplicationWhere(tenantId: string, query?: ListQuery) {
    const where: any = { tenantId };
    if (query?.enrollmentTab === 'PENDING') {
      where.status = { in: ['Offer Issued', 'Accepted'] };
    } else if (query?.enrollmentTab === 'ENROLLED') {
      where.status = 'Enrolled';
    } else if (query?.status && query.status !== 'ALL') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    if (query?.programId && query.programId !== 'ALL') {
      where.programId = query.programId;
    }
    if (query?.departmentId && query.departmentId !== 'ALL') {
      where.program = { departmentId: query.departmentId };
    }
    if (query?.offeredOnly === 'true') {
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { offerLetterSent: true },
            { status: { in: ['Offer Issued', 'Accepted', 'Enrolled'] } },
          ],
        },
      ];
    }
    const dateBounds = istDateRangeBounds(query?.from, query?.to);
    if (dateBounds) {
      where.createdAt = dateBounds;
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { applicationNumber: { contains: searchTerm, mode: 'insensitive' } },
        { fullName: { contains: searchTerm, mode: 'insensitive' } },
        { email: { contains: searchTerm, mode: 'insensitive' } },
        { phone: { contains: searchTerm, mode: 'insensitive' } },
      ];
    }
    return where;
  }

  async findAllApplications(tenantId: string, query?: ListQuery) {
    const where = this.buildApplicationWhere(tenantId, query);
    const paged = isPagedRequest(query);
    const paging = paged
      ? parsePaging(query, ['createdAt', 'fullName', 'applicationNumber', 'status'], 'createdAt:desc')
      : null;
    const wantCounts = paged && query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;

    const [apps, total, statusGroups, feeStructures, currentYear, cohorts] = await Promise.all([
      this.prisma.application.findMany({
        where,
        ...(paging ? { skip: paging.skip, take: paging.take } : {}),
        orderBy: paging ? paging.orderBy : { createdAt: 'desc' },
        include: {
          program: {
            select: { id: true, name: true, code: true },
          },
          regulation: {
            select: { id: true, code: true, name: true },
          },
          tenant: {
            select: { id: true, name: true, code: true, domain: true },
          },
          payments: {
            select: { id: true, receiptNumber: true, amount: true, status: true, paymentMode: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
          },
        },
      }),
      paged ? this.prisma.application.count({ where }) : Promise.resolve(0),
      wantCounts
        ? this.prisma.application.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } })
        : Promise.resolve(null),
      this.prisma.feeStructure.findMany({
        where: { tenantId, status: { equals: 'ACTIVE', mode: 'insensitive' } },
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        include: { heads: true },
      }),
      this.prisma.academicYear.findFirst({
        where: { tenantId, status: { equals: 'active', mode: 'insensitive' } },
        orderBy: { startDate: 'desc' },
      }),
      this.prisma.cohort.findMany({
        where: { tenantId },
        include: { academicYear: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const normCurrentYear = currentYear ? this.normalizeAcademicYear(currentYear.name) : null;
    const feesByProgram = new Map<string, any[]>();
    for (const fs of feeStructures) {
      const list = feesByProgram.get(fs.programId) || [];
      list.push(fs);
      feesByProgram.set(fs.programId, list);
    }

    const enrolledEmails = apps
      .filter((a) => a.status === 'Enrolled' && a.email)
      .map((a) => String(a.email).toLowerCase());
    const enrolledPhones = apps
      .filter((a) => a.status === 'Enrolled' && a.phone)
      .map((a) => String(a.phone));
    const enrolledStudents = (enrolledEmails.length > 0 || enrolledPhones.length > 0)
      ? await this.prisma.studentProfile.findMany({
        where: {
          tenantId,
          OR: [
            ...(enrolledEmails.length > 0 ? [{ email: { in: enrolledEmails, mode: 'insensitive' as const } }] : []),
            ...(enrolledPhones.length > 0 ? [{ phone: { in: enrolledPhones } }] : []),
          ],
        },
        select: {
          email: true,
          phone: true,
          rollNumber: true,
          currentSemester: true,
          cohort: { select: { id: true, name: true } },
          section: { select: { id: true, name: true } },
        },
      })
      : [];
    const studentByEmail = new Map(
      enrolledStudents.filter((s) => s.email).map((s) => [s.email!.toLowerCase(), s]),
    );
    const studentByPhone = new Map(
      enrolledStudents.filter((s) => s.phone).map((s) => [s.phone!, s]),
    );

    const mappedApps = apps.map((app) => {
      const matchedStudent = app.status === 'Enrolled'
        ? (app.email ? studentByEmail.get(String(app.email).toLowerCase()) : undefined)
        || (app.phone ? studentByPhone.get(String(app.phone)) : undefined)
        : undefined;
      const completedPayments = (app.payments || []).filter((p) =>
        ['completed', 'paid', 'success'].includes(String(p.status || '').toLowerCase()),
      );
      const paidAmount = completedPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
      const feeAmount = app.offerFee !== null && app.offerFee !== undefined ? Number(app.offerFee) : null;
      const isLateral = String((app as any).admissionType || 'REGULAR').toUpperCase() === 'LATERAL_ENTRY';
      const appEntrySem = isLateral
        ? Math.max(2, Number((app as any).entrySemester || 3))
        : 1;
      const progCohorts = (cohorts || []).filter((c) => c.programId === app.programId && String(c.status || '').toLowerCase() !== 'completed');
      const matchedCohort = (app.regulationId
        ? progCohorts.find((c) => c.regulationId === app.regulationId && (!isLateral || this.parseSemesterNum(c.semesterName) === appEntrySem))
        || progCohorts.find((c) => c.regulationId === app.regulationId)
        : null)
        || (isLateral ? progCohorts.find((c) => this.parseSemesterNum(c.semesterName) === appEntrySem) : null)
        || progCohorts[0]
        || null;
      const batchYearName = matchedCohort?.academicYear?.name || currentYear?.name || null;
      const targetSem = isLateral ? appEntrySem : (matchedCohort ? this.parseSemesterNum(matchedCohort.semesterName) : 1);

      const allProgFees = app.programId ? (feesByProgram.get(app.programId) || []) : [];
      const currentYearFees = normCurrentYear
        ? allProgFees.filter((fs) => this.normalizeAcademicYear(fs.academicYear) === normCurrentYear)
        : allProgFees;
      const normBatchYear = batchYearName ? this.normalizeAcademicYear(batchYearName) : null;
      const batchYearFees = normBatchYear
        ? allProgFees.filter((fs) => this.normalizeAcademicYear(fs.academicYear) === normBatchYear)
        : [];
      const matchingProgramFees = currentYearFees.length > 0 ? currentYearFees : batchYearFees;
      const chosenFeeStruct = this.pickAdmissionFeeStructure(matchingProgramFees, batchYearName, targetSem);
      const programFeeStructureAmount = chosenFeeStruct ? Number(chosenFeeStruct.totalAmount) : null;
      const programFeeHeads = Array.isArray(chosenFeeStruct?.heads)
        ? chosenFeeStruct.heads.map((h: any) => ({ name: h.name, amount: Number(h.amount || 0) }))
        : [];
      const feeStructureIssue = !app.programId
        ? 'No program linked'
        : (!currentYear
          ? 'No active academic year configured'
          : (matchingProgramFees.length === 0
            ? `No active fee structure for ${currentYear.name}`
            : (!chosenFeeStruct
              ? `No fee set for ${matchedCohort?.name || batchYearName || currentYear.name} Semester ${targetSem} — add it in Fees → Fee Matrix.`
              : null)));
      const isPaid = completedPayments.length > 0 && feeAmount !== null && feeAmount > 0 && paidAmount >= feeAmount;

      return {
        ...app,
        feeAmount,
        offerFee: feeAmount,
        dueDate: app.offerDueDate || null,
        offerDueDate: app.offerDueDate || null,
        programFeeStructureAmount,
        programFeeHeads,
        currentAcademicYearName: currentYear?.name || null,
        feeStructureIssue,
        paidAmount,
        isPaid,
        latestReceipt: completedPayments[0]?.receiptNumber || null,
        feeStatus: isPaid ? 'Paid in Full' : (paidAmount > 0 ? 'Partial Payment' : (app.offerLetterSent ? 'Payment Pending' : 'Not Offered')),
        rollNumber: matchedStudent?.rollNumber || null,
        currentSemester: matchedStudent?.currentSemester || null,
        cohort: matchedStudent?.cohort || null,
        section: matchedStudent?.section || null,
      };
    });

    if (!paged || !paging) return mappedApps;

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'submitted')] = row._count?._all ?? 0;
      }
    }
    return pagedResult(mappedApps, total, paging.page, paging.pageSize, counts ? { counts } : undefined);
  }

  async exportApplications(tenantId: string, query?: ListQuery) {
    const where = this.buildApplicationWhere(tenantId, query);
    return this.prisma.application.findMany({
      where,
      take: 50_001,
      orderBy: { createdAt: 'desc' },
      include: {
        program: { select: { name: true } },
        regulation: { select: { code: true } },
      },
    });
  }

  async createApplication(tenantId: string, dto: any) {
    if (!dto.fullName || !dto.phone) {
      throw new BadRequestException('Full name and phone number are required.');
    }
    // M6: the server checks name length, phone and email (phone "abc" was accepted).
    dto.fullName = requireText(dto.fullName, 'Full name', 150);
    checkPhone(dto.phone, 'Phone number', true);
    if (dto.email) checkEmail(dto.email, 'Email');

    const rawProgramId = dto.programId || dto.program_id || null;
    const rawProgramName = dto.programName || dto.program_name || null;
    const matchedProg = await this.resolveProgram(tenantId, rawProgramId, rawProgramName, { required: true });

    const year = new Date().getFullYear();
    const prefix = `APP-${year}-`;
    const existingApps = await this.prisma.application.findMany({
      where: { tenantId, applicationNumber: { startsWith: prefix } },
      select: { applicationNumber: true },
    });
    const appNum = dto.applicationNumber || dto.adm_number || this.nextNumberFromCodes(existingApps.map(a => a.applicationNumber), prefix, 1, 4);

    const rawRegulationId = dto.regulationId || dto.regulation_id || null;
    let validRegulationId: string | null = null;
    if (rawRegulationId) {
      const reg = await this.prisma.regulation.findFirst({ where: { id: rawRegulationId, tenantId } });
      if (reg) validRegulationId = reg.id;
    }

    const admissionType = String(dto.admissionType || dto.admission_type || 'REGULAR').toUpperCase() === 'LATERAL_ENTRY'
      ? 'LATERAL_ENTRY'
      : 'REGULAR';
    const rawEntrySem = dto.entrySemester ?? dto.entry_semester;
    const entrySemester = admissionType === 'LATERAL_ENTRY'
      ? Math.max(2, parseInt(String(rawEntrySem || '3'), 10) || 3)
      : 1;

    const rawApaar = dto.apaarId ?? dto.apaar_id;
    const apaarId = rawApaar ? String(rawApaar).trim() : null;
    if (apaarId && !/^\d{12}$/.test(apaarId)) {
      throw new BadRequestException('APAAR / ABC ID must be exactly 12 digits.');
    }

    const activeNotice = await this.prisma.privacyNotice.findFirst({
      where: { tenantId, active: true },
      orderBy: { effectiveFrom: 'desc' },
    });
    const consentGiven = dto.consentAccepted === true;
    if (activeNotice && !consentGiven) {
      throw new BadRequestException('Privacy notice consent is required before submitting an application.');
    }

    const created = await this.prisma.application.create({
      data: {
        tenantId,
        applicationNumber: appNum,
        fullName: dto.fullName || dto.full_name,
        photoUrl: dto.photoUrl || dto.photo_url || null,
        email: dto.email?.trim() || null,
        phone: dto.phone,
        apaarId,
        programId: matchedProg!.id,
        programName: matchedProg!.name,
        regulationId: validRegulationId,
        admissionCategory: dto.admissionCategory || dto.admission_category || 'General',
        admissionType,
        entrySemester,
        qualification: dto.qualification || null,
        board: dto.board || null,
        passingYear: dto.passingYear || dto.passing_year ? parseInt(dto.passingYear || dto.passing_year, 10) : null,
        marks: dto.marks ? parseFloat(String(dto.marks).replace('%', '')) : null,
        status: 'Submitted',
      },
      include: { program: { select: { id: true, name: true, code: true } } },
    });

    if (consentGiven) {
      let givenBy = String(dto.givenBy || 'SELF').toUpperCase();
      if (dto.dob) {
        const dobDt = new Date(dto.dob);
        if (!Number.isNaN(dobDt.getTime())) {
          const age = (Date.now() - dobDt.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
          if (age < 18) givenBy = 'GUARDIAN';
        }
      }
      await this.prisma.consentRecord.create({
        data: {
          tenantId,
          subjectType: 'APPLICANT',
          subjectId: created.id,
          noticeVersion: activeNotice?.version || '1.0',
          purposes: {
            academic: true,
            photos: Boolean(dto.consentPurposes?.photos),
            marketing: Boolean(dto.consentPurposes?.marketing),
          } as any,
          givenBy,
        },
      });
    }
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Applications',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Application ${created.applicationNumber}: ${created.fullName}`,
    });
    return created;
  }

  async updateApplicationStatus(tenantId: string, id: string, status: string, user?: any, opts?: { overrideMissingDocuments?: boolean; overrideReason?: string }) {
    const existing = await this.prisma.application.findFirst({
      where: { id, tenantId },
      include: { payments: true },
    });
    if (!existing) {
      throw new NotFoundException(`Application #${id} not found.`);
    }

    const curr = existing.status;
    const allowedTransitions: Record<string, string[]> = {
      'submitted': ['Under Review', 'Approved', 'Rejected'],
      'Submitted': ['Under Review', 'Approved', 'Rejected'],
      'Under Review': ['Approved', 'Rejected'],
      'Approved': ['Under Review', 'Rejected'],
      'Offer Issued': ['Accepted', 'Approved', 'Rejected'],
      'Accepted': ['Approved', 'Rejected'],
      'Rejected': ['Under Review'],
      'Enrolled': [],
    };

    const allowedNext = allowedTransitions[curr] || [];
    if (!allowedNext.includes(status)) {
      throw new BadRequestException(
        `Invalid status transition from "${curr}" to "${status}". Use the dedicated workflow action.`,
      );
    }

    const completedPayments = (existing.payments || []).filter((p) =>
      ['completed', 'paid', 'success'].includes(String(p.status || '').toLowerCase()),
    );
    if (['Offer Issued', 'Accepted'].includes(curr) && ['Approved', 'Rejected'].includes(status) && completedPayments.length > 0) {
      throw new BadRequestException(
        `Cannot move application from "${curr}" to "${status}" because a completed fee payment (${completedPayments[0].receiptNumber}) already exists. Process a refund first.`,
      );
    }

    // D3: a fresh approval needs the mandatory documents, unless an admin approves anyway with a reason.
    let overrideNote: string | null = null;
    if (status === 'Approved' && ['submitted', 'Submitted', 'Under Review', 'Rejected'].includes(curr)) {
      const missing = await this.missingMandatoryDocuments(tenantId, id);
      if (missing.length > 0) {
        const role = String(user?.baseRole || user?.role || '').toUpperCase();
        const isAdmin = role === 'SUPER_ADMIN' || role === 'CAMPUS_ADMIN' || Boolean(user?.isOrgAdmin);
        const reason = String(opts?.overrideReason || '').trim();
        if (!opts?.overrideMissingDocuments) {
          throw new BadRequestException({
            message: `Mandatory documents missing: ${missing.join(', ')}. Upload or verify them before approving.`,
            error: 'MISSING_MANDATORY_DOCUMENTS',
            missingDocuments: missing,
            canOverride: isAdmin,
          });
        }
        if (!isAdmin) throw new ForbiddenException('Only a college admin can approve without the mandatory documents.');
        if (reason.length < 5) throw new BadRequestException('Give a reason (at least 5 characters) to approve without the mandatory documents.');
        overrideNote = `Approved without: ${missing.join(', ')}. Reason: ${reason.slice(0, 500)}`;
      }
    }

    const updateData: any = { status };
    // If reverting an unpaid offer back to Approved or Rejected, clear offer fields
    if (['Approved', 'Rejected'].includes(status) && ['Offer Issued', 'Accepted'].includes(curr)) {
      updateData.offerLetterSent = false;
      updateData.offerLetterUrl = null;
      updateData.offerFee = null;
      updateData.offerDueDate = null;
    }

    const updated = await this.prisma.application.update({
      where: { id },
      data: updateData,
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Applications',
      action: status.toLowerCase().includes('approv') ? 'APPROVE' : (status.toLowerCase().includes('reject') ? 'REJECT' : 'UPDATE'),
      recordId: id,
      recordLabel: `Application ${existing.applicationNumber}: ${existing.fullName}`,
      fieldChanged: 'status',
      oldValue: existing.status,
      newValue: status,
    });
    if (overrideNote) {
      await this.auditService?.log({
        tenantId,
        module: 'Admissions & CRM',
        subModule: 'Applications',
        action: 'APPROVE',
        recordId: id,
        recordLabel: `Application ${existing.applicationNumber}: ${existing.fullName} (approved without mandatory documents)`,
        fieldChanged: 'mandatoryDocumentsOverride',
        newValue: overrideNote,
        performedBy: user?.name || user?.email,
      });
    }
    return updated;
  }

  async updateApplication(tenantId: string, id: string, dto: any) {
    // M6: same checks for the fields being changed.
    if (dto.fullName !== undefined) dto.fullName = requireText(dto.fullName, 'Full name', 150);
    if (dto.phone !== undefined) checkPhone(dto.phone, 'Phone number', true);
    if (dto.email !== undefined && dto.email) checkEmail(dto.email, 'Email');
    const existing = await this.prisma.application.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Application #${id} not found.`);
    }
    if (dto.status !== undefined) {
      throw new BadRequestException('Application status cannot be changed through edit. Use dedicated review/approval/offer actions.');
    }

    const data: any = {};
    if (dto.fullName !== undefined || dto.full_name !== undefined) {
      data.fullName = (dto.fullName || dto.full_name || '').trim();
    }
    if (dto.email !== undefined) {
      data.email = dto.email ? dto.email.trim() : null;
    }
    if (dto.phone !== undefined) {
      data.phone = dto.phone;
    }
    if (dto.apaarId !== undefined || dto.apaar_id !== undefined) {
      const rawApaar = dto.apaarId !== undefined ? dto.apaarId : dto.apaar_id;
      const nextApaar = rawApaar ? String(rawApaar).trim() : null;
      if (nextApaar && !/^\d{12}$/.test(nextApaar)) {
        throw new BadRequestException('APAAR / ABC ID must be exactly 12 digits.');
      }
      data.apaarId = nextApaar;
    }
    if (dto.programId !== undefined || dto.program_id !== undefined || dto.programName !== undefined || dto.program_name !== undefined) {
      const rawPid = dto.programId !== undefined ? dto.programId : dto.program_id;
      const rawPname = dto.programName !== undefined ? dto.programName : dto.program_name;
      const matchedProg = await this.resolveProgram(tenantId, rawPid || null, rawPname || null, { required: true });
      data.programId = matchedProg!.id;
      data.programName = matchedProg!.name;
    }
    if (dto.qualification !== undefined) data.qualification = dto.qualification;
    if (dto.regulationId !== undefined || dto.regulation_id !== undefined) {
      const rawRegId = dto.regulationId !== undefined ? dto.regulationId : dto.regulation_id;
      if (!rawRegId) {
        data.regulationId = null;
      } else {
        const reg = await this.prisma.regulation.findFirst({ where: { id: rawRegId, tenantId } });
        if (reg) data.regulationId = reg.id;
      }
    }
    if (dto.photoUrl !== undefined || dto.photo_url !== undefined) {
      data.photoUrl = (dto.photoUrl !== undefined ? dto.photoUrl : dto.photo_url) || null;
    }
    if (dto.board !== undefined) data.board = dto.board;
    if (dto.passingYear !== undefined || dto.passing_year !== undefined) {
      const yr = dto.passingYear || dto.passing_year;
      data.passingYear = yr ? parseInt(yr, 10) : null;
    }
    if (dto.marks !== undefined) {
      data.marks = dto.marks ? parseFloat(String(dto.marks).replace('%', '')) : null;
    }
    if (dto.admissionCategory || dto.admission_category) {
      data.admissionCategory = dto.admissionCategory || dto.admission_category;
    }
    if (dto.admissionType !== undefined || dto.admission_type !== undefined || dto.entrySemester !== undefined || dto.entry_semester !== undefined) {
      if (['Offer Issued', 'Accepted', 'Enrolled'].includes(existing.status) || existing.offerLetterSent) {
        throw new BadRequestException('Admission type and entry semester cannot be changed after an offer has been issued.');
      }
      const nextType = String(
        dto.admissionType ?? dto.admission_type ?? existing.admissionType ?? 'REGULAR',
      ).toUpperCase() === 'LATERAL_ENTRY' ? 'LATERAL_ENTRY' : 'REGULAR';
      data.admissionType = nextType;
      data.entrySemester = nextType === 'LATERAL_ENTRY'
        ? Math.max(2, Math.min(8, Number(dto.entrySemester ?? dto.entry_semester ?? existing.entrySemester ?? 3) || 3))
        : 1;
    }

    const updated = await this.prisma.application.update({
      where: { id },
      data,
      include: { program: { select: { id: true, name: true, code: true } } },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Applications',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Application ${existing.applicationNumber}: Details updated (${existing.fullName})`,
    });

    return updated;
  }

  async issueOfferLetter(tenantId: string, id: string, dto?: any) {
    const existing = await this.prisma.application.findFirst({
      where: { id, tenantId },
      include: { tenant: true, program: true },
    });
    if (!existing) {
      throw new NotFoundException(`Application #${id} not found.`);
    }
    if (existing.status !== 'Approved') {
      throw new BadRequestException(
        `Offer letter can only be issued for Approved applications (current status: "${existing.status}"). Verify and approve the application first.`,
      );
    }
    if (!existing.programId || !existing.program) {
      throw new BadRequestException('Cannot issue offer letter: applicant is not linked to a valid degree program.');
    }

    const isLateral = String((existing as any).admissionType || 'REGULAR').toUpperCase() === 'LATERAL_ENTRY';
    const appEntrySem = isLateral ? Math.max(2, Number((existing as any).entrySemester || 3)) : 1;

    let cohort: any = null;
    if (dto?.cohortId) {
      cohort = await this.prisma.cohort.findFirst({
        where: { id: dto.cohortId, tenantId },
        include: { academicYear: true },
      });
      if (!cohort) {
        throw new BadRequestException('Selected batch (cohort) does not belong to this institution.');
      }
    } else {
      const progCohorts = await this.prisma.cohort.findMany({
        where: { tenantId, programId: existing.programId, status: { not: 'Completed' } },
        include: { academicYear: true },
        orderBy: { createdAt: 'desc' },
      });
      cohort = ((existing as any).regulationId
        ? progCohorts.find((c) => c.regulationId === (existing as any).regulationId && (!isLateral || this.parseSemesterNum(c.semesterName) === appEntrySem))
        || progCohorts.find((c) => c.regulationId === (existing as any).regulationId)
        : null)
        || (isLateral ? progCohorts.find((c) => this.parseSemesterNum(c.semesterName) === appEntrySem) : null)
        || progCohorts[0]
        || null;
    }

    const currentYearName = await this.resolveAdmissionAcademicYear(tenantId, null);
    const batchYearName = cohort?.academicYear?.name || currentYearName;
    const targetSem = isLateral ? appEntrySem : (cohort ? this.parseSemesterNum(cohort.semesterName) : 1);

    const activeStructures = await this.prisma.feeStructure.findMany({
      where: {
        tenantId,
        programId: existing.programId,
        status: { equals: 'ACTIVE', mode: 'insensitive' },
      },
      orderBy: { createdAt: 'desc' },
    });
    const normCurrent = this.normalizeAcademicYear(currentYearName);
    const normBatch = this.normalizeAcademicYear(batchYearName);
    const currentMatches = activeStructures.filter((fs) => this.normalizeAcademicYear(fs.academicYear) === normCurrent);
    const batchMatches = activeStructures.filter((fs) => this.normalizeAcademicYear(fs.academicYear) === normBatch);
    const pool = currentMatches.length > 0 ? currentMatches : batchMatches;
    if (pool.length === 0) {
      throw new BadRequestException(
        `No active fee structure found for "${existing.program.name || existing.programName || existing.programId}" in academic year "${currentYearName}". Configure one in Fees first.`,
      );
    }
    const feeStructure = this.pickAdmissionFeeStructure(pool, batchYearName, targetSem);
    if (!feeStructure) {
      throw new BadRequestException(
        `No fee set for ${cohort?.name || batchYearName} Semester ${targetSem} — add it in Fees → Fee Matrix.`,
      );
    }
    const academicYearName = batchYearName;

    const fee = Number(feeStructure.totalAmount);
    const due = dto?.dueDate || new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0];
    const offerUrl = `/api/v1/admissions/offers/${existing.applicationNumber}.pdf`;

    const updated = await this.prisma.application.update({
      where: { id },
      data: {
        status: 'Offer Issued',
        offerLetterSent: true,
        offerLetterUrl: offerUrl,
        offerFee: fee,
        offerDueDate: due,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Offer Letters',
      action: 'APPROVE',
      recordId: id,
      recordLabel: `Offer letter issued: ${existing.applicationNumber} (${existing.fullName}) — Academic Year ${academicYearName} — Fee ₹${Number(fee || 0).toLocaleString('en-IN')}`,
      fieldChanged: 'status',
      oldValue: existing.status,
      newValue: 'Offer Issued',
    });
    return updated;
  }

  async deleteApplication(tenantId: string, id: string) {
    const existing = await this.prisma.application.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException(`Application #${id} not found.`);
    }
    const deleted = await this.prisma.application.delete({
      where: { id },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Applications',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Application deleted: ${existing.applicationNumber} (${existing.fullName})`,
      oldValue: existing.applicationNumber,
    });
    return deleted;
  }

  async enrollApplication(tenantId: string, id: string, dto?: any) {
    const app = await this.prisma.application.findFirst({
      where: { id, tenantId },
      include: { program: true, payments: true },
    });
    if (!app) {
      throw new NotFoundException(`Application #${id} not found.`);
    }
    if (app.status === 'Enrolled') {
      throw new ConflictException(`Candidate ${app.fullName} (${app.applicationNumber}) is already enrolled.`);
    }
    if (!app.programId || !app.program) {
      throw new BadRequestException('Cannot enroll: candidate does not have a valid degree program linked.');
    }
    if (!app.offerLetterSent || !['Offer Issued', 'Accepted'].includes(app.status)) {
      throw new BadRequestException(
        `Cannot enroll candidate in status "${app.status}". Application must be approved and have an issued offer letter first.`,
      );
    }

    const completedPayments = (app.payments || []).filter((p) =>
      ['completed', 'paid', 'success'].includes(String(p.status || '').toLowerCase()),
    );
    const totalPaid = completedPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const requiredFee = app.offerFee !== null && app.offerFee !== undefined ? Number(app.offerFee) : 0;
    if (requiredFee <= 0) {
      throw new BadRequestException(
        'Cannot enroll: this application has no valid offer fee recorded. Revert and re-issue the offer using an active Fee Structure.',
      );
    }
    if (completedPayments.length === 0 || totalPaid <= 0) {
      throw new BadRequestException(
        `Cannot enroll: at least a partial admission fee payment (out of ₹${requiredFee.toLocaleString('en-IN')}) must be recorded first.`,
      );
    }

    if (!dto?.cohortId || !dto?.sectionId) {
      throw new BadRequestException('Target Cohort (Batch) and Class Section are required for enrollment.');
    }
    const cohort = await this.prisma.cohort.findFirst({
      where: { id: dto.cohortId, tenantId },
      include: { academicYear: { select: { name: true } } },
    });
    if (!cohort) {
      throw new BadRequestException('Selected cohort does not belong to this institution.');
    }
    if (cohort.programId !== app.programId) {
      throw new BadRequestException('Selected cohort belongs to a different degree program than the candidate application.');
    }
    const section = await this.prisma.section.findFirst({ where: { id: dto.sectionId, tenantId } });
    if (!section || section.cohortId !== cohort.id) {
      throw new BadRequestException('Selected class section does not belong to the chosen cohort in this institution.');
    }

    const studentEmail = (dto?.email || app.email || '').trim();
    if (!studentEmail) {
      throw new BadRequestException('A valid email address is required to create the student portal account.');
    }

    const tempPassword = (dto?.password && String(dto.password).trim()) || crypto.randomBytes(6).toString('base64url');
    const passwordHash = await bcrypt.hash(tempPassword, 10);

    const parentName = String(dto?.parentName || (app as any).parentName || '').trim();
    const parentPhone = String(dto?.parentPhone || (app as any).parentPhone || '').trim();
    const parentEmail = String(dto?.parentEmail || (app as any).parentEmail || '').trim();
    const parentTempPwd = parentEmail ? crypto.randomBytes(6).toString('base64url') : null;
    const parentPasswordHash = parentTempPwd ? await bcrypt.hash(parentTempPwd, 10) : null;

    const { student, rollNumber, parentCredentials } = await this.prisma.$transaction(async (tx) => {
      // 1. First atomic step: claim the application transition so concurrent double-clicks cannot both enroll
      const claimedApp = await tx.application.updateMany({
        where: {
          id,
          tenantId,
          offerLetterSent: true,
          status: { in: ['Offer Issued', 'Accepted'] },
        },
        data: {
          status: 'Enrolled',
          email: app.email || studentEmail,
        },
      });
      if (claimedApp.count !== 1) {
        throw new ConflictException(`Candidate ${app.fullName} (${app.applicationNumber}) is already enrolled or not eligible.`);
      }

      // 2. Second atomic step: claim one open seat in the section in a single guarded SQL statement
      const seatClaimed = await tx.$executeRaw`
        UPDATE "sections"
        SET "currentEnrolled" = "currentEnrolled" + 1
        WHERE "id" = ${section.id}::uuid
          AND "tenantId" = ${tenantId}::uuid
          AND "cohortId" = ${cohort.id}::uuid
          AND "currentEnrolled" < "maxStudents"
      `;
      if (Number(seatClaimed) !== 1) {
        throw new BadRequestException(`Section "${section.name}" is already at full capacity (${section.maxStudents} seats).`);
      }

      // 3. Check subscription plan capacity
      await assertStudentCapacity(tx as any, tenantId, 1);

      const rawRoll = normaliseRollNumber(dto?.rollNumber || '');
      if (!rawRoll) {
        throw new BadRequestException('Roll number is required.');
      }
      const rollNumber = await assertRollNumberFree(tx, tenantId, rawRoll);

      const existingEmailUser = await tx.user.findFirst({
        where: { tenantId, OR: [{ email: { equals: studentEmail, mode: 'insensitive' } }, { rollNumber }] },
      });
      if (existingEmailUser) {
        throw new ConflictException(`An account with email "${studentEmail}" or roll number "${rollNumber}" already exists.`);
      }

      const parts = (app.fullName || '').trim().split(/\s+/);
      const firstName = parts[0] || 'Student';
      const lastName = parts.slice(1).join(' ') || null;

      const admissionType = String((app as any).admissionType || 'REGULAR').toUpperCase();
      const entrySem = admissionType === 'LATERAL_ENTRY' ? Math.max(2, Number((app as any).entrySemester || 3)) : 1;
      const cohortSem = this.parseSemesterNum(cohort.semesterName);
      if (admissionType === 'LATERAL_ENTRY' && cohortSem !== entrySem) {
        throw new BadRequestException(
          `${cohort.name} is in Semester ${cohortSem}; this lateral-entry student joins Semester ${entrySem}. Pick a batch in Semester ${entrySem}.`,
        );
      }

      const authUser = await tx.user.create({
        data: {
          tenantId,
          role: Role.STUDENT,
          name: app.fullName || `${firstName} ${lastName || ''}`.trim(),
          email: studentEmail,
          passwordHash,
          mustChangePassword: true,
          phone: app.phone,
          rollNumber,
          program: app.program?.name || app.programName || null,
          section: section.name,
          semester: String(cohortSem),
          status: 'active',
        },
      });

      const student = await tx.studentProfile.create({
        data: {
          tenantId,
          userId: authUser.id,
          rollNumber,
          firstName,
          lastName,
          photoUrl: (app as any).photoUrl || null,
          email: studentEmail,
          phone: app.phone,
          apaarId: (app as any).apaarId || null,
          gender: dto?.gender ? String(dto.gender).trim() : null,
          dob: dto?.dob ? new Date(dto.dob) : null,
          parentName: parentName || null,
          parentPhone: parentPhone || null,
          parentEmail: parentEmail || null,
          programId: app.programId,
          cohortId: cohort.id,
          sectionId: section.id,
          currentSemester: cohortSem,
          admissionType,
          entrySemester: entrySem,
          status: 'Active',
        } as any,
        include: {
          program: true,
          cohort: { include: { regulation: true } },
          section: true,
        },
      });

      const currentActiveAy = await getActiveAcademicYear(tx as any, tenantId, true);
      const activeAyForHist = (admissionType === 'LATERAL_ENTRY' || cohortSem > 1)
        ? (currentActiveAy?.name || `${new Date().getUTCFullYear()}-${new Date().getUTCFullYear() + 1}`)
        : (cohort.academicYear?.name || currentActiveAy?.name || `${new Date().getUTCFullYear()}-${new Date().getUTCFullYear() + 1}`);

      await (tx as any).studentSemesterHistory.create({
        data: {
          tenantId,
          studentId: student.id,
          cohortId: cohort.id,
          cohortName: cohort.name,
          semester: cohortSem,
          academicYear: activeAyForHist,
          regulationId: cohort.regulationId || null,
          regulationCode: (student as any).cohort?.regulation?.code || null,
          result: admissionType === 'LATERAL_ENTRY' ? 'Lateral entry' : 'Enrolled',
          reason: admissionType === 'LATERAL_ENTRY' ? `Lateral entry into Semester ${cohortSem}` : `Enrolled into ${cohort.name} (Semester ${cohortSem})`,
          doneBy: 'Admissions Desk',
        },
      });

      const completedPayments = (app.payments || []).filter((p: any) =>
        ['completed', 'paid', 'success'].includes(String(p.status || '').toLowerCase()),
      );
      const totalPaidAmt = completedPayments.reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);
      const totalOfferAmt = Number(app.offerFee || totalPaidAmt || 0);
      if (totalOfferAmt > 0 || totalPaidAmt > 0) {
        const invNum = await generateTenantInvoiceNumber(tx, tenantId);
        const invoiceAy = activeAyForHist;
        const balance = Math.max(0, totalOfferAmt - totalPaidAmt);
        const invStatus = balance <= 0 ? 'PAID' : (totalPaidAmt > 0 ? 'PARTIAL' : 'PENDING');
        const createdInvoice = await tx.studentInvoice.create({
          data: {
            tenantId,
            studentId: student.id,
            invoiceNumber: invNum,
            title: `Admission & Semester ${cohortSem} Fee Package (${app.program?.code || app.programName || 'Program'})`,
            academicYear: invoiceAy,
            semester: String(cohortSem),
            totalAmount: Math.max(totalOfferAmt, totalPaidAmt),
            paidAmount: totalPaidAmt,
            balanceAmount: balance,
            dueDate: new Date(),
            status: invStatus,
          },
        });
        for (const p of completedPayments) {
          const rcpt = p.receiptNumber || `RCP-${new Date().getUTCFullYear()}-${Date.now().toString().slice(-4)}`;
          await tx.feePayment.create({
            data: {
              tenantId,
              invoiceId: createdInvoice.id,
              amountPaid: Number(p.amount || 0),
              paymentMode: p.paymentMode || 'Cash',
              transactionRef: p.gatewayReference || null,
              receiptNumber: rcpt,
              paidAt: p.createdAt || new Date(),
            },
          });
          await tx.daybookEntry.create({
            data: {
              tenantId,
              entryType: 'INCOME',
              category: 'Admission & Tuition Fee Collection',
              amount: Number(p.amount || 0),
              paymentMode: p.paymentMode || 'Cash',
              description: `Admission Fee Receipt ${rcpt} for ${app.fullName} (${rollNumber})`,
            },
          });
          await tx.financialTransaction.create({
            data: {
              tenantId,
              voucherNumber: `VCH-${rcpt}`,
              voucherType: 'Receipt',
              transactionType: 'Credit',
              amount: Number(p.amount || 0),
              partyName: `${app.fullName} (${rollNumber})`,
              referenceNo: rcpt,
              description: `Admission & Semester 1 Fee Collection (${invNum}) via ${p.paymentMode || 'Cash'}`,
              status: 'POSTED',
            },
          });
        }
      }

      let createdParentCredentials: { email: string; temporaryPassword: string } | null = null;
      if (parentEmail && parentPasswordHash && parentTempPwd) {
        let parentUser = await tx.user.findFirst({
          where: { tenantId, email: { equals: parentEmail, mode: 'insensitive' } },
        });
        if (!parentUser) {
          parentUser = await tx.user.create({
            data: {
              tenantId,
              role: Role.PARENT,
              name: parentName || `Parent of ${app.fullName}`,
              email: parentEmail,
              passwordHash: parentPasswordHash,
              mustChangePassword: true,
              phone: parentPhone || null,
              status: 'active',
            },
          });
          createdParentCredentials = { email: parentEmail, temporaryPassword: parentTempPwd };
        }
        const existingParentProfile = await tx.parentProfile.findFirst({
          where: { tenantId, studentId: student.id, userId: parentUser.id },
        });
        if (!existingParentProfile) {
          await tx.parentProfile.create({
            data: {
              tenantId,
              userId: parentUser.id,
              studentId: student.id,
              fatherName: parentName || `Parent of ${app.fullName}`,
              phone: parentPhone || app.phone || '',
              email: parentEmail,
              relationship: 'Parent',
            },
          });
        }
      }

      return { student, rollNumber, parentCredentials: createdParentCredentials };
    });

    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Enrollment',
      action: 'CREATE',
      recordId: student.id,
      recordLabel: `Enrolled ${app.fullName} (${app.applicationNumber}) → Roll No ${rollNumber}`,
      fieldChanged: 'status',
      oldValue: app.status,
      newValue: 'Enrolled',
    });

    return {
      success: true,
      student,
      rollNumber,
      email: studentEmail,
      temporaryPassword: tempPassword,
      mustChangePassword: true,
      ...(parentCredentials ? { parentCredentials } : {}),
      message: `Enrolled ${app.fullName} as Roll No. ${rollNumber}`,
    };
  }

  async getDashboardStats(tenantId: string, cohortId?: string) {
    const [totalLeads, totalApplications, totalEnrolledAll, offersIssued, verifiedCount, cohorts, programs, offeredByProgram, totalPaymentsAggregate] = await Promise.all([
      this.prisma.lead.count({ where: { tenantId } }),
      this.prisma.application.count({ where: { tenantId } }),
      this.prisma.studentProfile.count({ where: { tenantId } }),
      this.prisma.application.count({ where: { tenantId, offerLetterSent: true } }),
      this.prisma.application.count({ where: { tenantId, status: { in: ['Approved', 'Offer Issued', 'Accepted', 'Enrolled'] } } }),
      this.prisma.cohort.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        include: {
          program: { select: { id: true, name: true, code: true } },
          academicYear: { select: { id: true, name: true } },
          sections: true,
          _count: {
            select: {
              studentProfiles: true,
            },
          },
        },
      }),
      this.prisma.program.findMany({
        where: { tenantId },
        include: {
          _count: {
            select: {
              applications: true,
            },
          },
        },
      }),
      this.prisma.application.groupBy({
        by: ['programId'],
        where: { tenantId, offerLetterSent: true, programId: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.admissionPayment.aggregate({
        where: { tenantId },
        _sum: { amount: true },
      }),
    ]);

    const appliedCountMap = new Map<string, number>();
    for (const p of programs as any[]) {
      appliedCountMap.set(p.id, p._count?.applications || 0);
    }

    const offeredCountMap = new Map<string, number>();
    for (const row of offeredByProgram) {
      if (row.programId) offeredCountMap.set(row.programId, row._count._all);
    }

    const allCohortIntake = (cohorts as any[]).map((c: any) => {
      const intake = (c.sections || []).reduce((sum: number, s: any) => sum + (s.maxStudents || s.capacity || 0), 0);
      const enrolled = c._count?.studentProfiles || 0;
      const applied = c.programId ? (appliedCountMap.get(c.programId) || 0) : 0;
      const offered = c.programId ? (offeredCountMap.get(c.programId) || 0) : 0;
      const fillRate = intake > 0 ? parseFloat(((enrolled / intake) * 100).toFixed(1)) : 0;
      return {
        id: c.id,
        cohortId: c.id,
        cohortName: c.name,
        academicYear: c.academicYear?.name || '',
        programId: c.programId,
        program: c.program?.name || 'Program',
        code: c.program?.code || '',
        intake,
        applied,
        enrolled,
        offered,
        fillRate,
        status: intake === 0 ? 'No Sections' : (fillRate >= 80 ? 'Near Full' : 'Open Round'),
      };
    });

    const visibleIntake = cohortId
      ? allCohortIntake.filter((c) => c.id === cohortId)
      : allCohortIntake;

    const totalIntake = visibleIntake.reduce((sum: number, c: any) => sum + c.intake, 0);
    const totalEnrolledScoped = visibleIntake.reduce((sum: number, c: any) => sum + c.enrolled, 0);
    const totalCollected = Number(totalPaymentsAggregate._sum?.amount || 0);

    return {
      totalLeads,
      totalApplications,
      totalEnrolled: cohortId ? totalEnrolledScoped : totalEnrolledAll,
      offersIssued,
      verifiedCount,
      tuitionRealized: totalCollected,
      seatOccupancy: totalIntake > 0 ? Math.round((totalEnrolledScoped / totalIntake) * 100) : 0,
      activeCohortsCount: cohorts.length,
      cohorts: (cohorts as any[]).map((c) => ({
        id: c.id,
        name: c.name,
        programName: c.program?.name || '',
        academicYear: c.academicYear?.name || '',
      })),
      programIntake: visibleIntake,
    };
  }

  // ================= DOCUMENT VERIFICATION =================
  async getDocuments(tenantId: string, query?: ListQuery) {
    const where: any = { tenantId };
    if (query?.programId && query.programId !== 'ALL') {
      where.programId = query.programId;
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { applicationNumber: { contains: searchTerm, mode: 'insensitive' } },
        { fullName: { contains: searchTerm, mode: 'insensitive' } },
        { email: { contains: searchTerm, mode: 'insensitive' } },
        { phone: { contains: searchTerm, mode: 'insensitive' } },
        { programName: { contains: searchTerm, mode: 'insensitive' } },
      ];
    }

    const apps = await this.prisma.application.findMany({
      where,
      include: {
        program: true,
        documents: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const standardDocTypes = [
      '10th Standard Marksheet',
      '12th / Diploma Certificate',
      'Transfer Certificate',
      'Caste / Quota Certificate',
      'Aadhaar / National ID Proof',
    ];

    const mapped = apps.map((app) => {
      const allDocs = app.documents || [];
      const verifiedDocs = allDocs.filter((d) => d.status === 'Verified');
      const pendingDocs = standardDocTypes.filter(
        (type) => !allDocs.some((d) => d.documentType === type && d.status === 'Verified'),
      );

      const isAppApproved = ['Approved', 'Offer Issued', 'Accepted', 'Enrolled'].includes(app.status);
      let status = 'Not uploaded';
      if (allDocs.length === 0) {
        status = 'Not uploaded';
      } else if (allDocs.some((d) => d.status === 'Action Required' || d.status === 'Rejected')) {
        status = 'Action Required';
      } else if (verifiedDocs.length >= standardDocTypes.length || isAppApproved) {
        status = 'Verified';
      } else {
        status = 'Under Review';
      }

      const verifiedCount = allDocs.length === 0
        ? 0
        : (isAppApproved ? allDocs.length : verifiedDocs.length);

      return {
        id: app.id,
        applicationId: app.id,
        adm_number: app.applicationNumber,
        full_name: app.fullName,
        email: app.email,
        phone: app.phone,
        program: app.program?.name || app.programName || 'Degree Program',
        category: app.admissionCategory || 'General',
        required_count: standardDocTypes.length,
        uploaded_count: allDocs.length,
        verified_count: verifiedCount,
        applicationStatus: app.status,
        pending_docs: allDocs.length === 0
          ? ['Not uploaded']
          : (isAppApproved ? [] : pendingDocs),
        status,
        submitted_date: app.createdAt.toISOString().split('T')[0],
        documents: app.documents,
      };
    });

    const counts: Record<string, number> = {};
    for (const row of mapped) {
      counts[row.status] = (counts[row.status] || 0) + 1;
    }

    const filtered = (query?.status && query.status !== 'ALL')
      ? mapped.filter((r) => r.status === query.status)
      : mapped;

    if (!isPagedRequest(query)) return filtered;

    const { page, pageSize, skip, take } = parsePaging(query, ['createdAt'], 'createdAt:desc');
    return pagedResult(
      filtered.slice(skip, skip + take),
      filtered.length,
      page,
      pageSize,
      query?.withCounts === 'status' ? { counts } : undefined,
    );
  }

  async uploadDocument(
    tenantId: string,
    applicationId: string,
    dto: { documentType: string; documentName?: string; fileId?: string; remarks?: string; status?: string },
  ) {
    const app = await this.prisma.application.findFirst({
      where: { id: applicationId, tenantId },
    });
    if (!app) {
      throw new NotFoundException(`Application #${applicationId} not found.`);
    }

    const existingDoc = await this.prisma.admissionDocument.findFirst({
      where: { tenantId, applicationId, documentType: dto.documentType },
    });

    if (existingDoc) {
      const updated = await this.prisma.admissionDocument.update({
        where: { id: existingDoc.id },
        data: {
          documentName: dto.documentName || existingDoc.documentName,
          fileId: dto.fileId !== undefined ? (dto.fileId || null) : (existingDoc as any).fileId,
          status: dto.status || 'Under Review',
          remarks: dto.remarks || null,
        } as any,
      });
      await this.auditService?.log({
        tenantId,
        module: 'Admissions & CRM',
        subModule: 'Document Verification',
        action: 'UPDATE',
        recordId: updated.id,
        recordLabel: `Document updated for ${app.applicationNumber}: ${dto.documentType}`,
        fieldChanged: 'status',
        oldValue: existingDoc.status,
        newValue: updated.status,
      });
      return updated;
    }

    const created = await this.prisma.admissionDocument.create({
      data: {
        tenantId,
        applicationId,
        documentType: dto.documentType,
        documentName: dto.documentName || `${dto.documentType.replace(/\s+/g, '_')}.pdf`,
        fileId: dto.fileId || null,
        status: dto.status || 'Under Review',
        remarks: dto.remarks || null,
      } as any,
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Document Verification',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Document uploaded for ${app.applicationNumber}: ${dto.documentType}`,
    });
    return created;
  }

  async updateDocumentVerification(
    tenantId: string,
    applicationId: string,
    dto: { status: string; documentType?: string; remarks?: string; verifiedBy?: string },
  ) {
    const app = await this.prisma.application.findFirst({
      where: { id: applicationId, tenantId },
    });
    if (!app) {
      throw new NotFoundException(`Application #${applicationId} not found.`);
    }

    if (dto.documentType) {
      const existingDoc = await this.prisma.admissionDocument.findFirst({
        where: { tenantId, applicationId, documentType: dto.documentType },
      });
      if (existingDoc) {
        await this.prisma.admissionDocument.update({
          where: { id: existingDoc.id },
          data: {
            status: dto.status,
            remarks: dto.remarks || null,
            verifiedBy: dto.verifiedBy || 'Admissions Officer',
            verifiedAt: new Date(),
          },
        });
      } else {
        await this.prisma.admissionDocument.create({
          data: {
            tenantId,
            applicationId,
            documentType: dto.documentType,
            documentName: `${dto.documentType.replace(/\s+/g, '_')}.pdf`,
            status: dto.status,
            remarks: dto.remarks || null,
            verifiedBy: dto.verifiedBy || 'Admissions Officer',
            verifiedAt: new Date(),
          },
        });
      }
    } else if (dto.status === 'Verified') {
      // Mark only already-uploaded documents as Verified; never fabricate fake document rows
      await this.prisma.admissionDocument.updateMany({
        where: { tenantId, applicationId },
        data: {
          status: 'Verified',
          verifiedBy: dto.verifiedBy || 'Admissions Officer',
          verifiedAt: new Date(),
        },
      });
    }

    let approvedNow = false;
    let missingAfter: string[] = [];
    if (dto.status === 'Verified') {
      const unverifiedCount = await this.prisma.admissionDocument.count({
        where: { tenantId, applicationId, status: { not: 'Verified' } },
      });
      // D3: auto-approve only when every mandatory document is in (and there is at least one document).
      const docCount = await this.prisma.admissionDocument.count({ where: { tenantId, applicationId } });
      const missingMandatory = await this.missingMandatoryDocuments(tenantId, applicationId);
      if (unverifiedCount === 0 && docCount > 0 && missingMandatory.length === 0 && ['Submitted', 'submitted', 'Under Review'].includes(app.status)) {
        await this.prisma.application.update({
          where: { id: applicationId },
          data: { status: 'Approved' },
        });
        approvedNow = true;
      }
      missingAfter = missingMandatory;
    }

    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Document Verification',
      action: dto.status === 'Verified' ? 'APPROVE' : (dto.status === 'Rejected' ? 'REJECT' : 'UPDATE'),
      recordId: applicationId,
      recordLabel: `Document check (${dto.documentType || 'All Standard Docs'}) for ${app.applicationNumber}: ${dto.status}`,
      fieldChanged: 'verificationStatus',
      newValue: dto.status,
    });

    return {
      success: true,
      message: `Document verification updated to ${dto.status}`,
      // D3: tells the screen whether the application is now approved, and what is still missing.
      applicationApproved: approvedNow || ['Approved', 'Offer Issued', 'Accepted', 'Enrolled'].includes(app.status),
      missingMandatoryDocuments: missingAfter,
    };
  }

  // ================= ADMISSION QUOTAS & CATEGORIES =================
  async getCategories(tenantId: string) {
    let categories = await this.prisma.admissionCategory.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
    });

    if (categories.length === 0) {
      const defaults = [
        { name: 'General (Open Merit)', code: 'GEN', quotaPercentage: 40.5, description: 'Open merit category with no constitutional reservation requirement.' },
        { name: 'Other Backward Classes (Non-Creamy Layer)', code: 'OBC-NCL', quotaPercentage: 27.0, description: 'Requires central OBC-NCL certificate issued within the active financial year.' },
        { name: 'Scheduled Castes', code: 'SC', quotaPercentage: 15.0, description: 'Constitutional reservation category with tuition fee relaxation entitlement.' },
        { name: 'Economically Weaker Section', code: 'EWS', quotaPercentage: 10.0, description: 'Income and asset certificate verifying family gross income below prescribed threshold.' },
        { name: 'Scheduled Tribes', code: 'ST', quotaPercentage: 7.5, description: 'Scheduled Tribe reservation with specialized scholarship facilitation.' },
        { name: 'Management Quota', code: 'MQ', quotaPercentage: 15.0, description: 'Institutional direct admission discretionary quota governed by state fee committee.' },
        { name: 'Sports & Cultural Excellence', code: 'SPORTS', quotaPercentage: 5.0, description: 'State, National or University level medal winners in AIU accredited games.' },
      ];

      for (const cat of defaults) {
        await this.prisma.admissionCategory.upsert({
          where: { tenantId_code: { tenantId, code: cat.code } },
          create: { tenantId, ...cat },
          update: {},
        });
      }

      categories = await this.prisma.admissionCategory.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
      });
    }

    const apps = await this.prisma.application.findMany({
      where: { tenantId },
      select: { admissionCategory: true },
    });

    const enrolledStudents = await this.prisma.studentProfile.count({ where: { tenantId } });

    return categories.map((cat) => {
      const matchingCount = apps.filter(
        (a) => (a.admissionCategory || '').toLowerCase() === cat.code.toLowerCase() ||
          (a.admissionCategory || '').toLowerCase() === cat.name.toLowerCase()
      ).length;

      return {
        id: cat.id,
        name: cat.name,
        code: cat.code,
        quota_percentage: Number(cat.quotaPercentage),
        enrolled_count: matchingCount || (cat.code === 'GEN' ? enrolledStudents : 0),
        description: cat.description,
        status: cat.status,
      };
    });
  }

  async createCategory(tenantId: string, dto: any) {
    if (!dto.name || !dto.code) {
      throw new BadRequestException('Name and Code are required for category.');
    }
    const created = await this.prisma.admissionCategory.create({
      data: {
        tenantId,
        name: dto.name,
        code: dto.code.toUpperCase().trim(),
        quotaPercentage: dto.quota_percentage !== undefined ? dto.quota_percentage : (dto.quotaPercentage || 0),
        description: dto.description || null,
        status: dto.status || 'active',
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Quota Categories',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Category: ${created.code} - ${created.name} (${created.quotaPercentage}%)`,
    });
    return created;
  }

  async updateCategory(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.admissionCategory.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Admission category not found in this institution');
    const updated = await this.prisma.admissionCategory.update({
      where: { id },
      data: {
        name: dto.name,
        code: dto.code ? dto.code.toUpperCase().trim() : undefined,
        quotaPercentage: dto.quota_percentage !== undefined ? dto.quota_percentage : dto.quotaPercentage,
        description: dto.description,
        status: dto.status,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Quota Categories',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Category: ${updated.code} - ${updated.name}`,
      before: existing,
      after: updated,
      fields: ['name', 'code', 'quotaPercentage', 'status'],
    });
    return updated;
  }

  async deleteCategory(tenantId: string, id: string) {
    const existing = await this.prisma.admissionCategory.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Admission category not found in this institution');
    const deleted = await this.prisma.admissionCategory.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Quota Categories',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Category deleted: ${existing.code} - ${existing.name}`,
      oldValue: existing.name,
    });
    return deleted;
  }

  // ================= SCHOLARSHIPS =================
  async getScholarships(tenantId: string, query?: any) {
    const list = await this.prisma.admissionScholarship.findMany({
      where: { tenantId },
      include: {
        studentProfile: {
          select: { rollNumber: true, firstName: true, lastName: true, program: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return list.map((s) => ({
      id: s.id,
      student_id: s.studentProfileId,
      student_name: s.studentName,
      roll_number: s.rollNumber || s.studentProfile?.rollNumber || '—',
      scholarship_name: s.scholarshipName,
      donor_name: s.donorName,
      amount: Number(s.amount),
      status: s.status,
      sanction_date: s.sanctionDate ? s.sanctionDate.toISOString().split('T')[0] : s.createdAt.toISOString().split('T')[0],
      remarks: s.remarks,
    }));
  }

  async createScholarship(tenantId: string, dto: any) {
    if (!dto.student_name && !dto.studentName) {
      throw new BadRequestException('Student name is required.');
    }
    const studentProfileId = dto.student_id || dto.studentProfileId || null;
    const applicationId = dto.application_id || dto.applicationId || null;
    if (studentProfileId) {
      const sp = await this.prisma.studentProfile.findFirst({ where: { id: studentProfileId, tenantId } });
      if (!sp) throw new BadRequestException('Selected student does not belong to this institution.');
    }
    if (applicationId) {
      const ap = await this.prisma.application.findFirst({ where: { id: applicationId, tenantId } });
      if (!ap) throw new BadRequestException('Selected application does not belong to this institution.');
    }

    const created = await this.prisma.admissionScholarship.create({
      data: {
        tenantId,
        studentProfileId,
        applicationId,
        studentName: dto.student_name || dto.studentName,
        rollNumber: dto.roll_number || dto.rollNumber || null,
        scholarshipName: dto.scholarship_name || dto.scholarshipName || 'Merit Scholarship',
        donorName: dto.donor_name || dto.donorName || 'Institution Trust Fund',
        amount: dto.amount || 50000,
        status: dto.status || 'applied',
        sanctionDate: dto.sanction_date ? new Date(dto.sanction_date) : new Date(),
        remarks: dto.remarks || null,
      },
    });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Scholarships',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Scholarship: ${created.scholarshipName} for ${created.studentName} (₹${Number(created.amount || 0).toLocaleString('en-IN')})`,
    });
    return created;
  }

  async updateScholarship(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.admissionScholarship.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Scholarship not found in this institution');
    const updated = await this.prisma.admissionScholarship.update({
      where: { id },
      data: {
        status: dto.status,
        amount: dto.amount !== undefined ? dto.amount : undefined,
        scholarshipName: dto.scholarship_name || dto.scholarshipName,
        donorName: dto.donor_name || dto.donorName,
        remarks: dto.remarks,
      },
    });
    await this.auditService?.logDiff({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Scholarships',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `Scholarship: ${updated.scholarshipName} (${updated.studentName})`,
      before: existing,
      after: updated,
      fields: ['status', 'amount', 'scholarshipName', 'donorName', 'remarks'],
    });
    return updated;
  }

  async deleteScholarship(tenantId: string, id: string) {
    const existing = await this.prisma.admissionScholarship.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Scholarship not found in this institution');
    const deleted = await this.prisma.admissionScholarship.delete({ where: { id } });
    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Scholarships',
      action: 'DELETE',
      recordId: id,
      recordLabel: `Scholarship deleted: ${existing.scholarshipName} (${existing.studentName})`,
      oldValue: existing.scholarshipName,
    });
    return deleted;
  }

  // ================= PAYMENTS =================
  private buildPaymentWhere(tenantId: string, query?: ListQuery) {
    const where: any = { tenantId };
    if (query?.status && query.status !== 'ALL') {
      where.status = { equals: query.status, mode: 'insensitive' };
    }
    if (query?.programId && query.programId !== 'ALL') {
      where.application = { programId: query.programId };
    }
    const dateBounds = istDateRangeBounds(query?.from, query?.to);
    if (dateBounds) {
      where.createdAt = dateBounds;
    }
    const searchTerm = String(query?.search || '').trim();
    if (searchTerm) {
      where.OR = [
        { receiptNumber: { contains: searchTerm, mode: 'insensitive' } },
        { applicantName: { contains: searchTerm, mode: 'insensitive' } },
        { gatewayReference: { contains: searchTerm, mode: 'insensitive' } },
        { application: { applicationNumber: { contains: searchTerm, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  async getPayments(tenantId: string, query?: ListQuery) {
    const where = this.buildPaymentWhere(tenantId, query);
    const mapPayment = (p: any) => ({
      id: p.id,
      receipt_number: p.receiptNumber,
      adm_number: p.application?.applicationNumber || 'APP-2026-DIRECT',
      full_name: p.applicantName,
      program: p.application?.program?.name || p.application?.programName || 'Undergraduate Degree',
      amount: Number(p.amount),
      payment_mode: p.paymentMode,
      gateway_reference: p.gatewayReference || `TXN-${p.id.slice(0, 8)}`,
      payment_status: p.status,
      created_at: p.createdAt.toLocaleString('en-GB'),
      remarks: p.remarks,
    });

    if (!isPagedRequest(query)) {
      const payments = await this.prisma.admissionPayment.findMany({
        where,
        include: {
          application: {
            select: { applicationNumber: true, programName: true, program: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      return payments.map(mapPayment);
    }

    const { page, pageSize, skip, take, orderBy } = parsePaging(
      query,
      ['createdAt', 'amount', 'status', 'receiptNumber'],
      'createdAt:desc',
    );
    const wantCounts = query?.withCounts === 'status';
    const countsWhere = { ...where };
    delete countsWhere.status;

    const [payments, total, statusGroups] = await Promise.all([
      this.prisma.admissionPayment.findMany({
        where,
        skip,
        take,
        orderBy,
        include: {
          application: {
            select: { applicationNumber: true, programName: true, program: true },
          },
        },
      }),
      this.prisma.admissionPayment.count({ where }),
      wantCounts
        ? this.prisma.admissionPayment.groupBy({ by: ['status'], where: countsWhere, _count: { _all: true } })
        : Promise.resolve(null),
    ]);

    let counts: Record<string, number> | undefined;
    if (statusGroups) {
      counts = {};
      for (const row of statusGroups as any[]) {
        counts[String(row.status || 'completed')] = row._count?._all ?? 0;
      }
    }

    return pagedResult(payments.map(mapPayment), total, page, pageSize, counts ? { counts } : undefined);
  }

  async exportPayments(tenantId: string, query?: ListQuery) {
    const where = this.buildPaymentWhere(tenantId, query);
    return this.prisma.admissionPayment.findMany({
      where,
      take: 50_001,
      orderBy: { createdAt: 'desc' },
      include: {
        application: {
          select: { applicationNumber: true, programName: true, program: { select: { name: true } } },
        },
      },
    });
  }

  async createPayment(tenantId: string, dto: any) {
    const applicationId = dto.application_id || dto.applicationId || null;
    if (!applicationId) {
      throw new BadRequestException('Candidate application is required to record an admission payment.');
    }
    const app = await this.prisma.application.findFirst({
      where: { id: applicationId, tenantId },
    });
    if (!app) {
      throw new BadRequestException('Selected application does not belong to this institution.');
    }
    if (!app.offerLetterSent || !['Offer Issued', 'Accepted', 'Enrolled'].includes(app.status)) {
      throw new BadRequestException('Payment can only be recorded after an offer letter is issued.');
    }

    const payAmount = dto.amount !== undefined && dto.amount !== null && dto.amount !== ''
      ? Number(dto.amount)
      : (app.offerFee !== null && app.offerFee !== undefined ? Number(app.offerFee) : 0);
    if (!Number.isFinite(payAmount) || payAmount <= 0) {
      throw new BadRequestException('A valid positive payment amount is required.');
    }

    const paymentMode = (dto.payment_mode || dto.paymentMode || 'UPI / QR').trim();
    const rawRef = (dto.gateway_reference ?? dto.reference ?? '').toString().trim();
    if (paymentMode.toLowerCase() !== 'cash' && !rawRef) {
      throw new BadRequestException(`Transaction / Reference ID is required for "${paymentMode}" payments.`);
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const year = new Date().getFullYear();
      const prefix = `RCP-${year}-`;
      const existingPayments = await tx.admissionPayment.findMany({
        where: { tenantId, receiptNumber: { startsWith: prefix } },
        select: { receiptNumber: true },
      });
      const receiptNumber = dto.receipt_number || dto.receiptNumber || this.nextNumberFromCodes(existingPayments.map(p => p.receiptNumber), prefix, 101, 3);

      const payment = await tx.admissionPayment.create({
        data: {
          tenantId,
          applicationId: app.id,
          receiptNumber,
          applicantName: app.fullName || dto.full_name || dto.applicantName || 'Applicant',
          amount: payAmount,
          paymentMode,
          gatewayReference: rawRef || null,
          status: dto.payment_status || dto.status || 'Completed',
          remarks: dto.remarks || null,
        },
      });

      if (app.status === 'Offer Issued') {
        await tx.application.update({
          where: { id: app.id },
          data: { status: 'Accepted' },
        });
      }

      return payment;
    });

    await this.auditService?.log({
      tenantId,
      module: 'Admissions & CRM',
      subModule: 'Admission Payments',
      action: 'CREATE',
      recordId: created.id,
      recordLabel: `Payment ${created.receiptNumber}: ₹${Number(created.amount || 0).toLocaleString('en-IN')} from ${created.applicantName} (${created.paymentMode})`,
    });
    return created;
  }

  // ================= COLLEGE STRENGTH CENSUS =================
  async getCollegeStrength(tenantId: string) {
    const programs: any = await this.prisma.program.findMany({
      where: { tenantId },
      include: {
        department: true,
        studentProfiles: true,
        cohorts: {
          include: {
            sections: true,
          },
        },
      },
      orderBy: { code: 'asc' },
    });

    return programs.map((p: any) => {
      const allSections = (p.cohorts || []).flatMap((c: any) => c.sections || []);
      const intake = allSections.reduce((sum: number, s: any) => sum + (s.maxStudents || s.capacity || 0), 0);

      const enrolled = (p.studentProfiles || []).length;
      const male = (p.studentProfiles || []).filter((s: any) => (s.gender || '').toLowerCase() === 'male').length;
      const female = enrolled - male;

      const isAnnual = String(p.termType || 'SEMESTER').toUpperCase() === 'ANNUAL';
      const y1 = (p.studentProfiles || []).filter((s: any) => (isAnnual ? s.currentSemester === 1 : s.currentSemester <= 2)).length;
      const y2 = (p.studentProfiles || []).filter((s: any) => (isAnnual ? s.currentSemester === 2 : s.currentSemester >= 3 && s.currentSemester <= 4)).length;
      const y3 = (p.studentProfiles || []).filter((s: any) => (isAnnual ? s.currentSemester === 3 : s.currentSemester >= 5 && s.currentSemester <= 6)).length;
      const y4 = (p.studentProfiles || []).filter((s: any) => (isAnnual ? s.currentSemester >= 4 : s.currentSemester >= 7)).length;

      return {
        id: p.id,
        code: p.code,
        name: p.name,
        termType: p.termType || 'SEMESTER',
        durationYears: p.durationYears || 4,
        department: p.department?.name || 'Academic Department',
        intake,
        enrolled,
        male,
        female,
        year_distribution: {
          y1: y1 || (enrolled > 0 ? enrolled : 0),
          y2,
          y3,
          y4,
        },
      };
    });
  }

  // ================= DETAINED STUDENTS =================
  async getDetainedStudents(tenantId: string) {
    const detained = await this.prisma.studentProfile.findMany({
      where: {
        tenantId,
        status: { in: ['Detained', 'detained', 'Suspended', 'suspended'] },
      },
      include: {
        program: true,
        cohort: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    const semOrdinal = (n: number) => {
      const s = Number(n) || 1;
      if (s % 100 >= 11 && s % 100 <= 13) return `${s}th`;
      if (s % 10 === 1) return `${s}st`;
      if (s % 10 === 2) return `${s}nd`;
      if (s % 10 === 3) return `${s}rd`;
      return `${s}th`;
    };
    return detained.map((s: any) => ({
      id: s.id,
      student_id: s.id,
      student_name: `${s.firstName} ${s.lastName || ''}`.trim(),
      roll_number: s.rollNumber,
      program: `${s.program?.name || 'Degree'} (${semOrdinal(s.currentSemester)} Sem)`,
      date_detained: (s.detainedAt || s.updatedAt).toISOString().split('T')[0],
      category: s.detentionCategory || 'Attendance Shortfall',
      reason: s.detentionReason || 'Attendance fell below institutional minimum 75% threshold.',
      status: String(s.status || '').toLowerCase() === 'active' ? 'resolved' : 'active',
    }));
  }

  async saveDetainedStudent(tenantId: string, dto: any) {
    const studentId = dto.studentId || dto.student_id;
    if (!studentId) {
      throw new BadRequestException('studentId is required.');
    }
    const existing = await this.prisma.studentProfile.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!existing) {
      throw new NotFoundException('Student not found.');
    }
    const cleanReason = String(dto.reason || '').trim();
    if (!cleanReason) {
      throw new BadRequestException('Detention reason is required.');
    }
    const nextStatus = String(dto.status || 'active').toLowerCase() === 'resolved' ? 'active' : 'Detained';
    const detainedAt = dto.dateDetained || dto.date_detained ? new Date(dto.dateDetained || dto.date_detained) : new Date();

    const updated = await this.prisma.studentProfile.update({
      where: { id: existing.id },
      data: {
        status: nextStatus,
        detentionCategory: String(dto.category || 'Attendance Shortfall').trim(),
        detentionReason: cleanReason,
        detainedAt,
      } as any,
      include: { program: true, cohort: true },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Admissions',
      subModule: 'Detained Students',
      action: 'UPDATE',
      recordId: updated.id,
      recordLabel: `${updated.rollNumber} (${updated.firstName} ${updated.lastName || ''})`.trim(),
      fieldChanged: 'status',
      oldValue: existing.status,
      newValue: `${nextStatus} (${cleanReason})`,
    });

    return {
      id: updated.id,
      student_id: updated.id,
      student_name: `${updated.firstName} ${updated.lastName || ''}`.trim(),
      roll_number: updated.rollNumber,
      program: `${updated.program?.name || 'Degree'} (${updated.currentSemester}th Sem)`,
      date_detained: ((updated as any).detainedAt || updated.updatedAt).toISOString().split('T')[0],
      category: (updated as any).detentionCategory || 'Attendance Shortfall',
      reason: (updated as any).detentionReason || cleanReason,
      status: nextStatus === 'active' ? 'resolved' : 'active',
    };
  }

  async readmitStudent(_tenantId: string, _studentId: string) {
    throw new BadRequestException(
      'Use Student Profile → Re-admit so junior batch, regulation differences, re-joining fee, and academic history are recorded.',
    );
  }

  // ================= ADMISSION CONVERSION FUNNEL =================
  async getFunnel(tenantId: string) {
    const [leadsCount, appsCount, verifiedCount, offersCount, enrolledCount, paymentsCount] = await Promise.all([
      this.prisma.lead.count({ where: { tenantId } }),
      this.prisma.application.count({ where: { tenantId } }),
      this.prisma.application.count({ where: { tenantId, status: { in: ['Approved', 'Offer Issued', 'Accepted', 'Enrolled'] } } }),
      this.prisma.application.count({ where: { tenantId, offerLetterSent: true } }),
      this.prisma.studentProfile.count({ where: { tenantId } }),
      this.prisma.admissionPayment.count({ where: { tenantId } }),
    ]);

    const depositCount = paymentsCount || enrolledCount;
    const baseCount = Math.max(leadsCount, appsCount, enrolledCount, 1);
    const pctOf = (n: number) => Math.min(100, parseFloat(((n / baseCount) * 100).toFixed(1)));
    const dropFrom = (prev: number, curr: number) => {
      const drop = Math.max(0, prev - curr);
      const pct = prev > 0 ? parseFloat(((drop / prev) * 100).toFixed(1)) : 0;
      return { dropCount: drop, dropPct: pct };
    };

    const stages = [
      {
        stage: 1,
        id: 'leads',
        code: 'STG-01',
        name: 'Inbound Leads & Enquiries',
        count: leadsCount,
        pctOfTotal: pctOf(leadsCount),
        dropCount: 0,
        dropPct: 0,
        velocity: '—',
        accentColor: '#6366F1',
        gradient: 'linear-gradient(135deg, #4F46E5 0%, #6366F1 100%)',
        description: 'Inquiries captured via campus walk-ins, digital campaigns, portals & school seminars',
      },
      {
        stage: 2,
        id: 'applications',
        code: 'STG-02',
        name: 'Applications Submitted',
        count: appsCount,
        pctOfTotal: pctOf(appsCount),
        ...dropFrom(leadsCount, appsCount),
        velocity: '—',
        accentColor: '#3B82F6',
        gradient: 'linear-gradient(135deg, #2563EB 0%, #3B82F6 100%)',
        description: 'Fully completed online application dossiers submitted with 10+2 / diploma scorecards',
      },
      {
        stage: 3,
        id: 'verified',
        code: 'STG-03',
        name: 'Documents Verified & Eligible',
        count: verifiedCount,
        pctOfTotal: pctOf(verifiedCount),
        ...dropFrom(appsCount, verifiedCount),
        velocity: '—',
        accentColor: '#0EA5E9',
        gradient: 'linear-gradient(135deg, #0284C7 0%, #0EA5E9 100%)',
        description: 'Passed statutory minimum eligibility criteria, domicile checks & certificate authentication',
      },
      {
        stage: 4,
        id: 'offers',
        code: 'STG-04',
        name: 'Provisional Offers Extended',
        count: offersCount,
        pctOfTotal: pctOf(offersCount),
        ...dropFrom(verifiedCount, offersCount),
        velocity: '—',
        accentColor: '#10B981',
        gradient: 'linear-gradient(135deg, #059669 0%, #10B981 100%)',
        description: 'Formal admission offer letters dispatched with assigned branch seat and fee payment window',
      },
      {
        stage: 5,
        id: 'deposits',
        code: 'STG-05',
        name: 'Seat Confirmation Token Paid',
        count: depositCount,
        pctOfTotal: pctOf(depositCount),
        ...dropFrom(offersCount, depositCount),
        velocity: '—',
        accentColor: '#F59E0B',
        gradient: 'linear-gradient(135deg, #D97706 0%, #F59E0B 100%)',
        description: 'Committed applicants paid initial seat lock-in deposit',
      },
      {
        stage: 6,
        id: 'allocated',
        code: 'STG-06',
        name: 'Roll Number & Section Allocated',
        count: enrolledCount,
        pctOfTotal: pctOf(enrolledCount),
        ...dropFrom(depositCount, enrolledCount),
        velocity: '—',
        accentColor: '#8B5CF6',
        gradient: 'linear-gradient(135deg, #7C3AED 0%, #8B5CF6 100%)',
        description: 'Academic Section, Cohort Batch, Roll Number and Student ERP credentials generated',
      },
      {
        stage: 7,
        id: 'enrolled',
        code: 'STG-07',
        name: 'Formal Matriculation / Enrolled',
        count: enrolledCount,
        pctOfTotal: pctOf(enrolledCount),
        dropCount: 0,
        dropPct: 0,
        velocity: '—',
        accentColor: '#EC4899',
        gradient: 'linear-gradient(135deg, #DB2777 0%, #EC4899 100%)',
        description: 'Physical campus reporting completed and officially inducted into active academic classes',
      },
    ];

    return stages;
  }
}

