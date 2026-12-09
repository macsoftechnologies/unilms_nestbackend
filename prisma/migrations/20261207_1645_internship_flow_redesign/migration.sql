-- AlterTable
ALTER TABLE "internship_postings" ADD COLUMN IF NOT EXISTS "applicationDeadline" DATE,
ADD COLUMN IF NOT EXISTS "eligibleProgramsJson" JSONB,
ADD COLUMN IF NOT EXISTS "eligibleYear" INTEGER,
ADD COLUMN IF NOT EXISTS "minCgpa" DECIMAL(4,2),
ADD COLUMN IF NOT EXISTS "maxBacklogs" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "internship_milestones" ADD COLUMN IF NOT EXISTS "fileRequired" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "internship_applications" ADD COLUMN IF NOT EXISTS "offerLetterFileId" UUID,
ADD COLUMN IF NOT EXISTS "joiningLetterFileId" UUID,
ADD COLUMN IF NOT EXISTS "finalReportFileId" UUID,
ADD COLUMN IF NOT EXISTS "finalReportNote" TEXT,
ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT,
ADD COLUMN IF NOT EXISTS "declineReason" TEXT,
ADD COLUMN IF NOT EXISTS "weeklyLogsJson" JSONB,
ADD COLUMN IF NOT EXISTS "supervisorFinalEvalJson" JSONB,
ADD COLUMN IF NOT EXISTS "vivaScore" INTEGER,
ADD COLUMN IF NOT EXISTS "reportScore" INTEGER,
ADD COLUMN IF NOT EXISTS "creditsEarned" INTEGER,
ADD COLUMN IF NOT EXISTS "certificateNumber" VARCHAR(80),
ADD COLUMN IF NOT EXISTS "certificateIssuedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "internship_milestone_submissions" ADD COLUMN IF NOT EXISTS "mentorStatus" VARCHAR(30),
ADD COLUMN IF NOT EXISTS "mentorScore" INTEGER,
ADD COLUMN IF NOT EXISTS "mentorFeedback" TEXT,
ADD COLUMN IF NOT EXISTS "supervisorStatus" VARCHAR(30),
ADD COLUMN IF NOT EXISTS "supervisorScore" INTEGER,
ADD COLUMN IF NOT EXISTS "supervisorFeedback" TEXT;
