-- Internship Flow v2 (additive only)
ALTER TABLE "internship_postings" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "internship_postings" ADD COLUMN IF NOT EXISTS "requiredSkills" JSONB;
ALTER TABLE "internship_postings" ADD COLUMN IF NOT EXISTS "allowCompanyTasks" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "internship_postings" ADD COLUMN IF NOT EXISTS "maxCompanyTasks" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "internship_postings" ADD COLUMN IF NOT EXISTS "credits" INTEGER NOT NULL DEFAULT 4;
ALTER TABLE "internship_postings" ADD COLUMN IF NOT EXISTS "offerValidDays" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "internship_postings" ADD COLUMN IF NOT EXISTS "createdBy" UUID;

ALTER TABLE "internship_milestones" ADD COLUMN IF NOT EXISTS "isMidpointGate" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "internship_milestones" ADD COLUMN IF NOT EXISTS "dueDayOffset" INTEGER;

ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "coverLetter" TEXT;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "offerSentAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "offerExpiresAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "midSelfReview" TEXT;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "midSelfReviewAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "supervisorMidRating" INTEGER;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "supervisorMidReview" TEXT;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "supervisorMidAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "midGateStatus" VARCHAR(20) DEFAULT 'PENDING';
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "midGateBy" UUID;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "midGateAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "midGateNote" TEXT;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "supervisorFinalSignedAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "rubricJson" JSONB;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "finalScore" DECIMAL(5,2);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "finalGrade" VARCHAR(10);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "mentorRemarks" TEXT;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "rubricSubmittedAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "auditStatus" VARCHAR(20) DEFAULT 'PENDING';
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "auditBy" UUID;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "auditAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "auditNote" TEXT;
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "certificateCodeHash" VARCHAR(128);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "certificateRevokedAt" TIMESTAMP(3);
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "certificateRevokedReason" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "internship_applications_cert_hash_key" ON "internship_applications"("certificateCodeHash") WHERE "certificateCodeHash" IS NOT NULL;

ALTER TABLE "internship_supervisor_tokens" ADD COLUMN IF NOT EXISTS "supervisorPhone" VARCHAR(50);
ALTER TABLE "internship_supervisor_tokens" ADD COLUMN IF NOT EXISTS "supervisorDesignation" VARCHAR(120);
ALTER TABLE "internship_supervisor_tokens" ADD COLUMN IF NOT EXISTS "lastUsedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "internship_tasks" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "postingId" UUID NOT NULL REFERENCES "internship_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "milestoneId" UUID NOT NULL REFERENCES "internship_milestones"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "applicationId" UUID REFERENCES "internship_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "title" VARCHAR(255) NOT NULL,
  "description" TEXT,
  "expectedOutput" TEXT,
  "estimatedHours" DECIMAL(6,2) NOT NULL DEFAULT 4.0,
  "submissionType" VARCHAR(20) NOT NULL DEFAULT 'FILE',
  "dueDayOffset" INTEGER,
  "weight" INTEGER NOT NULL DEFAULT 10,
  "sortOrder" INTEGER NOT NULL DEFAULT 1,
  "source" VARCHAR(20) NOT NULL DEFAULT 'TPO',
  "approvalStatus" VARCHAR(20) NOT NULL DEFAULT 'APPROVED',
  "approvedBy" UUID,
  "approvedAt" TIMESTAMP(3),
  "rejectReason" TEXT,
  "createdByName" VARCHAR(150),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "internship_tasks_posting_idx" ON "internship_tasks"("tenantId","postingId","milestoneId");
CREATE INDEX IF NOT EXISTS "internship_tasks_app_idx" ON "internship_tasks"("applicationId");

CREATE TABLE IF NOT EXISTS "internship_task_submissions" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "applicationId" UUID NOT NULL REFERENCES "internship_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "taskId" UUID NOT NULL REFERENCES "internship_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "fileId" UUID,
  "linkUrl" TEXT,
  "text" TEXT,
  "trackedSeconds" INTEGER NOT NULL DEFAULT 0,
  "submittedAt" TIMESTAMP(3),
  "attempt" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(30) NOT NULL DEFAULT 'NOT_STARTED',
  "mentorStatus" VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  "mentorScore" INTEGER,
  "mentorFeedback" TEXT,
  "mentorAt" TIMESTAMP(3),
  "supervisorStatus" VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  "supervisorScore" INTEGER,
  "supervisorFeedback" TEXT,
  "supervisorAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "internship_task_submissions_app_task_key" ON "internship_task_submissions"("applicationId","taskId");

CREATE TABLE IF NOT EXISTS "internship_task_comments" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "submissionId" UUID NOT NULL REFERENCES "internship_task_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "authorType" VARCHAR(20) NOT NULL,
  "authorId" UUID,
  "authorName" VARCHAR(150) NOT NULL,
  "message" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "internship_task_comments_sub_idx" ON "internship_task_comments"("submissionId");

CREATE TABLE IF NOT EXISTS "internship_time_logs" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "applicationId" UUID NOT NULL REFERENCES "internship_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "taskId" UUID NOT NULL REFERENCES "internship_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "startedAt" TIMESTAMP(3) NOT NULL,
  "endedAt" TIMESTAMP(3),
  "seconds" INTEGER NOT NULL DEFAULT 0,
  "source" VARCHAR(20) NOT NULL DEFAULT 'TIMER',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "internship_time_logs_app_task_idx" ON "internship_time_logs"("applicationId","taskId");

CREATE TABLE IF NOT EXISTS "internship_weekly_logs" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "applicationId" UUID NOT NULL REFERENCES "internship_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "weekNo" INTEGER NOT NULL,
  "hours" DECIMAL(5,2) NOT NULL DEFAULT 0,
  "summary" TEXT NOT NULL,
  "mentorNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "internship_weekly_logs_app_week_key" ON "internship_weekly_logs"("applicationId","weekNo");

CREATE TABLE IF NOT EXISTS "internship_supervisor_actions" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "applicationId" UUID NOT NULL REFERENCES "internship_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "tokenId" UUID NOT NULL REFERENCES "internship_supervisor_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "action" VARCHAR(50) NOT NULL,
  "targetId" UUID,
  "ip" VARCHAR(100),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "internship_supervisor_actions_app_idx" ON "internship_supervisor_actions"("applicationId");
