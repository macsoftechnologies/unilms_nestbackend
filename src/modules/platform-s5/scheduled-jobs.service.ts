import { Optional, BadRequestException, Injectable, Logger } from '@nestjs/common';
import { SmsService } from '../sms/sms.service';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { MailerService } from './mailer.service';
import { FinanceService } from '../finance/finance.service';
import { getAttendanceForStudents } from '../../common/helpers/attendance-calc.helper';

@Injectable()
export class ScheduledJobsService {
  private readonly logger = new Logger(ScheduledJobsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
    private readonly financeService: FinanceService,
    @Optional() private readonly sms?: SmsService,
  ) {}

  private todayStr(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private tenantRunsKey(tenantId: string) {
    return `${tenantId}:job_runs`;
  }

  /**
   * F15-05: a run limited to one college is recorded for that college only, so it never
   * overwrites the platform-wide row and a college never sees other colleges' totals.
   */
  private async recordRun(jobName: string, fn: () => Promise<string>, onlyTenantId?: string) {
    const runDate = this.todayStr();
    const startedAt = new Date();
    let status = 'SUCCESS';
    let summary = '';
    try {
      summary = await fn();
    } catch (err: any) {
      status = 'FAILED';
      summary = err?.message || 'Job failed';
      this.logger.error(`Job ${jobName} failed: ${summary}`);
    }
    const finishedAt = new Date();
    if (onlyTenantId) {
      const key = this.tenantRunsKey(onlyTenantId);
      const row = await this.prisma.platformSetting.findUnique({ where: { key } }).catch(() => null);
      const prev = Array.isArray(row?.value) ? (row!.value as any[]) : [];
      const entry = {
        id: `${jobName}-${finishedAt.getTime()}`,
        jobName,
        runDate,
        status,
        summary,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        createdAt: finishedAt.toISOString(),
        scope: 'COLLEGE',
      };
      const next = [entry, ...prev].slice(0, 50);
      await this.prisma.platformSetting.upsert({
        where: { key },
        update: { value: next as any },
        create: { key, value: next as any },
      });
      return { jobName, runDate, status, summary, finishedAt };
    }
    await this.prisma.jobRun.upsert({
      where: { jobName_runDate: { jobName, runDate } },
      update: { status, summary, startedAt, finishedAt },
      create: { jobName, runDate, status, summary, startedAt, finishedAt },
    });
    return { jobName, runDate, status, summary, finishedAt };
  }

  @Cron('0 1 * * *', { timeZone: 'Asia/Kolkata' })
  async runLateFeesJob(onlyTenantId?: string) {
    return this.recordRun('LATE_FEES', async () => {
      const tenants = await this.prisma.tenant.findMany({ where: { deletedAt: null, ...(onlyTenantId ? { id: onlyTenantId } : {}) }, select: { id: true } });
      let total = 0;
      for (const t of tenants) {
        const res = await this.financeService.applyLateFeesForTenant(t.id, onlyTenantId ? 'Manual' : 'Nightly job');
        total += Number(res?.updated || 0);
      }
      return onlyTenantId
        ? `Updated late fees on ${total} invoice(s).`
        : `Updated late fees on ${total} invoice(s) across ${tenants.length} tenant(s).`;
    }, onlyTenantId);
  }

  @Cron('0 8 * * *', { timeZone: 'Asia/Kolkata' })
  async runVehicleDocsExpiryJob(onlyTenantId?: string) {
    return this.recordRun('VEHICLE_DOCUMENTS', async () => {
      const docs = await this.prisma.vehicleDocument.findMany({
        where: onlyTenantId ? { tenantId: onlyTenantId } : {},
        include: { tenant: { select: { name: true, domain: true } } },
      });
      const now = new Date();
      let alerted = 0;
      for (const d of docs) {
        const daysLeft = Math.ceil((new Date(d.expiresOn).getTime() - now.getTime()) / 86400000);
        if ([30, 7, 0].includes(daysLeft)) {
          const admin = await this.prisma.user.findFirst({
            where: { tenantId: d.tenantId, role: 'CAMPUS_ADMIN' },
            select: { email: true },
          });
          if (admin?.email) {
            await this.mailer.sendMail({
              to: admin.email,
              fromName: d.tenant?.name,
              subject: `Transport Document Expiry Alert: ${d.docType} (${d.docNumber})`,
              html: `<p>Document <strong>${d.docType}</strong> (#${d.docNumber}) expires in <strong>${daysLeft} day(s)</strong>.</p>`,
            });
            alerted++;
          }
        }
      }
      return `Checked ${docs.length} vehicle document(s); sent ${alerted} alert(s).`;
    }, onlyTenantId);
  }

  @Cron('0 9 * * *', { timeZone: 'Asia/Kolkata' })
  async runFeeAndLibraryRemindersJob(onlyTenantId?: string) {
    return this.recordRun('FEE_AND_LIBRARY_REMINDERS', async () => {
      const now = new Date();
      const [invoices, overdueBooks] = await Promise.all([
        this.prisma.studentInvoice.findMany({
          where: { balanceAmount: { gt: 0 }, status: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] }, ...(onlyTenantId ? { tenantId: onlyTenantId } : {}) },
          include: {
            student: { select: { id: true, firstName: true, lastName: true, email: true, parentEmail: true, phone: true } },
            tenant: { select: { name: true } },
          },
          take: 500,
        }),
        this.prisma.libraryIssue.findMany({
          where: { status: { in: ['ISSUED', 'OVERDUE'] }, dueDate: { lt: now }, ...(onlyTenantId ? { tenantId: onlyTenantId } : {}) },
          include: {
            book: { select: { title: true } },
            student: { select: { firstName: true, email: true } },
            staff: { select: { firstName: true, email: true } },
            tenant: { select: { name: true } },
          },
          take: 500,
        }),
      ]);

      let feeEmails = 0;
      let feeSms = 0;
      for (const inv of invoices) {
        const diffDays = Math.round((new Date(inv.dueDate).getTime() - now.getTime()) / 86400000);
        const shouldRemind = diffDays === 7 || diffDays === 0 || (diffDays < 0 && Math.abs(diffDays) % 15 === 0);
        // Version 1.1: the same reminder by SMS to student and parent, when the college switched it on.
        if (shouldRemind && this.sms && inv.student?.id) {
          const event = diffDays >= 0 ? 'FEE_DUE' : 'FEE_OVERDUE';
          if (await this.sms.isEventOn(inv.tenantId, event)) {
            const to = await this.sms.studentAndParentRecipients(inv.tenantId, [inv.student.id]);
            const r = await this.sms.sendEvent(inv.tenantId, event, to, [
              inv.student.firstName || 'Student', inv.invoiceNumber, Number(inv.balanceAmount).toLocaleString('en-IN'),
              new Date(inv.dueDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }),
            ]);
            feeSms += r.sent;
          }
        }
        const to = inv.student?.email || inv.student?.parentEmail;
        if (shouldRemind && to) {
          await this.mailer.sendMail({
            to,
            fromName: inv.tenant?.name,
            subject: `Fee Reminder: Invoice ${inv.invoiceNumber}`,
            html: `<p>Dear ${inv.student?.firstName || 'Student'}, your invoice <strong>${inv.invoiceNumber}</strong> has balance ₹${Number(inv.balanceAmount).toLocaleString('en-IN')}.</p>`,
          });
          feeEmails++;
        }
      }

      let libEmails = 0;
      for (const issue of overdueBooks) {
        const to = issue.student?.email || issue.staff?.email;
        if (to) {
          await this.mailer.sendMail({
            to,
            fromName: issue.tenant?.name,
            subject: `Overdue Library Book: ${issue.book?.title || 'Book'}`,
            html: `<p>Please return the overdue book <strong>${issue.book?.title || 'Book'}</strong> to the library.</p>`,
          });
          libEmails++;
        }
      }

      return `Sent ${feeEmails} fee reminder(s) and ${libEmails} library overdue email(s)${feeSms ? `; ${feeSms} fee SMS` : ''}.`;
    }, onlyTenantId);
  }

  /**
   * Weekly (Monday 08:00 IST): emails each student/parent below the attendance threshold
   * and sends every class teacher one list for their section.
   */
  @Cron('0 8 * * 1', { timeZone: 'Asia/Kolkata' })
  async runAttendanceShortageJob(onlyTenantId?: string) {
    return this.recordRun('ATTENDANCE_SHORTAGE', async () => {
      const tenants = await this.prisma.tenant.findMany({ where: { deletedAt: null, ...(onlyTenantId ? { id: onlyTenantId } : {}) }, select: { id: true, name: true } });
      let studentEmails = 0;
      let teacherEmails = 0;
      let shortageCount = 0;
      for (const t of tenants) {
        const students = await this.prisma.studentProfile.findMany({
          where: { tenantId: t.id, status: { equals: 'active', mode: 'insensitive' } },
          select: { id: true, firstName: true, lastName: true, rollNumber: true, email: true, parentEmail: true, sectionId: true },
        });
        if (students.length === 0) continue;
        const bySection = new Map<string, Array<{ name: string; roll: string; pct: number }>>();
        for (let i = 0; i < students.length; i += 300) {
          const chunk = students.slice(i, i + 300);
          let attendance: Map<string, any>;
          try {
            attendance = await getAttendanceForStudents(this.prisma, t.id, chunk.map((st) => st.id), { allowNoActiveYear: true });
          } catch (err: any) {
            this.logger.warn(`Attendance shortage job skipped for tenant ${t.id}: ${err?.message || err}`);
            break;
          }
          for (const st of chunk) {
            const att = attendance.get(st.id);
            if (!att || att.setupIssue || !att.overall || att.overall.classesHeld === 0) continue;
            const shortSubjects = (att.subjects || []).filter((sub: any) => sub.inCurrentSemester && sub.shortage && !sub.condoned);
            const isShort = att.rules?.attendanceBasis === 'OVERALL' ? (att.overall.shortage && !att.overall.condoned) : shortSubjects.length > 0;
            if (!isShort) continue;
            shortageCount++;
            const name = `${st.firstName} ${st.lastName || ''}`.trim();
            const threshold = Number(att.rules?.attendanceThresholdPct || 75);
            const subjectLines = shortSubjects
              .map((sub: any) => `<li>${sub.subjectCode} ${sub.subjectName}: ${Number(sub.percentage).toFixed(1)}%</li>`)
              .join('');
            const html = `<p>Dear ${name} / Parent,</p><p>Attendance for roll number <strong>${st.rollNumber}</strong> is below the required ${threshold}%. Overall attendance: <strong>${Number(att.overall.percentage).toFixed(1)}%</strong>.</p>${subjectLines ? `<ul>${subjectLines}</ul>` : ''}<p>Please contact the class teacher.</p>`;
            const recipients = Array.from(new Set([st.email, st.parentEmail].filter(Boolean) as string[]));
            for (const to of recipients) {
              await this.mailer.sendMail({ to, fromName: t.name, subject: `Attendance shortage: ${name} (${st.rollNumber})`, html });
              studentEmails++;
            }
            if (st.sectionId) {
              const list = bySection.get(st.sectionId) || [];
              list.push({ name, roll: st.rollNumber, pct: Number(att.overall.percentage) });
              bySection.set(st.sectionId, list);
            }
          }
        }
        for (const [sectionId, list] of bySection.entries()) {
          const cts = await this.prisma.sectionClassTeacher.findMany({
            where: { tenantId: t.id, sectionId, toDate: null },
            include: { staff: { select: { email: true, firstName: true } }, section: { select: { name: true } } },
          });
          for (const ct of cts) {
            if (!ct.staff?.email) continue;
            const rows = list
              .sort((a, b) => a.pct - b.pct)
              .map((r) => `<tr><td>${r.roll}</td><td>${r.name}</td><td>${r.pct.toFixed(1)}%</td></tr>`)
              .join('');
            await this.mailer.sendMail({
              to: ct.staff.email,
              fromName: t.name,
              subject: `Weekly attendance shortage list: ${ct.section?.name || 'your section'} (${list.length})`,
              html: `<p>Dear ${ct.staff.firstName || 'Class Teacher'},</p><p>These students are below the attendance threshold:</p><table border="1" cellpadding="4" cellspacing="0"><tr><th>Roll No</th><th>Name</th><th>Overall %</th></tr>${rows}</table>`,
            });
            teacherEmails++;
          }
        }
      }
      return `Found ${shortageCount} student(s) below threshold; sent ${studentEmails} student/parent email(s) and ${teacherEmails} class teacher list(s).`;
    }, onlyTenantId);
  }

  /**
   * Super Admin: the platform-wide history. College admin: only that college's own runs;
   * nightly platform runs are shown by status and time, without totals from other colleges.
   */
  async listJobRuns(tenantId?: string) {
    const platformRuns = await this.prisma.jobRun.findMany({
      orderBy: [{ runDate: 'desc' }, { createdAt: 'desc' }],
      take: 50,
    });
    if (!tenantId) return platformRuns;
    const row = await this.prisma.platformSetting.findUnique({ where: { key: this.tenantRunsKey(tenantId) } }).catch(() => null);
    const own = Array.isArray(row?.value) ? (row!.value as any[]) : [];
    const nightly = platformRuns.map((r) => ({
      id: r.id,
      jobName: r.jobName,
      runDate: r.runDate,
      status: r.status,
      summary: r.status === 'FAILED' ? 'Nightly run failed' : 'Nightly run completed',
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      createdAt: r.createdAt,
      scope: 'NIGHTLY',
    }));
    return [...own, ...nightly]
      .sort((a: any, b: any) => new Date(b.finishedAt || b.createdAt).getTime() - new Date(a.finishedAt || a.createdAt).getTime())
      .slice(0, 50);
  }

  /**
   * Version 1.1, daily 17:00 IST: one SMS per student who was absent in any class today, to the parent.
   * Runs only for colleges that switched on the "Student absent" SMS. Students on approved leave are not included.
   */
  @Cron('0 17 * * *', { timeZone: 'Asia/Kolkata' })
  async runAbsentSmsJob(onlyTenantId?: string) {
    if (process.env.RUN_JOBS === 'false' && !onlyTenantId) return;
    return this.recordRun('SMS_ABSENT_ALERTS', async () => {
      if (!this.sms) return 'SMS module not available.';
      const ist = new Date(Date.now() + 330 * 60000);
      const day = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
      const dayEnd = new Date(day.getTime() + 86400000 - 1);
      const dateText = `${String(ist.getUTCDate()).padStart(2, '0')}/${String(ist.getUTCMonth() + 1).padStart(2, '0')}/${ist.getUTCFullYear()}`;
      const tenants = await this.prisma.tenant.findMany({ where: { deletedAt: null, ...(onlyTenantId ? { id: onlyTenantId } : {}) }, select: { id: true, name: true } });
      let sent = 0; let colleges = 0;
      for (const t of tenants) {
        if (!(await this.sms.isEventOn(t.id, 'ABSENT'))) continue;
        colleges++;
        const rows = await this.prisma.periodAttendance.findMany({
          where: { tenantId: t.id, status: 'ABSENT', session: { sessionDate: { gte: day, lte: dayEnd } } },
          select: { studentId: true },
          distinct: ['studentId'],
        });
        const ids = rows.map((r) => r.studentId).filter(Boolean) as string[];
        if (!ids.length) continue;
        const recipients = await this.sms.parentRecipients(t.id, ids);
        const r = await this.sms.sendEvent(t.id, 'ABSENT', recipients, (x: any) => [x.studentName || 'Your ward', dateText, (t.name || 'College').slice(0, 30)], { dedupeToday: true });
        sent += r.sent;
      }
      return colleges ? `Sent ${sent} absent SMS across ${colleges} college(s).` : 'No college has the absent SMS switched on.';
    }, onlyTenantId);
  }

  /** Manual run. A college admin's run covers only their own college. */
  async triggerJob(jobName: string, onlyTenantId?: string) {
    if (jobName === 'SMS_ABSENT_ALERTS') return this.runAbsentSmsJob(onlyTenantId);
    if (jobName === 'LATE_FEES') return this.runLateFeesJob(onlyTenantId);
    if (jobName === 'VEHICLE_DOCUMENTS') return this.runVehicleDocsExpiryJob(onlyTenantId);
    if (jobName === 'ATTENDANCE_SHORTAGE') return this.runAttendanceShortageJob(onlyTenantId);
    if (jobName === 'FEE_AND_LIBRARY_REMINDERS') return this.runFeeAndLibraryRemindersJob(onlyTenantId);
    throw new BadRequestException(`Unknown job: ${jobName}`);
  }
}
