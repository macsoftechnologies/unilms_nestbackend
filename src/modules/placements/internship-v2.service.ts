import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { generateQrDataUri } from '../../common/helpers/qr.helper';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { formatDateDDMMYYYY, sendTabularExport } from '../../common/helpers/export.helper';
import { isPagedRequest, parsePaging, pagedResult } from '../../common/helpers/paging.helper';
import { computeStudentCgpaAndBacklogs } from '../../common/helpers/student-academics.helper';

const CERT_SECRET = process.env.INTERNSHIP_CERT_SECRET || process.env.SURVEY_SECRET || process.env.JWT_SECRET || 'unilms-cert-secret';

export function generateVerificationCode(applicationId: string, certificateNumber: string): string {
  return crypto
    .createHmac('sha256', CERT_SECRET)
    .update(`${applicationId}:${certificateNumber}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
}

const DEFAULT_GRADING = {
  weights: { rubric: 30, supervisorFinal: 20, taskScores: 10, viva: 20, report: 20 },
  bands: [
    { grade: 'O', min: 90 },
    { grade: 'A+', min: 80 },
    { grade: 'A', min: 70 },
    { grade: 'B+', min: 60 },
    { grade: 'B', min: 50 },
    { grade: 'F', min: 0 },
  ],
};

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(String(raw || '').trim()).digest('hex');
}

function toIstDateStr(d: Date): string {
  return new Date(d.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

@Injectable()
export class InternshipV2Service {
  private readonly logger = new Logger(InternshipV2Service.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  private async notifyUser(tenantId: string, userId: string | null | undefined, title: string, message: string) {
    if (!userId) return;
    await this.prisma.notification.create({
      data: { tenantId, userId, title, message, type: 'internship' },
    }).catch(() => {});
  }

  private async getStudentByUser(tenantId: string, user: any) {
    const userId = user?.id || user?.userId || user?.sub;
    const student = await this.prisma.studentProfile.findFirst({
      where: { tenantId, userId },
      include: { program: true },
    });
    if (!student) throw new NotFoundException('Student profile not found.');
    return student;
  }

  private async getStaffByUser(tenantId: string, user: any) {
    const userId = user?.id || user?.userId || user?.sub;
    const staff = await this.prisma.staffProfile.findFirst({ where: { tenantId, userId } });
    if (!staff) throw new ForbiddenException('Staff/faculty profile not found for this account.');
    return staff;
  }

  private async checkEligibility(tenantId: string, posting: any, student: any): Promise<{ eligible: boolean; reasons: string[] }> {
    const reasons: string[] = [];
    if (posting.status !== 'Published') reasons.push('Posting is not open');
    if (posting.applicationDeadline && new Date(posting.applicationDeadline) < new Date(new Date().toISOString().slice(0, 10))) {
      reasons.push('Application deadline has passed');
    }
    if (Number(posting.availableSeats ?? 0) <= 0) {
      reasons.push('No seats remaining');
    }
    const progs = Array.isArray(posting.eligibleProgramsJson) ? posting.eligibleProgramsJson : [];
    if (progs.length > 0 && student.programId && !progs.includes(student.programId) && !progs.includes(student.program?.code) && !progs.includes(student.program?.name)) {
      reasons.push('Program not eligible');
    }
    if (posting.eligibleYear) {
      const stuYear = Math.ceil(Number(student.currentSemester || 1) / 2);
      if (stuYear < Number(posting.eligibleYear)) {
        reasons.push(`Requires Year ${posting.eligibleYear}+`);
      }
    }
    if (
      (posting.minCgpa !== null && posting.minCgpa !== undefined) ||
      (posting.maxBacklogs !== null && posting.maxBacklogs !== undefined)
    ) {
      const { cgpa, activeBacklogs } = await computeStudentCgpaAndBacklogs(this.prisma, tenantId, student.id);
      if (posting.minCgpa !== null && posting.minCgpa !== undefined && cgpa < Number(posting.minCgpa)) {
        reasons.push(`Minimum CGPA ${posting.minCgpa} required (current ${cgpa})`);
      }
      if (posting.maxBacklogs !== null && posting.maxBacklogs !== undefined && activeBacklogs > Number(posting.maxBacklogs)) {
        reasons.push(`Maximum ${posting.maxBacklogs} backlog(s) allowed (have ${activeBacklogs})`);
      }
    }
    return { eligible: reasons.length === 0, reasons };
  }

  // ================= SETTINGS (GRADING & PARALLEL) =================
  async getGradingSettings(tenantId: string) {
    const rec = await this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:internship_grading` } });
    return { ...DEFAULT_GRADING, ...((rec?.value as any) || {}) };
  }

  async saveGradingSettings(tenantId: string, dto: any) {
    const w = dto?.weights || DEFAULT_GRADING.weights;
    const sum = Number(w.rubric || 0) + Number(w.supervisorFinal || 0) + Number(w.taskScores || 0) + Number(w.viva || 0) + Number(w.report || 0);
    if (Math.abs(sum - 100) > 0.01) {
      throw new BadRequestException(`Grading weights must total 100% (currently ${sum}%).`);
    }
    const saved = { weights: w, bands: Array.isArray(dto?.bands) && dto.bands.length ? dto.bands : DEFAULT_GRADING.bands };
    await this.prisma.platformSetting.upsert({
      where: { key: `${tenantId}:internship_grading` },
      create: { key: `${tenantId}:internship_grading`, value: saved },
      update: { value: saved },
    });
    return saved;
  }

  // ================= STEP 2: POSTINGS & ROADMAP BUILDER =================
  async createPosting(tenantId: string, dto: any, user: any) {
    if (!dto?.companyName || !dto?.roleTitle) {
      throw new BadRequestException('Company name and role title are required.');
    }
    const seats = Math.max(1, Number(dto.totalSeats ?? 5));
    const userId = user?.id || user?.userId || user?.sub || null;
    return this.prisma.internshipPosting.create({
      data: {
        tenantId,
        companyName: String(dto.companyName).trim(),
        roleTitle: String(dto.roleTitle).trim(),
        description: dto.description || null,
        requiredSkills: Array.isArray(dto.requiredSkills) ? dto.requiredSkills : [],
        workMode: dto.workMode || 'Hybrid',
        location: dto.location || null,
        stipendAmount: Number(dto.stipendAmount ?? 0),
        totalSeats: seats,
        availableSeats: seats,
        startDate: dto.startDate ? new Date(`${String(dto.startDate).slice(0, 10)}T00:00:00Z`) : null,
        endDate: dto.endDate ? new Date(`${String(dto.endDate).slice(0, 10)}T00:00:00Z`) : null,
        applicationDeadline: dto.applicationDeadline ? new Date(`${String(dto.applicationDeadline).slice(0, 10)}T00:00:00Z`) : null,
        eligibleProgramsJson: Array.isArray(dto.eligibleProgramsJson) ? dto.eligibleProgramsJson : [],
        eligibleYear: dto.eligibleYear ? Number(dto.eligibleYear) : null,
        minCgpa: dto.minCgpa !== undefined && dto.minCgpa !== '' && dto.minCgpa !== null ? Number(dto.minCgpa) : null,
        maxBacklogs: Number(dto.maxBacklogs ?? 0),
        allowCompanyTasks: Boolean(dto.allowCompanyTasks),
        maxCompanyTasks: Math.max(1, Number(dto.maxCompanyTasks ?? 5)),
        credits: dto.credits !== undefined && dto.credits !== null && dto.credits !== '' ? Math.max(0, Number(dto.credits)) : 0,
        offerValidDays: Math.max(1, Number(dto.offerValidDays ?? 3)),
        createdBy: userId,
        status: dto.status === 'Published' ? 'Published' : 'Draft',
      },
    });
  }

  async updatePosting(tenantId: string, id: string, dto: any) {
    const existing = await this.prisma.internshipPosting.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Internship posting not found.');
    return this.prisma.internshipPosting.update({
      where: { id },
      data: {
        ...(dto.companyName !== undefined ? { companyName: String(dto.companyName).trim() } : {}),
        ...(dto.roleTitle !== undefined ? { roleTitle: String(dto.roleTitle).trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.requiredSkills !== undefined ? { requiredSkills: dto.requiredSkills } : {}),
        ...(dto.workMode !== undefined ? { workMode: dto.workMode } : {}),
        ...(dto.location !== undefined ? { location: dto.location } : {}),
        ...(dto.stipendAmount !== undefined ? { stipendAmount: Number(dto.stipendAmount) } : {}),
        ...(dto.totalSeats !== undefined ? { totalSeats: Math.max(1, Number(dto.totalSeats)) } : {}),
        ...(dto.startDate !== undefined ? { startDate: dto.startDate ? new Date(`${String(dto.startDate).slice(0, 10)}T00:00:00Z`) : null } : {}),
        ...(dto.endDate !== undefined ? { endDate: dto.endDate ? new Date(`${String(dto.endDate).slice(0, 10)}T00:00:00Z`) : null } : {}),
        ...(dto.applicationDeadline !== undefined ? { applicationDeadline: dto.applicationDeadline ? new Date(`${String(dto.applicationDeadline).slice(0, 10)}T00:00:00Z`) : null } : {}),
        ...(dto.eligibleProgramsJson !== undefined ? { eligibleProgramsJson: dto.eligibleProgramsJson } : {}),
        ...(dto.eligibleYear !== undefined ? { eligibleYear: dto.eligibleYear ? Number(dto.eligibleYear) : null } : {}),
        ...(dto.minCgpa !== undefined ? { minCgpa: dto.minCgpa !== '' && dto.minCgpa !== null ? Number(dto.minCgpa) : null } : {}),
        ...(dto.maxBacklogs !== undefined ? { maxBacklogs: Number(dto.maxBacklogs) } : {}),
        ...(dto.allowCompanyTasks !== undefined ? { allowCompanyTasks: Boolean(dto.allowCompanyTasks) } : {}),
        ...(dto.maxCompanyTasks !== undefined ? { maxCompanyTasks: Math.max(1, Number(dto.maxCompanyTasks)) } : {}),
        ...(dto.credits !== undefined ? { credits: Math.max(0, Number(dto.credits)) } : {}),
        ...(dto.offerValidDays !== undefined ? { offerValidDays: Math.max(1, Number(dto.offerValidDays)) } : {}),
      },
    });
  }

  async deletePosting(tenantId: string, id: string) {
    const existing = await this.prisma.internshipPosting.findFirst({
      where: { id, tenantId },
      include: { _count: { select: { applications: true } } },
    });
    if (!existing) throw new NotFoundException('Posting not found.');
    if (existing._count.applications > 0) {
      throw new BadRequestException('Cannot delete a posting that already has applications.');
    }
    await this.prisma.internshipPosting.delete({ where: { id } });
    return { deleted: true };
  }

  async setPostingStatus(tenantId: string, id: string, status: 'Published' | 'Closed') {
    const existing = await this.prisma.internshipPosting.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Posting not found.');
    return this.prisma.internshipPosting.update({ where: { id }, data: { status } });
  }

  async getRoadmap(tenantId: string, postingId: string) {
    const posting = await this.prisma.internshipPosting.findFirst({ where: { id: postingId, tenantId } });
    if (!posting) throw new NotFoundException('Posting not found.');
    const milestones = await this.prisma.internshipMilestone.findMany({
      where: { tenantId, postingId },
      orderBy: { order: 'asc' },
      include: {
        tasks: {
          where: { applicationId: null, source: 'TPO' },
          orderBy: { sortOrder: 'asc' },
        },
      },
    });
    return { posting, milestones };
  }

  async saveRoadmap(tenantId: string, postingId: string, dto: { milestones: any[] }) {
    const posting = await this.prisma.internshipPosting.findFirst({ where: { id: postingId, tenantId } });
    if (!posting) throw new NotFoundException('Posting not found.');
    const inputMilestones = Array.isArray(dto?.milestones) ? dto.milestones : [];

    const keptItems: Array<{ type: 'milestone' | 'task'; id: string; title: string; reason: string }> = [];

    await this.prisma.$transaction(async (tx) => {
      const existingMilestones = await tx.internshipMilestone.findMany({
        where: { tenantId, postingId },
        include: { tasks: { where: { applicationId: null }, include: { submissions: true } } },
      });
      const existingById = new Map(existingMilestones.map((m) => [m.id, m]));
      const keptMilestoneIds = new Set<string>();

      for (let mi = 0; mi < inputMilestones.length; mi++) {
        const m = inputMilestones[mi];
        let milestoneId = m.id && existingById.has(m.id) ? m.id : null;
        if (milestoneId) {
          await tx.internshipMilestone.update({
            where: { id: milestoneId },
            data: {
              title: String(m.title || `Milestone ${mi + 1}`).trim(),
              description: m.description || null,
              order: mi + 1,
              isMidpointGate: Boolean(m.isMidpointGate),
              dueDayOffset: m.dueDayOffset !== undefined && m.dueDayOffset !== null ? Number(m.dueDayOffset) : null,
              weight: Number(m.weight ?? 10),
            },
          });
        } else {
          const createdM = await tx.internshipMilestone.create({
            data: {
              tenantId,
              postingId,
              title: String(m.title || `Milestone ${mi + 1}`).trim(),
              description: m.description || null,
              order: mi + 1,
              isMidpointGate: Boolean(m.isMidpointGate),
              dueDayOffset: m.dueDayOffset !== undefined && m.dueDayOffset !== null ? Number(m.dueDayOffset) : null,
              weight: Number(m.weight ?? 10),
            },
          });
          milestoneId = createdM.id;
        }
        keptMilestoneIds.add(milestoneId!);

        const prevM = existingById.get(milestoneId!);
        const inputTasks = Array.isArray(m.tasks) ? m.tasks : [];
        const existingTasks = prevM ? prevM.tasks : [];
        const taskById = new Map(existingTasks.map((t) => [t.id, t]));
        const keptTaskIds = new Set<string>();

        for (let ti = 0; ti < inputTasks.length; ti++) {
          const t = inputTasks[ti];
          if (t.id && taskById.has(t.id)) {
            await tx.internshipTask.update({
              where: { id: t.id },
              data: {
                title: String(t.title || `Task ${ti + 1}`).trim(),
                description: t.description || null,
                expectedOutput: t.expectedOutput || null,
                estimatedHours: Number(t.estimatedHours ?? 4),
                submissionType: ['FILE', 'LINK', 'TEXT', 'VIDEO'].includes(String(t.submissionType || '').toUpperCase())
                  ? String(t.submissionType).toUpperCase()
                  : 'FILE',
                dueDayOffset: t.dueDayOffset !== undefined && t.dueDayOffset !== null ? Number(t.dueDayOffset) : null,
                weight: Number(t.weight ?? 10),
                sortOrder: ti + 1,
              },
            });
            keptTaskIds.add(t.id);
          } else {
            const createdT = await tx.internshipTask.create({
              data: {
                tenantId,
                postingId,
                milestoneId: milestoneId!,
                applicationId: null,
                title: String(t.title || `Task ${ti + 1}`).trim(),
                description: t.description || null,
                expectedOutput: t.expectedOutput || null,
                estimatedHours: Number(t.estimatedHours ?? 4),
                submissionType: ['FILE', 'LINK', 'TEXT', 'VIDEO'].includes(String(t.submissionType || '').toUpperCase())
                  ? String(t.submissionType).toUpperCase()
                  : 'FILE',
                dueDayOffset: t.dueDayOffset !== undefined && t.dueDayOffset !== null ? Number(t.dueDayOffset) : null,
                weight: Number(t.weight ?? 10),
                sortOrder: ti + 1,
                source: 'TPO',
                approvalStatus: 'APPROVED',
              },
            });
            keptTaskIds.add(createdT.id);
          }
        }

        for (const t of existingTasks) {
          if (!keptTaskIds.has(t.id)) {
            const hasRealSub = t.submissions.some((s) => s.submittedAt !== null);
            if (hasRealSub) {
              keptItems.push({ type: 'task', id: t.id, title: t.title, reason: 'Students have already submitted work for this task.' });
            } else {
              await tx.internshipTask.delete({ where: { id: t.id } });
            }
          }
        }
      }

      for (const oldM of existingMilestones) {
        if (!keptMilestoneIds.has(oldM.id)) {
          const hasRealSub = oldM.tasks.some((t) => t.submissions.some((s) => s.submittedAt !== null));
          if (hasRealSub) {
            keptItems.push({ type: 'milestone', id: oldM.id, title: oldM.title, reason: 'Students have already submitted work under this milestone.' });
          } else {
            await tx.internshipMilestone.delete({ where: { id: oldM.id } });
          }
        }
      }
    });

    const roadmap = await this.getRoadmap(tenantId, postingId);
    return { ...roadmap, keptItems };
  }

  // ================= STEP 3: APPLICATIONS, OFFER, EXPIRY =================
  async getStudentPostings(tenantId: string, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    // Published postings, plus any posting this student has applied to (even after the
    // TPO closes it), so an accepted / in-progress internship never disappears.
    const postings = await this.prisma.internshipPosting.findMany({
      where: {
        tenantId,
        OR: [{ status: 'Published' }, { applications: { some: { studentId: student.id } } }],
      },
      orderBy: { createdAt: 'desc' },
      include: {
        applications: {
          where: { studentId: student.id },
          include: { mentor: { select: { id: true, firstName: true, lastName: true, email: true } } },
        },
        _count: { select: { milestones: true, tasks: true } },
      },
    });
    const results = [];
    for (const p of postings) {
      const elig = await this.checkEligibility(tenantId, p, student);
      results.push({
        ...p,
        isOpen: p.status === 'Published',
        eligible: elig.eligible,
        ineligibleReasons: elig.reasons,
        myApplication: p.applications[0] || null,
      });
    }
    return results;
  }

  async apply(tenantId: string, postingId: string, dto: { resumeFileId?: string; coverLetter?: string }, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const posting = await this.prisma.internshipPosting.findFirst({ where: { id: postingId, tenantId } });
    if (!posting) throw new NotFoundException('Internship posting not found.');

    const elig = await this.checkEligibility(tenantId, posting, student);
    if (!elig.eligible) throw new BadRequestException(`Not eligible: ${elig.reasons.join(', ')}`);

    const allowParallelRec = await this.prisma.platformSetting.findUnique({ where: { key: `${tenantId}:internship_allow_parallel` } });
    const allowParallel = Boolean((allowParallelRec?.value as any)?.enabled);
    if (!allowParallel) {
      const activeApp = await this.prisma.internshipApplication.findFirst({
        where: { tenantId, studentId: student.id, status: { in: ['In progress', 'Accepted'] } },
      });
      if (activeApp) throw new BadRequestException('You already have an internship in progress.');
    }

    const existing = await this.prisma.internshipApplication.findFirst({
      where: { tenantId, postingId, studentId: student.id },
    });
    if (existing) throw new ConflictException('You have already applied to this internship.');

    return this.prisma.internshipApplication.create({
      data: {
        tenantId,
        postingId,
        studentId: student.id,
        resumeFileId: dto?.resumeFileId || null,
        coverLetter: dto?.coverLetter || null,
        status: 'Applied',
      },
    });
  }

  async withdrawApplication(tenantId: string, appId: string, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: appId, tenantId, studentId: student.id } });
    if (!app) throw new NotFoundException('Application not found.');
    if (!['Applied', 'Shortlisted', 'Offered'].includes(app.status)) {
      throw new BadRequestException(`Cannot withdraw application in status "${app.status}".`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.internshipApplication.update({ where: { id: appId }, data: { status: 'Withdrawn' } });
      if (app.status === 'Offered') {
        await tx.internshipPosting.update({ where: { id: app.postingId }, data: { availableSeats: { increment: 1 } } });
      }
    });
    return { status: 'Withdrawn' };
  }

  async listApplications(tenantId: string, query: any) {
    const where: any = { tenantId };
    if (query?.postingId) where.postingId = query.postingId;
    if (query?.status && query.status !== 'ALL') where.status = query.status;
    if (query?.search) {
      const s = String(query.search).trim();
      where.OR = [
        { student: { rollNumber: { contains: s, mode: 'insensitive' } } },
        { student: { firstName: { contains: s, mode: 'insensitive' } } },
        { posting: { companyName: { contains: s, mode: 'insensitive' } } },
      ];
    }

    const include = {
      posting: true,
      student: { include: { program: true } },
      mentor: { select: { id: true, firstName: true, lastName: true, employeeCode: true } },
    };

    if (isPagedRequest(query)) {
      const paging = parsePaging(query, ['createdAt', 'status'], 'createdAt:desc');
      const [items, total] = await Promise.all([
        this.prisma.internshipApplication.findMany({ where, include, skip: paging.skip, take: paging.take, orderBy: paging.orderBy }),
        this.prisma.internshipApplication.count({ where }),
      ]);
      return pagedResult(items, total, paging.page, paging.pageSize);
    }
    return this.prisma.internshipApplication.findMany({ where, include, orderBy: { createdAt: 'desc' } });
  }

  async exportApplications(tenantId: string, query: any, res: any) {
    const list: any = await this.listApplications(tenantId, { ...query, page: undefined });
    const rows: any[] = Array.isArray(list) ? list : list.items || [];
    return sendTabularExport(res, {
      format: query?.format === 'csv' ? 'csv' : 'xlsx',
      filename: 'internship-applications',
      sheetName: 'Applications',
      columns: [
        { header: 'Roll No', value: (r) => r.student?.rollNumber || '' },
        { header: 'Student Name', value: (r) => `${r.student?.firstName || ''} ${r.student?.lastName || ''}`.trim() },
        { header: 'Company', value: (r) => r.posting?.companyName || '' },
        { header: 'Role', value: (r) => r.posting?.roleTitle || '' },
        { header: 'Status', value: (r) => r.status },
        { header: 'Applied On', value: (r) => formatDateDDMMYYYY(r.createdAt) },
      ],
      rows,
    });
  }

  async shortlistApplication(tenantId: string, appId: string) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: appId, tenantId }, include: { student: true, posting: true } });
    if (!app) throw new NotFoundException('Application not found.');
    if (app.status !== 'Applied') throw new BadRequestException('Only Applied applications can be shortlisted.');
    const updated = await this.prisma.internshipApplication.update({ where: { id: appId }, data: { status: 'Shortlisted' } });
    await this.notifyUser(tenantId, app.student?.userId, 'Internship Shortlisted', `You were shortlisted for ${app.posting.roleTitle} at ${app.posting.companyName}.`);
    return updated;
  }

  async rejectApplication(tenantId: string, appId: string, reason: string) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: appId, tenantId }, include: { student: true, posting: true } });
    if (!app) throw new NotFoundException('Application not found.');
    if (!reason || !String(reason).trim()) throw new BadRequestException('Rejection reason is required.');
    const updated = await this.prisma.internshipApplication.update({
      where: { id: appId },
      data: { status: 'Rejected', rejectionReason: String(reason).trim() },
    });
    await this.notifyUser(tenantId, app.student?.userId, 'Internship Application Update', `Your application for ${app.posting.companyName} was not selected: ${reason}`);
    return updated;
  }

  async offerApplication(tenantId: string, appId: string, dto: { mentorStaffId: string; validDays?: number; offerLetterFileId?: string }) {
    const app = await this.prisma.internshipApplication.findFirst({
      where: { id: appId, tenantId },
      include: { posting: true, student: true },
    });
    if (!app) throw new NotFoundException('Application not found.');
    if (app.status !== 'Shortlisted') throw new BadRequestException('Only a Shortlisted application can receive an offer.');
    if (!dto?.mentorStaffId) throw new BadRequestException('A faculty mentor (mentorStaffId) must be chosen.');
    const mentor = await this.prisma.staffProfile.findFirst({ where: { id: dto.mentorStaffId, tenantId } });
    if (!mentor) throw new BadRequestException('Selected mentor does not belong to this institution.');
    if (Number(app.posting.availableSeats) <= 0) throw new BadRequestException('No seats left on this posting.');

    const taskCount = await this.prisma.internshipTask.count({
      where: { tenantId, postingId: app.postingId },
    });
    if (taskCount === 0) {
      throw new BadRequestException('Add a roadmap (at least one milestone and task) to this posting before making an offer.');
    }

    const validDays = Math.max(1, Number(dto.validDays ?? app.posting.offerValidDays ?? 3));
    const now = new Date();
    const offerExpiresAt = new Date(now.getTime() + validDays * 86400000);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.internshipPosting.update({ where: { id: app.postingId }, data: { availableSeats: { decrement: 1 } } });
      return tx.internshipApplication.update({
        where: { id: appId },
        data: {
          status: 'Offered',
          mentorStaffId: mentor.id,
          offerSentAt: now,
          offerExpiresAt,
          offerLetterFileId: dto.offerLetterFileId || null,
        },
      });
    });

    await this.notifyUser(tenantId, app.student?.userId, 'Internship Offer Received', `You received an offer for ${app.posting.roleTitle} at ${app.posting.companyName}. Respond by ${formatDateDDMMYYYY(offerExpiresAt)}.`);
    await this.notifyUser(tenantId, mentor.userId, 'Assigned Internship Mentor', `You were assigned as faculty mentor for ${app.student.firstName} ${app.student.lastName || ''} (${app.posting.companyName}).`);
    return updated;
  }

  async respondToOffer(tenantId: string, appId: string, dto: { decision: 'ACCEPT' | 'DECLINE'; reason?: string }, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const app = await this.prisma.internshipApplication.findFirst({
      where: { id: appId, tenantId, studentId: student.id },
      include: { posting: true, mentor: true },
    });
    if (!app) throw new NotFoundException('Application not found.');
    if (app.status !== 'Offered' && app.status !== 'Selected') {
      throw new BadRequestException('No pending offer on this application.');
    }
    if (app.offerExpiresAt && new Date(app.offerExpiresAt) < new Date()) {
      await this.prisma.$transaction(async (tx) => {
        await tx.internshipApplication.update({ where: { id: appId }, data: { status: 'Expired' } });
        await tx.internshipPosting.update({ where: { id: app.postingId }, data: { availableSeats: { increment: 1 } } });
      });
      throw new BadRequestException('This offer has expired.');
    }

    if (dto.decision === 'DECLINE') {
      if (!dto.reason || !String(dto.reason).trim()) throw new BadRequestException('Decline reason is required.');
      await this.prisma.$transaction(async (tx) => {
        await tx.internshipApplication.update({
          where: { id: appId },
          data: { status: 'Declined', declineReason: String(dto.reason).trim() },
        });
        await tx.internshipPosting.update({ where: { id: app.postingId }, data: { availableSeats: { increment: 1 } } });
      });
      await this.notifyUser(tenantId, app.mentor?.userId, 'Internship Offer Declined', `${student.firstName} declined the offer from ${app.posting.companyName}.`);
      return { status: 'Declined' };
    }

    // ACCEPT: withdraw other open applications, start internship, create submission shells for template tasks
    const templateTasks = await this.prisma.internshipTask.findMany({
      where: { tenantId, postingId: app.postingId, applicationId: null, approvalStatus: 'APPROVED' },
    });

    await this.prisma.$transaction(async (tx) => {
      const otherOffered = await tx.internshipApplication.findMany({
        where: { tenantId, studentId: student.id, id: { not: appId }, status: 'Offered' },
      });
      for (const oo of otherOffered) {
        await tx.internshipPosting.update({ where: { id: oo.postingId }, data: { availableSeats: { increment: 1 } } });
      }
      await tx.internshipApplication.updateMany({
        where: { tenantId, studentId: student.id, id: { not: appId }, status: { in: ['Applied', 'Shortlisted', 'Offered'] } },
        data: { status: 'Withdrawn' },
      });
      const effectiveStart = app.posting.startDate && new Date(app.posting.startDate) > new Date()
        ? new Date(app.posting.startDate)
        : new Date();
      await tx.internshipApplication.update({
        where: { id: appId },
        data: { status: 'In progress', startedAt: effectiveStart },
      });
      for (const t of templateTasks) {
        await tx.internshipTaskSubmission.upsert({
          where: { applicationId_taskId: { applicationId: appId, taskId: t.id } },
          create: { tenantId, applicationId: appId, taskId: t.id, status: 'NOT_STARTED' },
          update: {},
        });
      }
    });

    await this.notifyUser(tenantId, app.mentor?.userId, 'Internship Started', `${student.firstName} accepted the offer from ${app.posting.companyName} and started the roadmap.`);
    return { status: 'In progress' };
  }

  @Cron('0 2 * * *', { timeZone: 'Asia/Kolkata' })
  async expireOffersNightly() {
    if (process.env.RUN_JOBS === 'false') return;
    const todayIst = toIstDateStr(new Date());
    try {
      await this.prisma.jobRun.create({ data: { jobName: 'internship_offer_expiry', runDate: todayIst } });
    } catch {
      return;
    }
    const expiredOffers = await this.prisma.internshipApplication.findMany({
      where: { status: 'Offered', offerExpiresAt: { lt: new Date() } },
      include: { posting: true, student: true },
    });
    for (const app of expiredOffers) {
      await this.prisma.$transaction(async (tx) => {
        await tx.internshipApplication.update({ where: { id: app.id }, data: { status: 'Expired' } });
        await tx.internshipPosting.update({ where: { id: app.postingId }, data: { availableSeats: { increment: 1 } } });
      });
      await this.notifyUser(app.tenantId, app.student?.userId, 'Internship Offer Expired', `Your offer from ${app.posting.companyName} expired.`);
    }
  }

  // ================= STEP 4: STUDENT WORKSPACE =================
  async buildWorkspacePayload(tenantId: string, appId: string) {
    const app = await this.prisma.internshipApplication.findFirst({
      where: { id: appId, tenantId },
      include: {
        posting: true,
        student: { include: { program: true } },
        mentor: { select: { id: true, firstName: true, lastName: true, email: true } },
        supervisorTokens: {
          where: { revokedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            supervisorName: true,
            supervisorEmail: true,
            supervisorPhone: true,
            supervisorDesignation: true,
            expiresAt: true,
            revokedAt: true,
            lastUsedAt: true,
          },
        },
        weeklyLogs: { orderBy: { weekNo: 'asc' } },
      },
    });
    if (!app) throw new NotFoundException('Internship application not found.');

    const milestones = await this.prisma.internshipMilestone.findMany({
      where: { tenantId, postingId: app.postingId },
      orderBy: { order: 'asc' },
      include: {
        tasks: {
          where: {
            OR: [{ applicationId: null }, { applicationId: app.id }],
          },
          orderBy: { sortOrder: 'asc' },
          include: {
            submissions: {
              where: { applicationId: app.id },
              include: { comments: { orderBy: { createdAt: 'asc' } } },
            },
            timeLogs: { where: { applicationId: app.id }, orderBy: { startedAt: 'desc' } },
          },
        },
      },
    });

    const gateIdx = milestones.findIndex((m) => m.isMidpointGate);
    const gatePassed = app.midGateStatus === 'APPROVED';
    const startRef = app.startedAt || app.posting.startDate || app.createdAt;

    const enrichedMilestones = milestones.map((m, idx) => {
      const isLockedAfterGate = gateIdx !== -1 && idx > gateIdx && !gatePassed;
      return {
        ...m,
        isLockedAfterGate,
        tasks: m.tasks.map((t) => {
          const sub = t.submissions[0] || null;
          const dueAt = t.dueDayOffset !== null && t.dueDayOffset !== undefined
            ? new Date(new Date(startRef).getTime() + t.dueDayOffset * 86400000)
            : m.dueDate;
          return {
            ...t,
            dueDate: dueAt ? formatDateDDMMYYYY(dueAt) : null,
            submission: sub,
            timeLogs: t.timeLogs,
          };
        }),
      };
    });

    const certConditions = this.evaluateCertificateConditions(app, enrichedMilestones);
    const verificationCode = app.certificateNumber && !app.certificateRevokedAt
      ? generateVerificationCode(app.id, app.certificateNumber)
      : null;

    return {
      verificationCode,
      application: app,
      milestones: enrichedMilestones,
      supervisor: app.supervisorTokens[0] || null,
      certConditions,
    };
  }

  private evaluateCertificateConditions(app: any, milestones: any[]) {
    const approvedTasks = milestones.flatMap((m) => m.tasks).filter((t) => t.approvalStatus === 'APPROVED');
    const allTasksDone = approvedTasks.length > 0 && approvedTasks.every((t) => t.submission?.status === 'DONE');
    const midpointApproved = app.midGateStatus === 'APPROVED' || !milestones.some((m) => m.isMidpointGate);
    const supervisorSignedOff = Boolean(app.supervisorFinalSignedAt);
    const rubricSubmitted = Boolean(app.rubricSubmittedAt);
    const auditApproved = app.auditStatus === 'APPROVED';
    return {
      allTasksDone,
      midpointApproved,
      supervisorSignedOff,
      rubricSubmitted,
      auditApproved,
      allMet: allTasksDone && midpointApproved && supervisorSignedOff && rubricSubmitted && auditApproved,
    };
  }

  private async assertApplicationAccess(tenantId: string, app: { studentId: string; mentorStaffId: string | null }, user: any, allowStudent: boolean) {
    if (!user) throw new ForbiddenException('Access denied.');
    const role = String(user?.role || '').toUpperCase();
    const perms: string[] = Array.isArray(user?.permissions) ? user.permissions : [];
    if (['CAMPUS_ADMIN', 'SUPER_ADMIN'].includes(role) || perms.includes('place_internships')) return;
    if (role === 'STUDENT') {
      if (!allowStudent) throw new ForbiddenException('Access denied.');
      const student = await this.getStudentByUser(tenantId, user);
      if (app.studentId !== student.id) throw new ForbiddenException('You can only access your own internship.');
      return;
    }
    const staff = await this.getStaffByUser(tenantId, user);
    if (app.mentorStaffId !== staff.id) throw new ForbiddenException('Only the assigned mentor or TPO can access this internship.');
  }

  async getMentorWorkspace(tenantId: string, appId: string, user: any) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: appId, tenantId }, select: { studentId: true, mentorStaffId: true } });
    if (!app) throw new NotFoundException('Internship application not found.');
    await this.assertApplicationAccess(tenantId, app, user, false);
    return this.buildWorkspacePayload(tenantId, appId);
  }

  async getStudentWorkspace(tenantId: string, appId: string, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: appId, tenantId, studentId: student.id } });
    if (!app) throw new NotFoundException('Internship workspace not found.');
    return this.buildWorkspacePayload(tenantId, appId);
  }

  async submitTask(tenantId: string, taskId: string, dto: { applicationId: string; fileId?: string; linkUrl?: string; text?: string; manualHours?: number }, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const task = await this.prisma.internshipTask.findFirst({
      where: { id: taskId, tenantId },
      include: { milestone: true },
    });
    if (!task) throw new NotFoundException('Task not found.');
    if (task.approvalStatus !== 'APPROVED') throw new BadRequestException('Company task must be approved by your mentor before submission.');

    const app = await this.prisma.internshipApplication.findFirst({
      where: { id: dto.applicationId, tenantId, studentId: student.id, postingId: task.postingId },
      include: { mentor: true },
    });
    if (!app || app.status !== 'In progress') throw new BadRequestException('Internship is not in progress.');

    // Check midpoint gate lock
    const allMilestones = await this.prisma.internshipMilestone.findMany({
      where: { tenantId, postingId: app.postingId },
      orderBy: { order: 'asc' },
    });
    const gate = allMilestones.find((m) => m.isMidpointGate);
    if (gate && task.milestone.order > gate.order && app.midGateStatus !== 'APPROVED') {
      throw new BadRequestException('Milestones after the midpoint gate are locked until your mentor approves the midpoint gate.');
    }

    const existing = await this.prisma.internshipTaskSubmission.findUnique({
      where: { applicationId_taskId: { applicationId: app.id, taskId } },
    });

    const addSecs = dto.manualHours ? Math.max(0, Math.round(Number(dto.manualHours) * 3600)) : 0;
    const saved = await this.prisma.$transaction(async (tx) => {
      if (addSecs > 0) {
        await tx.internshipTimeLog.create({
          data: { tenantId, applicationId: app.id, taskId, startedAt: new Date(), endedAt: new Date(), seconds: addSecs, source: 'MANUAL' },
        });
      }
      return tx.internshipTaskSubmission.upsert({
        where: { applicationId_taskId: { applicationId: app.id, taskId } },
        create: {
          tenantId,
          applicationId: app.id,
          taskId,
          fileId: dto.fileId || null,
          linkUrl: dto.linkUrl || null,
          text: dto.text || null,
          trackedSeconds: addSecs,
          submittedAt: new Date(),
          attempt: 1,
          status: 'SUBMITTED',
          mentorStatus: 'PENDING',
          supervisorStatus: 'PENDING',
        },
        update: {
          fileId: dto.fileId ?? existing?.fileId ?? null,
          linkUrl: dto.linkUrl ?? existing?.linkUrl ?? null,
          text: dto.text ?? existing?.text ?? null,
          trackedSeconds: (existing?.trackedSeconds || 0) + addSecs,
          submittedAt: new Date(),
          attempt: (existing?.attempt || 0) + 1,
          status: 'SUBMITTED',
          // Resubmission clears both decisions
          mentorStatus: 'PENDING',
          supervisorStatus: 'PENDING',
        },
      });
    });

    await this.notifyUser(tenantId, app.mentor?.userId, 'Internship Task Submitted', `${student.firstName} submitted "${task.title}".`);
    return saved;
  }

  async startTimer(tenantId: string, taskId: string, applicationId: string, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: applicationId, tenantId, studentId: student.id } });
    if (!app) throw new NotFoundException('Application not found.');
    if (app.status !== 'In progress') throw new BadRequestException('Timers can only be used while the internship is In progress.');
    const task = await this.prisma.internshipTask.findFirst({
      where: { id: taskId, tenantId, postingId: app.postingId, OR: [{ applicationId: null }, { applicationId }] },
    });
    if (!task) throw new ForbiddenException('Task does not belong to this internship.');
    const open = await this.prisma.internshipTimeLog.findFirst({ where: { applicationId, taskId, endedAt: null } });
    if (open) return open;
    return this.prisma.internshipTimeLog.create({
      data: { tenantId, applicationId, taskId, startedAt: new Date(), source: 'TIMER' },
    });
  }

  async stopTimer(tenantId: string, taskId: string, applicationId: string, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: applicationId, tenantId, studentId: student.id } });
    if (!app) throw new NotFoundException('Application not found.');
    if (app.status !== 'In progress') throw new BadRequestException('Timers can only be used while the internship is In progress.');
    const task = await this.prisma.internshipTask.findFirst({
      where: { id: taskId, tenantId, postingId: app.postingId, OR: [{ applicationId: null }, { applicationId }] },
    });
    if (!task) throw new ForbiddenException('Task does not belong to this internship.');
    const open = await this.prisma.internshipTimeLog.findFirst({
      where: { applicationId, taskId, endedAt: null },
      orderBy: { startedAt: 'desc' },
    });
    if (!open) throw new BadRequestException('No active timer running on this task.');
    const now = new Date();
    const secs = Math.max(1, Math.round((now.getTime() - open.startedAt.getTime()) / 1000));
    await this.prisma.$transaction(async (tx) => {
      await tx.internshipTimeLog.update({ where: { id: open.id }, data: { endedAt: now, seconds: secs } });
      await tx.internshipTaskSubmission.upsert({
        where: { applicationId_taskId: { applicationId, taskId } },
        create: { tenantId, applicationId, taskId, trackedSeconds: secs, status: 'NOT_STARTED' },
        update: { trackedSeconds: { increment: secs } },
      });
    });
    return { secondsAdded: secs };
  }

  async addComment(tenantId: string, submissionId: string, message: string, authorType: string, authorId: string | null, authorName: string, user?: any) {
    if (!message || !String(message).trim()) throw new BadRequestException('Comment message is required.');
    const sub = await this.prisma.internshipTaskSubmission.findFirst({
      where: { id: submissionId, tenantId },
      include: { application: { select: { studentId: true, mentorStaffId: true } } },
    });
    if (!sub) throw new NotFoundException('Submission not found.');
    if (user) {
      await this.assertApplicationAccess(tenantId, sub.application, user, true);
    }
    return this.prisma.internshipTaskComment.create({
      data: { tenantId, submissionId, authorType, authorId, authorName, message: String(message).trim() },
    });
  }

  async upsertWeeklyLog(tenantId: string, appId: string, weekNo: number, dto: { hours: number; summary: string }, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: appId, tenantId, studentId: student.id } });
    if (!app) throw new NotFoundException('Application not found.');
    if (app.status !== 'In progress') throw new BadRequestException('Weekly logs can only be saved while the internship is in progress.');
    if (!Number.isInteger(weekNo) || weekNo < 1 || weekNo > 60) throw new BadRequestException('Invalid week number.');
    const hrs = Number(dto?.hours);
    if (!Number.isFinite(hrs) || hrs < 0 || hrs > 80) throw new BadRequestException('Hours must be between 0 and 80 for a week.');
    if (!String(dto?.summary || '').trim()) throw new BadRequestException('Please write a short summary of the work done this week.');
    const existing = await this.prisma.internshipWeeklyLog.findUnique({ where: { applicationId_weekNo: { applicationId: appId, weekNo } } });
    if (existing?.mentorNote) throw new BadRequestException('This weekly log has already been noted by your mentor and is locked.');
    return this.prisma.internshipWeeklyLog.upsert({
      where: { applicationId_weekNo: { applicationId: appId, weekNo } },
      create: { tenantId, applicationId: appId, weekNo, hours: Number(dto.hours || 0), summary: String(dto.summary || '').trim() },
      update: { hours: Number(dto.hours || 0), summary: String(dto.summary || '').trim() },
    });
  }

  async submitMidSelfReview(tenantId: string, appId: string, dto: { review: any }, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    // Accept plain text, or { achievements, challenges, nextPlan } from older clients.
    let reviewText = '';
    if (dto?.review && typeof dto.review === 'object') {
      const r = dto.review;
      reviewText = [
        r.achievements ? `Achievements: ${String(r.achievements).trim()}` : '',
        r.challenges ? `Challenges: ${String(r.challenges).trim()}` : '',
        r.nextPlan ? `Plan for second half: ${String(r.nextPlan).trim()}` : '',
      ].filter(Boolean).join('\n\n');
    } else {
      reviewText = String(dto?.review || '').trim();
    }
    if (reviewText.length < 20) throw new BadRequestException('Please write your self-review (at least a few sentences).');
    const ws = await this.buildWorkspacePayload(tenantId, appId);
    if (ws.application.studentId !== student.id) throw new ForbiddenException('Not your internship.');
    const gateIdx = ws.milestones.findIndex((m) => m.isMidpointGate);
    if (gateIdx !== -1) {
      const gateTasks = ws.milestones.slice(0, gateIdx + 1).flatMap((m) => m.tasks).filter((t) => t.approvalStatus === 'APPROVED');
      if (gateTasks.some((t) => t.submission?.status !== 'DONE')) {
        throw new BadRequestException('All tasks up to and including the midpoint gate milestone must be DONE before submitting midpoint self-review.');
      }
    }
    return this.prisma.internshipApplication.update({
      where: { id: appId },
      data: { midSelfReview: reviewText, midSelfReviewAt: new Date() },
    });
  }

  async submitFinalReport(tenantId: string, appId: string, dto: { fileId?: string; note?: string }, user: any) {
    const student = await this.getStudentByUser(tenantId, user);
    const ws = await this.buildWorkspacePayload(tenantId, appId);
    if (ws.application.studentId !== student.id) throw new ForbiddenException('Not your internship.');
    if (ws.application.status !== 'In progress') throw new BadRequestException('Final report can only be submitted while the internship is in progress.');
    const hasMidGate = (ws.milestones || []).some((m: any) => m.isMidpointGate);
    if (hasMidGate && ws.application.midGateStatus !== 'APPROVED') {
      throw new BadRequestException('Midpoint review must be approved before submitting the final report.');
    }
    if (!ws.certConditions.allTasksDone) {
      throw new BadRequestException('All approved tasks must be DONE before submitting the final report.');
    }
    if (!dto?.fileId && !String(dto?.note || '').trim()) {
      throw new BadRequestException('Attach your report file or add a report link / summary.');
    }
    return this.prisma.internshipApplication.update({
      where: { id: appId },
      data: { finalReportFileId: dto.fileId || null, finalReportNote: dto.note || null },
    });
  }

  // ================= STEP 5: MENTOR ACTIONS =================
  async getMentees(tenantId: string, user: any) {
    const staff = await this.getStaffByUser(tenantId, user);
    const apps = await this.prisma.internshipApplication.findMany({
      where: { tenantId, mentorStaffId: staff.id, status: { in: ['Offered', 'In progress', 'Completed'] } },
      include: {
        posting: true,
        student: { include: { program: true } },
        taskSubmissions: true,
        tasks: true,
      },
      orderBy: { updatedAt: 'desc' },
    });
    return apps.map((a) => {
      const done = a.taskSubmissions.filter((s) => s.status === 'DONE').length;
      const waiting = a.taskSubmissions.filter((s) => s.status === 'SUBMITTED' && s.mentorStatus === 'PENDING').length;
      return {
        ...a,
        doneCount: done,
        waitingReviewCount: waiting,
      };
    });
  }

  async mentorReviewSubmission(tenantId: string, subId: string, dto: { status: 'APPROVED' | 'REJECTED' | 'REOPENED'; score?: number; feedback?: string }, user: any) {
    const staff = await this.getStaffByUser(tenantId, user);
    const sub = await this.prisma.internshipTaskSubmission.findFirst({
      where: { id: subId, tenantId },
      include: { application: { include: { student: true } }, task: true },
    });
    if (!sub) throw new NotFoundException('Submission not found.');
    if (sub.application.mentorStaffId !== staff.id) throw new ForbiddenException('Only the assigned faculty mentor can review this submission.');
    if (!sub.submittedAt || sub.status === 'NOT_STARTED') {
      throw new BadRequestException('Cannot review a task before the student has submitted work.');
    }

    const mentorStatus = dto.status;
    const supAskedChanges = sub.supervisorStatus === 'CHANGES_REQUESTED';
    const nextOverall = mentorStatus === 'APPROVED'
      ? (supAskedChanges ? 'CHANGES_REQUESTED' : (sub.supervisorStatus === 'SIGNED_OFF' ? 'DONE' : 'SUBMITTED'))
      : 'CHANGES_REQUESTED';

    const updated = await this.prisma.internshipTaskSubmission.update({
      where: { id: subId },
      data: {
        mentorStatus,
        mentorScore: dto.score !== undefined && dto.score !== null ? Number(dto.score) : sub.mentorScore,
        mentorFeedback: dto.feedback ?? sub.mentorFeedback,
        mentorAt: new Date(),
        status: nextOverall,
      },
    });
    await this.notifyUser(tenantId, sub.application.student?.userId, `Task ${mentorStatus}`, `Your mentor reviewed "${sub.task.title}": ${mentorStatus}.`);
    return updated;
  }

  async decideCompanyTask(tenantId: string, taskId: string, decision: 'APPROVED' | 'REJECTED', reason: string | undefined, user: any) {
    const staff = await this.getStaffByUser(tenantId, user);
    const task = await this.prisma.internshipTask.findFirst({
      where: { id: taskId, tenantId, source: 'COMPANY' },
      include: { application: { include: { student: true } } },
    });
    if (!task || !task.application) throw new NotFoundException('Company task not found.');
    if (task.application.mentorStaffId !== staff.id) throw new ForbiddenException('Only the assigned mentor can approve/reject this company task.');
    if (decision === 'REJECTED' && (!reason || !String(reason).trim())) throw new BadRequestException('Reason is required when rejecting a company task.');

    const updated = await this.prisma.$transaction(async (tx) => {
      const t = await tx.internshipTask.update({
        where: { id: taskId },
        data: {
          approvalStatus: decision,
          approvedBy: staff.id,
          approvedAt: new Date(),
          rejectReason: decision === 'REJECTED' ? String(reason).trim() : null,
        },
      });
      if (decision === 'APPROVED') {
        await tx.internshipTaskSubmission.upsert({
          where: { applicationId_taskId: { applicationId: task.applicationId!, taskId } },
          create: { tenantId, applicationId: task.applicationId!, taskId, status: 'NOT_STARTED' },
          update: {},
        });
      }
      return t;
    });
    await this.notifyUser(tenantId, task.application.student?.userId, `Company Task ${decision}`, `Mentor ${decision.toLowerCase()} "${task.title}".`);
    return updated;
  }

  async decideMidpointGate(tenantId: string, appId: string, dto: { decision: 'APPROVE' | 'SEND_BACK'; note?: string }, user: any) {
    const staff = await this.getStaffByUser(tenantId, user);
    const ws = await this.buildWorkspacePayload(tenantId, appId);
    if (ws.application.mentorStaffId !== staff.id) throw new ForbiddenException('Only the assigned mentor can decide the midpoint gate.');

    if (dto.decision === 'APPROVE') {
      const gateIdx = ws.milestones.findIndex((m) => m.isMidpointGate);
      const gateTasks = (gateIdx !== -1 ? ws.milestones.slice(0, gateIdx + 1) : ws.milestones)
        .flatMap((m) => m.tasks)
        .filter((t) => t.approvalStatus === 'APPROVED');
      if (gateTasks.some((t) => t.submission?.status !== 'DONE')) {
        throw new BadRequestException('All gate tasks must be DONE (mentor approved + supervisor signed off).');
      }
      if (!ws.application.midSelfReviewAt) throw new BadRequestException('Student midpoint self-review is required first.');
      if (!ws.application.supervisorMidAt) throw new BadRequestException('Supervisor mid-review & rating is required first.');
    }

    const updated = await this.prisma.internshipApplication.update({
      where: { id: appId },
      data: {
        midGateStatus: dto.decision === 'APPROVE' ? 'APPROVED' : 'SENT_BACK',
        midGateBy: staff.id,
        midGateAt: new Date(),
        midGateNote: dto.note || null,
      },
    });
    await this.notifyUser(tenantId, ws.application.student?.userId, `Midpoint Gate ${dto.decision === 'APPROVE' ? 'Approved' : 'Sent Back'}`, dto.note || 'Check your workspace.');
    return updated;
  }

  async noteWeeklyLog(tenantId: string, logId: string, note: string, user: any) {
    const staff = await this.getStaffByUser(tenantId, user);
    const log = await this.prisma.internshipWeeklyLog.findFirst({ where: { id: logId, tenantId }, include: { application: true } });
    if (!log) throw new NotFoundException('Weekly log not found.');
    if (log.application.mentorStaffId !== staff.id) throw new ForbiddenException('Only the assigned mentor can note this weekly log.');
    return this.prisma.internshipWeeklyLog.update({ where: { id: logId }, data: { mentorNote: String(note || '').trim() } });
  }

  async submitFinalRubric(tenantId: string, appId: string, dto: { rubric: Record<string, number>; vivaScore: number; reportScore: number; remarks?: string }, user: any) {
    const staff = await this.getStaffByUser(tenantId, user);
    const ws = await this.buildWorkspacePayload(tenantId, appId);
    if (ws.application.mentorStaffId !== staff.id) throw new ForbiddenException('Only the assigned mentor can submit final grading.');
    if (ws.application.certificateNumber && !ws.application.certificateRevokedAt) {
      throw new BadRequestException('Cannot modify grading after a valid certificate has been issued.');
    }
    if (!ws.certConditions.allTasksDone) throw new BadRequestException('All tasks must be DONE before grading.');
    const postingEnd = ws.application.posting?.endDate ? new Date(ws.application.posting.endDate) : null;
    if (postingEnd && postingEnd.getTime() > Date.now() && !ws.certConditions.allTasksDone) {
      throw new BadRequestException('Final grading can only be submitted after all tasks are done or the internship end date is reached.');
    }
    if (!ws.application.finalReportFileId && !ws.application.finalReportNote) throw new BadRequestException('Student final report must be submitted first.');
    if (!ws.application.supervisorFinalSignedAt) throw new BadRequestException('Supervisor final sign-off must be submitted first.');

    const grading = await this.getGradingSettings(tenantId);
    const w = grading.weights;
    const rubricVals = Object.values(dto.rubric || {}).map(Number).filter((n) => Number.isFinite(n));
    const R = rubricVals.length > 0 ? rubricVals.reduce((a, b) => a + b, 0) / rubricVals.length : 0;

    const supEval: any = ws.application.supervisorFinalEvalJson || {};
    const supRatings = ['attendance', 'technical', 'teamwork', 'communication'].map((k) => Number(supEval[k])).filter((n) => n >= 1 && n <= 5);
    const S = supRatings.length > 0 ? (supRatings.reduce((a, b) => a + b, 0) / supRatings.length) * 20 : 0;

    const allSubs = ws.milestones.flatMap((m) => m.tasks).map((t) => t.submission).filter(Boolean);
    const taskScores = allSubs.flatMap((s: any) => [s.mentorScore, s.supervisorScore]).filter((n) => n !== null && n !== undefined).map(Number);
    const hasTasks = taskScores.length > 0;
    const T = hasTasks ? taskScores.reduce((a, b) => a + b, 0) / taskScores.length : 0;
    const wR = hasTasks ? Number(w.rubric) : Number(w.rubric) + Number(w.taskScores);
    const wT = hasTasks ? Number(w.taskScores) : 0;

    const V = Number(dto.vivaScore || 0);
    const P = Number(dto.reportScore || 0);
    const finalScore = Number(((wR * R + Number(w.supervisorFinal) * S + wT * T + Number(w.viva) * V + Number(w.report) * P) / 100).toFixed(2));
    const matchedBand = (grading.bands as any[]).sort((a, b) => b.min - a.min).find((b) => finalScore >= b.min);
    const finalGrade = matchedBand?.grade || 'B';

    return this.prisma.internshipApplication.update({
      where: { id: appId },
      data: {
        rubricJson: dto.rubric || {},
        vivaScore: Math.round(V),
        reportScore: Math.round(P),
        finalScore,
        finalGrade,
        mentorRemarks: dto.remarks || null,
        rubricSubmittedAt: new Date(),
        auditStatus: 'PENDING',
      },
    });
  }

  // ================= STEP 6: EXTERNAL SUPERVISOR PORTAL =================
  async inviteSupervisor(tenantId: string, appId: string, dto: { name: string; email: string; phone?: string; designation?: string }, user: any) {
    const app = await this.prisma.internshipApplication.findFirst({
      where: { id: appId, tenantId },
      include: { posting: true, student: true, mentor: true },
    });
    if (!app) throw new NotFoundException('Application not found.');
    const role = String(user?.role || '').toUpperCase();
    if (role === 'FACULTY') {
      const staff = await this.getStaffByUser(tenantId, user);
      if (app.mentorStaffId !== staff.id) throw new ForbiddenException('Faculty can only invite supervisors for their own mentees.');
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);
    const baseEnd = app.posting.endDate ? new Date(app.posting.endDate) : new Date();
    const expiresAt = new Date(baseEnd.getTime() + 30 * 86400000);

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.internshipSupervisorToken.updateMany({
        where: { applicationId: appId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return tx.internshipSupervisorToken.create({
        data: {
          tenantId,
          applicationId: appId,
          tokenHash,
          supervisorName: String(dto.name || '').trim(),
          supervisorEmail: String(dto.email || '').trim(),
          supervisorPhone: dto.phone ? String(dto.phone).trim() : null,
          supervisorDesignation: dto.designation ? String(dto.designation).trim() : null,
          expiresAt,
        },
      });
    });

    await this.notifyUser(tenantId, app.student?.userId, 'Supervisor Invited', `Industry supervisor ${created.supervisorName} was invited.`);
    await this.notifyUser(tenantId, app.mentor?.userId, 'Supervisor Invited', `Supervisor link issued for ${app.student.firstName}.`);
    return { tokenId: created.id, supervisorLinkToken: rawToken, expiresAt: formatDateDDMMYYYY(expiresAt) };
  }

  async revokeSupervisorToken(tenantId: string, tokenId: string) {
    const tok = await this.prisma.internshipSupervisorToken.findFirst({ where: { id: tokenId, tenantId } });
    if (!tok) throw new NotFoundException('Supervisor link not found.');
    return this.prisma.internshipSupervisorToken.update({ where: { id: tokenId }, data: { revokedAt: new Date() } });
  }

  private async validateSupervisorToken(rawToken: string, action: string, targetId?: string, ip?: string) {
    if (!rawToken) throw new UnauthorizedException('Supervisor token is required.');
    const tok = await this.prisma.internshipSupervisorToken.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      include: { application: true },
    });
    if (!tok || tok.revokedAt || tok.expiresAt < new Date()) {
      throw new UnauthorizedException('This supervisor link is no longer valid.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.internshipSupervisorToken.update({ where: { id: tok.id }, data: { lastUsedAt: new Date() } });
      await tx.internshipSupervisorAction.create({
        data: { tenantId: tok.tenantId, applicationId: tok.applicationId, tokenId: tok.id, action, targetId: targetId || null, ip: ip || null },
      });
    });
    return tok;
  }

  async getSupervisorPortal(rawToken: string, ip?: string) {
    const tok = await this.validateSupervisorToken(rawToken, 'VIEW_PORTAL', undefined, ip);
    return this.buildWorkspacePayload(tok.tenantId, tok.applicationId);
  }

  async supervisorSignOff(rawToken: string, subId: string, dto: { decision: 'SIGN_OFF' | 'CHANGES'; score?: number; feedback?: string }, ip?: string) {
    const tok = await this.validateSupervisorToken(rawToken, `SIGN_OFF_${dto.decision}`, subId, ip);
    if (tok.application.supervisorFinalSignedAt) throw new BadRequestException('Portal is read-only after final sign-off.');

    const sub = await this.prisma.internshipTaskSubmission.findFirst({
      where: { id: subId, tenantId: tok.tenantId, applicationId: tok.applicationId },
      include: { task: true },
    });
    if (!sub) throw new ForbiddenException('Submission does not belong to this student.');
    if (!sub.submittedAt || sub.status === 'NOT_STARTED') {
      throw new BadRequestException('Cannot sign off a task before the student has submitted work.');
    }
    if (dto.decision === 'CHANGES' && (!dto.feedback || !String(dto.feedback).trim())) {
      throw new BadRequestException('Feedback reason is required when asking for changes.');
    }

    if (dto.score !== undefined && dto.score !== null) {
      const sc = Number(dto.score);
      if (!Number.isFinite(sc) || sc < 0 || sc > 100) {
        throw new BadRequestException('Supervisor score must be between 0 and 100.');
      }
    }
    const supervisorStatus = dto.decision === 'SIGN_OFF' ? 'SIGNED_OFF' : 'CHANGES_REQUESTED';
    const mentorAskedChanges = ['REJECTED', 'REOPENED', 'CHANGES_REQUESTED'].includes(String(sub.mentorStatus || ''));
    const nextOverall = supervisorStatus === 'SIGNED_OFF'
      ? (mentorAskedChanges ? 'CHANGES_REQUESTED' : (sub.mentorStatus === 'APPROVED' ? 'DONE' : 'SUBMITTED'))
      : 'CHANGES_REQUESTED';

    return this.prisma.internshipTaskSubmission.update({
      where: { id: subId },
      data: {
        supervisorStatus,
        supervisorScore: dto.score !== undefined && dto.score !== null ? Number(dto.score) : sub.supervisorScore,
        supervisorFeedback: dto.feedback ?? sub.supervisorFeedback,
        supervisorAt: new Date(),
        status: nextOverall,
      },
    });
  }

  async supervisorAddCompanyTask(rawToken: string, dto: any, ip?: string) {
    const tok = await this.validateSupervisorToken(rawToken, 'ADD_COMPANY_TASK', undefined, ip);
    if (tok.application.supervisorFinalSignedAt) throw new BadRequestException('Portal is read-only after final sign-off.');

    const posting = await this.prisma.internshipPosting.findUnique({ where: { id: tok.application.postingId } });
    if (!posting?.allowCompanyTasks) throw new ForbiddenException('Company tasks are not enabled for this internship posting.');

    const milestone = await this.prisma.internshipMilestone.findFirst({
      where: { id: dto.milestoneId, tenantId: tok.tenantId, postingId: tok.application.postingId },
    });
    if (!milestone) throw new BadRequestException('Selected milestone does not belong to this internship posting.');

    const existingCount = await this.prisma.internshipTask.count({
      where: { applicationId: tok.applicationId, source: 'COMPANY' },
    });
    if (existingCount >= Number(posting.maxCompanyTasks || 5)) {
      throw new BadRequestException(`Maximum ${posting.maxCompanyTasks} company tasks allowed per student.`);
    }

    return this.prisma.internshipTask.create({
      data: {
        tenantId: tok.tenantId,
        postingId: tok.application.postingId,
        milestoneId: dto.milestoneId,
        applicationId: tok.applicationId,
        title: String(dto.title || '').trim(),
        description: dto.description || null,
        expectedOutput: dto.expectedOutput || null,
        estimatedHours: Number(dto.estimatedHours ?? 4),
        submissionType: ['FILE', 'LINK', 'TEXT', 'VIDEO'].includes(String(dto.submissionType || '').toUpperCase())
          ? String(dto.submissionType).toUpperCase()
          : 'FILE',
        source: 'COMPANY',
        approvalStatus: 'PENDING',
        createdByName: tok.supervisorName || 'External Supervisor',
      },
    });
  }

  async supervisorAddComment(rawToken: string, subId: string, message: string, ip?: string) {
    const tok = await this.validateSupervisorToken(rawToken, 'COMMENT', subId, ip);
    const sub = await this.prisma.internshipTaskSubmission.findFirst({ where: { id: subId, applicationId: tok.applicationId } });
    if (!sub) throw new ForbiddenException('Submission does not belong to this student.');
    return this.addComment(tok.tenantId, subId, message, 'SUPERVISOR', tok.id, tok.supervisorName || 'Supervisor');
  }

  async supervisorMidReview(rawToken: string, dto: { rating: number; review: string }, ip?: string) {
    const tok = await this.validateSupervisorToken(rawToken, 'MID_REVIEW', undefined, ip);
    const rating = Math.max(1, Math.min(5, Number(dto.rating || 3)));
    return this.prisma.internshipApplication.update({
      where: { id: tok.applicationId },
      data: { supervisorMidRating: rating, supervisorMidReview: String(dto.review || '').trim(), supervisorMidAt: new Date() },
    });
  }

  async supervisorFinalSignoff(rawToken: string, dto: { attendance: number; technical: number; teamwork: number; communication: number; statement: string }, ip?: string) {
    const tok = await this.validateSupervisorToken(rawToken, 'FINAL_SIGNOFF', undefined, ip);
    if (!dto?.statement || !String(dto.statement).trim()) throw new BadRequestException('Completion statement is required.');
    const evalJson = {
      attendance: Math.max(1, Math.min(5, Number(dto.attendance || 5))),
      technical: Math.max(1, Math.min(5, Number(dto.technical || 5))),
      teamwork: Math.max(1, Math.min(5, Number(dto.teamwork || 5))),
      communication: Math.max(1, Math.min(5, Number(dto.communication || 5))),
      statement: String(dto.statement).trim(),
      submittedAt: new Date().toISOString(),
    };
    return this.prisma.internshipApplication.update({
      where: { id: tok.applicationId },
      data: { supervisorFinalEvalJson: evalJson, supervisorFinalSignedAt: new Date() },
    });
  }

  // ================= STEP 7: TPO PROGRESS, AUDIT, CERTIFICATE & PUBLIC VERIFY =================
  async getPostingProgress(tenantId: string, postingId: string) {
    const [apps, templateTaskCount] = await Promise.all([
      this.prisma.internshipApplication.findMany({
        where: { tenantId, postingId, status: { in: ['In progress', 'Completed'] } },
        include: {
          student: { select: { id: true, rollNumber: true, firstName: true, lastName: true } },
          mentor: { select: { id: true, firstName: true, lastName: true } },
          taskSubmissions: true,
          tasks: { where: { approvalStatus: 'APPROVED' }, select: { id: true } },
          supervisorTokens: {
            where: { revokedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              id: true,
              supervisorName: true,
              supervisorEmail: true,
              supervisorPhone: true,
              supervisorDesignation: true,
              expiresAt: true,
              revokedAt: true,
              lastUsedAt: true,
            },
          },
          weeklyLogs: true,
        },
      }),
      this.prisma.internshipTask.count({
        where: { tenantId, postingId, applicationId: null, approvalStatus: 'APPROVED' },
      }),
    ]);
    return apps.map((a) => {
      const total = Math.max(1, templateTaskCount + (a.tasks?.length || 0));
      const done = a.taskSubmissions.filter((s) => s.status === 'DONE').length;
      const loggedSec = a.taskSubmissions.reduce((acc, s) => acc + Number(s.trackedSeconds || 0), 0);
      const logHrs = a.weeklyLogs.reduce((acc, w) => acc + Number(w.hours || 0), 0);
      const totalHours = Math.round((loggedSec > 0 ? loggedSec / 3600 : logHrs) * 10) / 10;
      const studentName = a.student
        ? `${a.student.firstName || ''} ${a.student.lastName || ''}`.trim() + (a.student.rollNumber ? ` (${a.student.rollNumber})` : '')
        : '—';
      const midpointGateStatus =
        a.midGateStatus && a.midGateStatus !== 'PENDING'
          ? a.midGateStatus
          : a.supervisorMidAt
            ? 'Pending Mentor'
            : a.midSelfReviewAt
              ? 'Pending Review'
              : 'Not Reached';
      return {
        ...a,
        studentName,
        totalHours,
        midpointGateStatus,
        totalTasks: templateTaskCount + (a.tasks?.length || 0),
        completedTasks: done,
        progressPct: Math.min(100, Math.round((done / total) * 100)),
        supervisorToken: a.supervisorTokens[0] || null,
      };
    });
  }

  async getAuditQueue(tenantId: string) {
    const apps = await this.prisma.internshipApplication.findMany({
      where: { tenantId, rubricSubmittedAt: { not: null } },
      include: {
        posting: true,
        student: { include: { program: true } },
        mentor: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: { rubricSubmittedAt: 'desc' },
    });
    const out = [];
    for (const a of apps) {
      const ws = await this.buildWorkspacePayload(tenantId, a.id);
      out.push({ application: a, certConditions: ws.certConditions });
    }
    return out;
  }

  async auditApplication(tenantId: string, appId: string, dto: { decision: 'APPROVE' | 'SEND_BACK'; note?: string }, user: any) {
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: appId, tenantId }, include: { mentor: true } });
    if (!app) throw new NotFoundException('Application not found.');
    if (dto.decision === 'APPROVE' && !app.rubricSubmittedAt) {
      throw new BadRequestException('Mentor final rubric must be submitted before approving TPO audit.');
    }
    const userId = user?.id || user?.userId || user?.sub || null;
    const status = dto.decision === 'APPROVE' ? 'APPROVED' : 'SENT_BACK';
    const updated = await this.prisma.internshipApplication.update({
      where: { id: appId },
      data: { auditStatus: status, auditBy: userId, auditAt: new Date(), auditNote: dto.note || null },
    });
    if (status === 'SENT_BACK') {
      await this.notifyUser(tenantId, app.mentor?.userId, 'TPO Audit Sent Back', dto.note || 'Please review grading and resubmit.');
    }
    return updated;
  }

  async issueCertificate(tenantId: string, appId: string, user: any) {
    const ws = await this.buildWorkspacePayload(tenantId, appId);
    if (ws.application.certificateNumber && !ws.application.certificateRevokedAt) {
      throw new ConflictException(`Certificate ${ws.application.certificateNumber} has already been issued.`);
    }
    const c = ws.certConditions;
    if (!c.allMet) {
      throw new BadRequestException('All 5 certificate conditions must be satisfied (all tasks DONE, midpoint approved, supervisor final sign-off, rubric submitted, TPO audit approved).');
    }

    const year = new Date().getFullYear();
    const prefix = `INT/${year}/`;
    const existing = await this.prisma.internshipApplication.findMany({
      where: { tenantId, certificateNumber: { startsWith: prefix } },
      select: { certificateNumber: true },
    });
    let maxSeq = 0;
    for (const e of existing) {
      const n = parseInt(String(e.certificateNumber).slice(prefix.length), 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
    const certificateNumber = `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
    const rawCode = generateVerificationCode(appId, certificateNumber);
    const codeHash = hashToken(rawCode);

    const updated = await this.prisma.internshipApplication.update({
      where: { id: appId },
      data: {
        status: 'Completed',
        creditsEarned: ws.application.posting.credits ?? 0,
        certificateNumber,
        certificateIssuedAt: new Date(),
        certificateCodeHash: codeHash,
        certificateRevokedAt: null,
        certificateRevokedReason: null,
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'Placements & Internships',
      subModule: 'Certificates',
      action: 'APPROVE',
      recordId: appId,
      recordLabel: `Issued internship certificate ${certificateNumber}`,
    });

    await this.notifyUser(tenantId, ws.application.student?.userId, 'Internship Certificate Issued', `Certificate ${certificateNumber} is ready for download.`);
    return { certificateNumber, verificationCode: rawCode, application: updated };
  }

  async revokeCertificate(tenantId: string, appId: string, reason: string) {
    if (!reason || !String(reason).trim()) throw new BadRequestException('Revocation reason is required.');
    const app = await this.prisma.internshipApplication.findFirst({ where: { id: appId, tenantId }, include: { student: true } });
    if (!app || !app.certificateNumber) throw new NotFoundException('Issued certificate not found.');
    const updated = await this.prisma.internshipApplication.update({
      where: { id: appId },
      data: { certificateRevokedAt: new Date(), certificateRevokedReason: String(reason).trim() },
    });
    await this.notifyUser(tenantId, app.student?.userId, 'Internship Certificate Revoked', `Certificate ${app.certificateNumber} was revoked: ${reason}`);
    return updated;
  }

  async downloadCertificateHtml(tenantId: string, appId: string, res: any, user?: any) {
    const app = await this.prisma.internshipApplication.findFirst({
      where: { id: appId, tenantId },
      include: { tenant: true, posting: true, student: { include: { program: true } } },
    });
    if (!app || !app.certificateNumber) throw new NotFoundException('Certificate not yet issued.');
    if (user) {
      await this.assertApplicationAccess(tenantId, app, user, true);
    }
    const verificationCode = generateVerificationCode(app.id, app.certificateNumber);
    const frontendBase = process.env.FRONTEND_URL || '';
    const verifyUrl = `${frontendBase}/unilms/verify-certificate?code=${verificationCode}`;
    const qrImgUrl = await generateQrDataUri(verifyUrl, 110);
    const statusText = app.certificateRevokedAt ? `REVOKED (${app.certificateRevokedReason})` : 'VALID';
    const html = `<!doctype html><html><body style="font-family:sans-serif;padding:40px;border:8px double #4F46E5;max-width:760px;margin:24px auto;">
      <h1 style="margin:0;color:#1E1B4B;">${app.tenant.name} — Internship Completion Certificate</h1>
      <p style="color:#6B7280;">Certificate No: <strong>${app.certificateNumber}</strong> | Status: <strong>${statusText}</strong></p>
      <hr/>
      <p>This certifies that <strong>${app.student.firstName} ${app.student.lastName || ''}</strong> (Roll No: <strong>${app.student.rollNumber}</strong>, ${app.student.program?.name || ''}) successfully completed an internship as <strong>${app.posting.roleTitle}</strong> at <strong>${app.posting.companyName}</strong>.</p>
      <p>Duration: <strong>${formatDateDDMMYYYY(app.startedAt || app.posting.startDate)}</strong> to <strong>${formatDateDDMMYYYY(app.posting.endDate || app.certificateIssuedAt)}</strong></p>
      <p>Final Score: <strong>${app.finalScore ?? '-'}%</strong> | Grade: <strong>${app.finalGrade ?? '-'}</strong> | Credits Earned: <strong>${app.creditsEarned ?? '-'}</strong></p>
      <p>Issued On: <strong>${formatDateDDMMYYYY(app.certificateIssuedAt)}</strong></p>
      <hr/>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px;">
        <div>
          <p style="margin:0 0 4px;">Verification Code: <strong style="letter-spacing:1px;">${verificationCode}</strong></p>
          <p style="margin:0;font-size:12px;color:#4B5563;">Verify at: <a href="${verifyUrl}">${verifyUrl}</a></p>
        </div>
        <img src="${qrImgUrl}" alt="Certificate QR" width="110" height="110" style="border:1px solid #E5E7EB;padding:4px;" />
      </div>
    </body></html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(html);
  }

  async verifyCertificatePublic(code: string) {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) throw new BadRequestException('Verification code is required.');
    const app = await this.prisma.internshipApplication.findFirst({
      where: { certificateCodeHash: hashToken(clean) },
      include: { tenant: true, posting: true, student: { include: { program: true } } },
    });
    if (!app) throw new NotFoundException('No certificate found for this verification code.');
    return {
      status: app.certificateRevokedAt ? 'Revoked' : 'Valid',
      revokedReason: app.certificateRevokedReason || null,
      certificateNumber: app.certificateNumber,
      studentName: `${app.student.firstName} ${app.student.lastName || ''}`.trim(),
      rollNumber: app.student.rollNumber,
      program: app.student.program?.name || '',
      institution: app.tenant.name,
      company: app.posting.companyName,
      role: app.posting.roleTitle,
      grade: app.finalGrade,
      finalScore: app.finalScore ? Number(app.finalScore) : null,
      issuedAt: formatDateDDMMYYYY(app.certificateIssuedAt),
    };
  }
}
