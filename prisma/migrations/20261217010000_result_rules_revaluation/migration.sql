-- Result rules per regulation (internal + external) and exam revaluation requests. Additive only.
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "internalWeightPct" INTEGER NOT NULL DEFAULT 40;
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "internalMethod" VARCHAR(20) NOT NULL DEFAULT 'AVERAGE';
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "internalBestOf" INTEGER NOT NULL DEFAULT 2;
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "minExternalPct" DECIMAL(5,2) NOT NULL DEFAULT 35.0;
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "minInternalPct" DECIMAL(5,2) NOT NULL DEFAULT 0.0;
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "revaluationRule" VARCHAR(20) NOT NULL DEFAULT 'HIGHER';
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "revaluationWindowDays" INTEGER NOT NULL DEFAULT 15;

CREATE TABLE IF NOT EXISTS "exam_revaluations" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "examMarkId" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "type" VARCHAR(20) NOT NULL DEFAULT 'REVALUATION',
    "status" VARCHAR(20) NOT NULL DEFAULT 'Applied',
    "reason" TEXT,
    "oldMarks" DECIMAL(5,2) NOT NULL,
    "newMarks" DECIMAL(5,2),
    "finalMarks" DECIMAL(5,2),
    "remarks" TEXT,
    "decidedBy" VARCHAR(255),
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "exam_revaluations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "exam_revaluations_tenantId_status_idx" ON "exam_revaluations"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "exam_revaluations_studentId_idx" ON "exam_revaluations"("studentId");
CREATE INDEX IF NOT EXISTS "exam_revaluations_examMarkId_idx" ON "exam_revaluations"("examMarkId");
