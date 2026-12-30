/**
 * One-off data migration for Internship Flow v2 (idempotent).
 * Run once on staging/live after `prisma migrate deploy`.
 *
 * Maps:
 * 1. Each existing `internship_milestones` row gets one template `internship_tasks` row (if none exists).
 * 2. Each `internship_milestone_submissions` row becomes an `internship_task_submissions` row.
 * 3. `weeklyLogsJson` entries become `internship_weekly_logs` rows.
 * 4. `supervisorFinalEvalJson.submittedAt` -> `supervisorFinalSignedAt`.
 * 5. Application status `Selected` -> `Offered`, `Accepted` -> `In progress`.
 * 6. Already issued certificates without `certificateCodeHash` get a verification code (logged once).
 */
import { PrismaClient } from '@prisma/client';
import * as crypto from 'crypto';

async function main() {
  const prisma = new PrismaClient();
  try {
    // 1. Milestones -> template tasks
    const milestones = await prisma.internshipMilestone.findMany({ include: { tasks: true } });
    let createdTasks = 0;
    const taskByMilestone = new Map<string, string>();
    for (const m of milestones) {
      if (m.tasks.length > 0) {
        taskByMilestone.set(m.id, m.tasks[0].id);
        continue;
      }
      const task = await prisma.internshipTask.create({
        data: {
          tenantId: m.tenantId,
          postingId: m.postingId,
          milestoneId: m.id,
          applicationId: null,
          title: m.title,
          description: m.description,
          submissionType: m.fileRequired ? 'FILE' : 'TEXT',
          dueDayOffset: m.dueDayOffset,
          weight: m.weight,
          sortOrder: 1,
          source: 'TPO',
          approvalStatus: 'APPROVED',
        },
      });
      taskByMilestone.set(m.id, task.id);
      createdTasks++;
    }

    // 2. Milestone submissions -> task submissions
    const oldSubs = await prisma.internshipMilestoneSubmission.findMany();
    let migratedSubs = 0;
    for (const sub of oldSubs) {
      const taskId = taskByMilestone.get(sub.milestoneId);
      if (!taskId) continue;
      const mStatus = sub.mentorStatus === 'APPROVED' ? 'APPROVED' : sub.mentorStatus === 'REJECTED' ? 'REJECTED' : 'PENDING';
      const sStatus = sub.supervisorStatus === 'APPROVED' || sub.supervisorStatus === 'SIGNED_OFF' ? 'SIGNED_OFF' : 'PENDING';
      const overallStatus = mStatus === 'APPROVED' && sStatus === 'SIGNED_OFF'
        ? 'DONE'
        : (mStatus === 'REJECTED' || sub.status === 'Revision Requested')
          ? 'CHANGES_REQUESTED'
          : 'SUBMITTED';

      await prisma.internshipTaskSubmission.upsert({
        where: { applicationId_taskId: { applicationId: sub.applicationId, taskId } },
        create: {
          tenantId: sub.tenantId,
          applicationId: sub.applicationId,
          taskId,
          fileId: sub.fileId,
          text: sub.note,
          submittedAt: sub.createdAt,
          attempt: 1,
          status: overallStatus,
          mentorStatus: mStatus,
          mentorScore: sub.mentorScore,
          mentorFeedback: sub.mentorFeedback,
          mentorAt: sub.reviewedAt,
          supervisorStatus: sStatus,
          supervisorScore: sub.supervisorScore,
          supervisorFeedback: sub.supervisorFeedback,
          supervisorAt: sub.reviewedAt,
        },
        update: {},
      });
      migratedSubs++;
    }

    // 3, 4, 5, 6. Applications: weeklyLogsJson, supervisorFinalSignedAt, status mapping, certificateCodeHash
    const apps = await prisma.internshipApplication.findMany();
    let migratedLogs = 0;
    let updatedStatuses = 0;
    let updatedCerts = 0;
    for (const app of apps) {
      if (Array.isArray(app.weeklyLogsJson)) {
        for (let i = 0; i < (app.weeklyLogsJson as any[]).length; i++) {
          const entry: any = (app.weeklyLogsJson as any[])[i];
          const weekNo = Number(entry?.weekNo || entry?.week || i + 1);
          await prisma.internshipWeeklyLog.upsert({
            where: { applicationId_weekNo: { applicationId: app.id, weekNo } },
            create: {
              tenantId: app.tenantId,
              applicationId: app.id,
              weekNo,
              hours: Number(entry?.hours || 0),
              summary: String(entry?.summary || entry?.tasks || entry?.note || 'Weekly activity'),
            },
            update: {},
          });
          migratedLogs++;
        }
      }

      const updates: any = {};
      if (app.status === 'Selected') {
        updates.status = 'Offered';
        updatedStatuses++;
      } else if (app.status === 'Accepted') {
        updates.status = 'In progress';
        updates.startedAt = app.startedAt || app.updatedAt;
        updatedStatuses++;
      }
      const evalJson: any = app.supervisorFinalEvalJson;
      if (evalJson?.submittedAt && !app.supervisorFinalSignedAt) {
        updates.supervisorFinalSignedAt = new Date(evalJson.submittedAt);
      }
      if (app.certificateNumber && !app.certificateCodeHash) {
        const secret = process.env.INTERNSHIP_CERT_SECRET || process.env.SURVEY_SECRET || process.env.JWT_SECRET || 'unilms-cert-secret';
        const rawCode = crypto.createHmac('sha256', secret).update(`${app.id}:${app.certificateNumber}`).digest('hex').slice(0, 12).toUpperCase();
        updates.certificateCodeHash = crypto.createHash('sha256').update(rawCode).digest('hex');
        console.log(`[Cert Backfill] ${app.certificateNumber} -> verification code: ${rawCode}`);
        updatedCerts++;
      }

      if (Object.keys(updates).length > 0) {
        await prisma.internshipApplication.update({ where: { id: app.id }, data: updates });
      }
    }

    console.log(JSON.stringify({ createdTasks, migratedSubs, migratedLogs, updatedStatuses, updatedCerts }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
