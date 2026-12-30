import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';

export function maskPii(value?: string | null): string | null {
  if (!value) return null;
  const s = String(value).trim();
  if (s.length <= 4) return 'XXXX';
  return 'X'.repeat(s.length - 4) + s.slice(-4);
}

const DEFAULT_RETENTION_RULES = [
  { dataType: 'APPLICATION_NOT_ENROLLED', keepMonths: 24, action: 'ANONYMISE' },
  { dataType: 'VISITOR_PASS', keepMonths: 6, action: 'DELETE' },
  { dataType: 'CALL_LOG', keepMonths: 12, action: 'DELETE' },
  { dataType: 'ENQUIRY', keepMonths: 24, action: 'ANONYMISE' },
  { dataType: 'AUDIT_LOG', keepMonths: 60, action: 'ANONYMISE' },
];

@Injectable()
export class DpdpService implements OnModuleInit, OnModuleDestroy {
  private retentionTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly auditService?: AuditService,
  ) {}

  onModuleInit() {
    // Check hourly; run once per IST day at/after 02:00 IST with an AuditLog guard to prevent duplicate runs across PM2 instances
    this.retentionTimer = setInterval(() => {
      this.runScheduledRetentionIfDue().catch(() => {});
    }, 60 * 60 * 1000);
  }

  private async runScheduledRetentionIfDue() {
    const nowIst = new Date(Date.now() + 330 * 60 * 1000);
    if (nowIst.getUTCHours() < 2) return;
    const istDayStart = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate()) - 330 * 60 * 1000);
    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    for (const t of tenants) {
      const alreadyRan = await this.prisma.auditLog.findFirst({
        where: { tenantId: t.id, module: 'DPDP', subModule: 'Retention Job', performedAt: { gte: istDayStart } },
        select: { id: true },
      });
      if (!alreadyRan) {
        await this.runRetentionForTenant(t.id);
      }
    }
  }

  onModuleDestroy() {
    if (this.retentionTimer) clearInterval(this.retentionTimer);
  }

  private async runRetentionAllTenants() {
    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    for (const t of tenants) {
      await this.runRetentionForTenant(t.id);
    }
  }

  async getActiveNotice(tenantId: string) {
    return this.prisma.privacyNotice.findFirst({
      where: { tenantId, active: true },
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  async listNotices(tenantId: string) {
    return this.prisma.privacyNotice.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createNotice(tenantId: string, body: any) {
    const version = String(body?.version || '').trim();
    const title = String(body?.title || '').trim();
    const noticeBody = String(body?.body || '').trim();
    if (!version || !title || !noticeBody) {
      throw new BadRequestException('version, title and body are required.');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.privacyNotice.updateMany({
        where: { tenantId, active: true },
        data: { active: false },
      });
      return tx.privacyNotice.create({
        data: {
          tenantId,
          version,
          title,
          body: noticeBody,
          effectiveFrom: body?.effectiveFrom ? new Date(body.effectiveFrom) : new Date(),
          active: true,
        },
      });
    });
  }

  async getDpoContact(tenantId: string) {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { dpoContact: true, name: true },
    });
    return t?.dpoContact || { name: '', email: '', phone: '' };
  }

  async updateDpoContact(tenantId: string, body: any) {
    const contact = {
      name: String(body?.name || '').trim(),
      email: String(body?.email || '').trim(),
      phone: String(body?.phone || '').trim(),
    };
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { dpoContact: contact as any },
    });
    return contact;
  }

  private resolveSubjectFromUser(user: any): { subjectType: string; subjectId: string } {
    const role = String(user?.role || '').toUpperCase();
    const userId = user?.id || user?.userId || user?.sub;
    if (role === 'STUDENT') return { subjectType: 'STUDENT', subjectId: userId };
    if (role === 'PARENT') return { subjectType: 'PARENT', subjectId: userId };
    return { subjectType: 'STAFF', subjectId: userId };
  }

  async getMyConsent(tenantId: string, user: any) {
    const { subjectType, subjectId } = this.resolveSubjectFromUser(user);
    const [notice, latestConsent] = await Promise.all([
      this.getActiveNotice(tenantId),
      this.prisma.consentRecord.findFirst({
        where: { tenantId, subjectType, subjectId },
        orderBy: { givenAt: 'desc' },
      }),
    ]);

    const needsConsent = Boolean(
      notice && (!latestConsent || latestConsent.noticeVersion !== notice.version || latestConsent.withdrawnAt),
    );

    return { notice, latestConsent, needsConsent };
  }

  async recordConsent(tenantId: string, body: any, user: any, ip?: string, userAgent?: string) {
    const notice = await this.getActiveNotice(tenantId);
    const noticeVersion = String(body?.noticeVersion || notice?.version || '1.0');
    const resolved = user
      ? this.resolveSubjectFromUser(user)
      : {
          subjectType: String(body?.subjectType || 'APPLICANT').toUpperCase(),
          subjectId: String(body?.subjectId || ''),
        };

    if (!resolved.subjectId) {
      throw new BadRequestException('subjectId is required.');
    }

    let givenBy = String(body?.givenBy || 'SELF').toUpperCase();
    if (body?.dob) {
      const dob = new Date(body.dob);
      if (!Number.isNaN(dob.getTime())) {
        const ageYears = (Date.now() - dob.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
        if (ageYears < 18) givenBy = 'GUARDIAN';
      }
    }

    const purposes = {
      academic: true,
      photos: Boolean(body?.purposes?.photos),
      marketing: Boolean(body?.purposes?.marketing),
    };

    return this.prisma.consentRecord.create({
      data: {
        tenantId,
        subjectType: resolved.subjectType,
        subjectId: resolved.subjectId,
        noticeVersion,
        purposes: purposes as any,
        givenBy,
        guardianId: body?.guardianId ? String(body.guardianId) : null,
        ip: ip || null,
        userAgent: userAgent ? String(userAgent).slice(0, 490) : null,
      },
    });
  }

  async withdrawConsent(tenantId: string, body: any, user: any) {
    const { subjectType, subjectId } = this.resolveSubjectFromUser(user);
    const latest = await this.prisma.consentRecord.findFirst({
      where: { tenantId, subjectType, subjectId, withdrawnAt: null },
      orderBy: { givenAt: 'desc' },
    });
    if (!latest) throw new NotFoundException('Active consent record not found.');

    if (body?.withdrawAll) {
      return this.prisma.consentRecord.update({
        where: { id: latest.id },
        data: { withdrawnAt: new Date() },
      });
    }

    const currPurposes = (latest.purposes as any) || { academic: true };
    const updatedPurposes = {
      ...currPurposes,
      academic: true, // mandatory for institutional/legal academic records
      photos: body?.photos !== undefined ? Boolean(body.photos) : false,
      marketing: body?.marketing !== undefined ? Boolean(body.marketing) : false,
    };
    return this.prisma.consentRecord.update({
      where: { id: latest.id },
      data: { purposes: updatedPurposes as any },
    });
  }

  async getMyRequests(tenantId: string, user: any) {
    const { subjectId } = this.resolveSubjectFromUser(user);
    return this.prisma.dataRequest.findMany({
      where: { tenantId, requesterId: subjectId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createDataRequest(tenantId: string, body: any, user: any) {
    const { subjectType, subjectId } = this.resolveSubjectFromUser(user);
    const type = String(body?.type || '').toUpperCase();
    if (!['ACCESS', 'CORRECTION', 'ERASURE', 'WITHDRAW_CONSENT'].includes(type)) {
      throw new BadRequestException('Invalid request type.');
    }
    const dueBy = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    return this.prisma.dataRequest.create({
      data: {
        tenantId,
        requesterType: subjectType,
        requesterId: subjectId,
        type,
        details: body?.details ? String(body.details).trim() : null,
        status: 'OPEN',
        dueBy,
      },
    });
  }

  async listAllRequests(tenantId: string, query: any) {
    const where: any = { tenantId };
    if (query?.status) where.status = String(query.status).toUpperCase();
    if (query?.type) where.type = String(query.type).toUpperCase();
    return this.prisma.dataRequest.findMany({
      where,
      orderBy: [{ status: 'asc' }, { dueBy: 'asc' }],
    });
  }

  async buildAccessBundle(tenantId: string, requesterType: string, requesterId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: requesterId, tenantId },
      select: { id: true, name: true, email: true, role: true, createdAt: true },
    });

    if (requesterType === 'STUDENT') {
      const student = await this.prisma.studentProfile.findFirst({
        where: { tenantId, userId: requesterId },
        include: {
          program: { select: { name: true, code: true } },
          cohort: { select: { name: true } },
          invoices: { select: { invoiceNumber: true, totalAmount: true, paidAmount: true, status: true } },
          examMarks: { select: { marksObtained: true, maxMarks: true, grade: true } },
          periodAttendances: { select: { status: true, createdAt: true }, take: 50 },
        },
      });
      return { exportedAt: new Date().toISOString(), user, student };
    }

    if (requesterType === 'STAFF') {
      const staff = await this.prisma.staffProfile.findFirst({
        where: { tenantId, userId: requesterId },
        include: {
          payslips: { select: { basicSalary: true, netSalary: true, status: true, createdAt: true }, take: 24 },
        },
      });
      return {
        exportedAt: new Date().toISOString(),
        user,
        staff: staff
          ? {
              ...staff,
              panNumber: maskPii(staff.panNumber),
              bankAccount: maskPii(staff.bankAccount),
            }
          : null,
      };
    }

    return { exportedAt: new Date().toISOString(), user };
  }

  async processRequest(tenantId: string, id: string, body: any, user: any) {
    const reqRow = await this.prisma.dataRequest.findFirst({ where: { id, tenantId } });
    if (!reqRow) throw new NotFoundException('Data request not found.');

    const handlerId = user?.id || user?.userId || user?.sub || null;
    const status = String(body?.status || 'DONE').toUpperCase();
    if (!['OPEN', 'IN_PROGRESS', 'DONE', 'REJECTED'].includes(status)) {
      throw new BadRequestException('Invalid status.');
    }

    let accessBundle: any = null;
    let resolution = body?.resolution ? String(body.resolution).trim() : null;

    if (status === 'DONE' && reqRow.type === 'ACCESS') {
      accessBundle = await this.buildAccessBundle(tenantId, reqRow.requesterType, reqRow.requesterId);
      resolution = resolution || 'Personal data export generated.';
    }

    if (status === 'DONE' && reqRow.type === 'ERASURE') {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.updateMany({
          where: { id: reqRow.requesterId, tenantId },
          data: {
            name: 'Erased user',
            email: `erased-${reqRow.requesterId.slice(0, 8)}@erased.local`,
            status: 'inactive',
          },
        });

        // Remove uploaded personal files while retaining marks, degrees, and fee receipts
        await tx.storedFile.deleteMany({
          where: { tenantId, uploadedByUserId: reqRow.requesterId },
        });

        if (reqRow.requesterType === 'STUDENT') {
          const stu = await tx.studentProfile.findFirst({
            where: { tenantId, userId: reqRow.requesterId },
            select: { id: true },
          });
          await tx.studentProfile.updateMany({
            where: { tenantId, userId: reqRow.requesterId },
            data: {
              firstName: 'Erased',
              lastName: 'User',
              photoUrl: null,
              email: null,
              phone: null,
              dob: null,
              gender: null,
              aadharNumber: null,
              address: null,
              city: null,
              state: null,
              pincode: null,
              motherName: null,
              emergencyContact: null,
              parentName: null,
              parentPhone: null,
              parentEmail: null,
              apaarId: null,
            },
          });
          if (stu) {
            const parents = await tx.parentProfile.findMany({
              where: { tenantId, studentId: stu.id },
              select: { id: true, userId: true },
            });
            await tx.parentProfile.updateMany({
              where: { tenantId, studentId: stu.id },
              data: { fatherName: 'Erased user', motherName: null, phone: '0000000000', email: 'erased@erased.local' },
            });
            for (const p of parents) {
              if (p.userId) {
                await tx.user.updateMany({
                  where: { id: p.userId, tenantId },
                  data: {
                    name: 'Erased user',
                    email: `erased-parent-${p.userId.slice(0, 8)}@erased.local`,
                    status: 'inactive',
                  },
                });
              }
            }
          }
        } else if (reqRow.requesterType === 'STAFF') {
          await tx.staffProfile.updateMany({
            where: { tenantId, userId: reqRow.requesterId },
            data: {
              firstName: 'Erased',
              lastName: 'User',
              photoUrl: null,
              email: `erased-staff-${reqRow.requesterId.slice(0, 8)}@erased.local`,
              phone: null,
              panNumber: null,
              bankAccount: null,
              bankIfsc: null,
              uan: null,
              pfNumber: null,
              esiNumber: null,
              status: 'inactive',
            },
          });
        } else if (reqRow.requesterType === 'PARENT') {
          await tx.parentProfile.updateMany({
            where: { tenantId, userId: reqRow.requesterId },
            data: { fatherName: 'Erased user', motherName: null, phone: '0000000000', email: 'erased@erased.local' },
          });
        }
      });
      resolution = resolution || 'Personal fields, parent logins and uploaded files erased. Marks, degrees and fee receipts retained under Legal retention.';
    }

    const updated = await this.prisma.dataRequest.update({
      where: { id },
      data: {
        status,
        handledBy: handlerId,
        resolution,
        closedAt: ['DONE', 'REJECTED'].includes(status) ? new Date() : null,
      },
    });

    await this.auditService?.log({
      tenantId,
      module: 'DPDP',
      subModule: 'Data Requests',
      action: 'UPDATE',
      recordId: id,
      recordLabel: `DPDP ${reqRow.type} request marked ${status}`,
    });

    return { request: updated, accessBundle };
  }

  async getRetentionRules(tenantId: string) {
    const existing = await this.prisma.retentionRule.findMany({ where: { tenantId } });
    if (existing.length > 0) return existing;
    await this.prisma.retentionRule.createMany({
      data: DEFAULT_RETENTION_RULES.map((r) => ({ tenantId, ...r })),
      skipDuplicates: true,
    });
    return this.prisma.retentionRule.findMany({ where: { tenantId } });
  }

  async updateRetentionRules(tenantId: string, rules: any[]) {
    if (!Array.isArray(rules)) throw new BadRequestException('rules array is required.');
    for (const r of rules) {
      const dataType = String(r.dataType || '').toUpperCase();
      const keepMonths = Math.max(1, Number(r.keepMonths) || 12);
      const action = ['ANONYMISE', 'DELETE'].includes(String(r.action || '').toUpperCase())
        ? String(r.action).toUpperCase()
        : 'ANONYMISE';
      if (dataType === 'AUDIT_LOG') {
        if (action === 'DELETE') {
          throw new BadRequestException('Audit logs can only be anonymised, never deleted.');
        }
        if (keepMonths < 60) {
          throw new BadRequestException('Audit log retention cannot be below 5 years (60 months).');
        }
      }
      await this.prisma.retentionRule.upsert({
        where: { tenantId_dataType: { tenantId, dataType } },
        update: { keepMonths, action },
        create: { tenantId, dataType, keepMonths, action },
      });
    }
    await this.auditService?.log({
      tenantId,
      module: 'DPDP',
      subModule: 'RetentionRules',
      action: 'UPDATE',
      recordId: tenantId,
      newValue: { rulesCount: rules.length, types: rules.map((r) => String(r.dataType || '').toUpperCase()) },
    });
    return this.getRetentionRules(tenantId);
  }

  async runRetentionForTenant(tenantId: string) {
    const rules = await this.getRetentionRules(tenantId);
    const summary: Record<string, number> = {};

    for (const rule of rules) {
      const cutoff = new Date();
      cutoff.setMonth(cutoff.getMonth() - rule.keepMonths);
      let affected = 0;

      if (rule.dataType === 'VISITOR_PASS') {
        const res = await this.prisma.visitorPass.deleteMany({
          where: { tenantId, createdAt: { lt: cutoff } },
        });
        affected = res.count;
      } else if (rule.dataType === 'CALL_LOG') {
        const res = await this.prisma.frontOfficeCallLog.deleteMany({
          where: { tenantId, createdAt: { lt: cutoff } },
        });
        affected = res.count;
      } else if (rule.dataType === 'ENQUIRY') {
        if (rule.action === 'DELETE') {
          const res = await this.prisma.frontOfficeEnquiry.deleteMany({
            where: { tenantId, createdAt: { lt: cutoff } },
          });
          affected = res.count;
        } else {
          const res = await this.prisma.frontOfficeEnquiry.updateMany({
            where: { tenantId, createdAt: { lt: cutoff }, studentName: { not: 'Erased user' } },
            data: { studentName: 'Erased user', mobile: '0000000000', email: null },
          });
          affected = res.count;
        }
      } else if (rule.dataType === 'APPLICATION_NOT_ENROLLED') {
        const res = await this.prisma.application.updateMany({
          where: {
            tenantId,
            createdAt: { lt: cutoff },
            status: { notIn: ['Enrolled', 'ENROLLED'] },
            fullName: { not: 'Erased user' },
          },
          data: { fullName: 'Erased user', email: 'erased@erased.local', phone: '0000000000' },
        });
        affected = res.count;
      } else if (rule.dataType === 'AUDIT_LOG') {
        const minCutoff = new Date();
        minCutoff.setMonth(minCutoff.getMonth() - Math.max(60, rule.keepMonths));
        const effectiveCutoff = cutoff < minCutoff ? cutoff : minCutoff;
        const res = await this.prisma.auditLog.updateMany({
          where: { tenantId, performedAt: { lt: effectiveCutoff }, ipAddress: { not: 'anonymised' } },
          data: { ipAddress: 'anonymised', userAgent: null, performedBy: 'Anonymised' },
        });
        affected = res.count;
      }

      summary[rule.dataType] = affected;
    }

    await this.auditService?.log({
      tenantId,
      module: 'DPDP',
      subModule: 'Retention Job',
      action: 'UPDATE',
      recordId: `retention-${Date.now()}`,
      recordLabel: `Retention job ran: ${JSON.stringify(summary)}`,
    });

    return { executedAt: new Date().toISOString(), summary };
  }

  async listBreaches(tenantId: string) {
    return this.prisma.breachIncident.findMany({
      where: { tenantId },
      orderBy: { detectedAt: 'desc' },
    });
  }

  async createBreach(tenantId: string, body: any, user: any) {
    const description = String(body?.description || '').trim();
    const actions = String(body?.actions || '').trim();
    if (!description || !actions) throw new BadRequestException('description and actions are required.');
    return this.prisma.breachIncident.create({
      data: {
        tenantId,
        occurredAt: body?.occurredAt ? new Date(body.occurredAt) : new Date(),
        detectedAt: body?.detectedAt ? new Date(body.detectedAt) : new Date(),
        description,
        dataTypes: Array.isArray(body?.dataTypes) ? body.dataTypes.map(String) : [],
        peopleAffected: Math.max(0, Number(body?.peopleAffected) || 0),
        actions,
        status: 'OPEN',
        createdBy: user?.id || user?.userId || user?.sub || null,
      },
    });
  }

  async updateBreach(tenantId: string, id: string, body: any) {
    const existing = await this.prisma.breachIncident.findFirst({ where: { id, tenantId } });
    if (!existing) throw new NotFoundException('Breach incident not found.');
    return this.prisma.breachIncident.update({
      where: { id },
      data: {
        ...(body?.status ? { status: String(body.status).toUpperCase() } : {}),
        ...(body?.actions ? { actions: String(body.actions).trim() } : {}),
        ...(body?.notifiedBoardAt ? { notifiedBoardAt: new Date(body.notifiedBoardAt) } : {}),
        ...(body?.notifiedPeopleAt ? { notifiedPeopleAt: new Date(body.notifiedPeopleAt) } : {}),
      },
    });
  }

  async revealPii(tenantId: string, entity: string, id: string, user: any) {
    const viewerId = user?.id || user?.userId || user?.sub;
    let payload: any = null;
    if (entity === 'staff') {
      const st = await this.prisma.staffProfile.findFirst({
        where: { id, tenantId },
        select: { id: true, employeeCode: true, panNumber: true, bankAccount: true, bankIfsc: true, uan: true, esiNumber: true },
      });
      if (!st) throw new NotFoundException('Staff record not found.');
      payload = st;
    } else if (entity === 'student') {
      const stu = await this.prisma.studentProfile.findFirst({
        where: { id, tenantId },
        select: { id: true, rollNumber: true, apaarId: true, aadharNumber: true },
      });
      if (!stu) throw new NotFoundException('Student record not found.');
      payload = stu;
    } else {
      throw new BadRequestException('entity must be staff or student.');
    }

    await this.auditService?.log({
      tenantId,
      module: 'DPDP',
      subModule: 'PII Reveal',
      action: 'VIEW',
      recordId: id,
      recordLabel: `Unmasked PII viewed for ${entity} ${id} by user ${viewerId}`,
    });

    return payload;
  }
}
