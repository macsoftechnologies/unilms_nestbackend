-- Phase 2 additive fields only (Rule 5: ADD COLUMN IF NOT EXISTS)

ALTER TABLE "semesters"
  ADD COLUMN IF NOT EXISTS "academicYearId" UUID,
  ADD COLUMN IF NOT EXISTS "startDate" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "endDate" TIMESTAMP(3);

ALTER TABLE "regulations"
  ADD COLUMN IF NOT EXISTS "programId" UUID,
  ADD COLUMN IF NOT EXISTS "gradeScaleJson" JSONB;

ALTER TABLE "exams"
  ADD COLUMN IF NOT EXISTS "programId" UUID,
  ADD COLUMN IF NOT EXISTS "regulationId" UUID,
  ADD COLUMN IF NOT EXISTS "description" TEXT;

ALTER TABLE "continuous_assessments"
  ADD COLUMN IF NOT EXISTS "attachmentFileId" UUID,
  ADD COLUMN IF NOT EXISTS "attachmentUrl" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "attachmentName" VARCHAR(255);

ALTER TABLE "transport_vehicles"
  ADD COLUMN IF NOT EXISTS "insuranceExpiry" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "permitExpiry" TIMESTAMP(3);

ALTER TABLE "leads"
  ADD COLUMN IF NOT EXISTS "stageHistoryJson" JSONB;

ALTER TABLE "hostel_outings" ADD COLUMN IF NOT EXISTS "expectedReturnTime" TIMESTAMP(3);
