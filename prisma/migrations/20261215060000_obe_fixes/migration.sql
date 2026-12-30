-- OB1: internal assessments belong to an academic year
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "academicYear" VARCHAR(50);
CREATE INDEX IF NOT EXISTS "continuous_assessments_tenantId_subjectId_academicYear_idx" ON "continuous_assessments"("tenantId", "subjectId", "academicYear");
-- backfill: the academic year whose dates cover the assessment date (or creation date)
UPDATE "continuous_assessments" ca SET "academicYear" = ay."name"
FROM "academic_years" ay
WHERE ca."academicYear" IS NULL AND ay."tenantId" = ca."tenantId"
  AND COALESCE(ca."assessmentDate", ca."createdAt") BETWEEN ay."startDate" AND ay."endDate";

-- OB4: course exit survey
ALTER TABLE "surveys" ADD COLUMN IF NOT EXISTS "kind" VARCHAR(30) NOT NULL DEFAULT 'GENERAL';
ALTER TABLE "surveys" ADD COLUMN IF NOT EXISTS "subjectId" UUID;
ALTER TABLE "survey_questions" ADD COLUMN IF NOT EXISTS "coCode" VARCHAR(20);

-- OB6: saved CO attainment per year
ALTER TABLE "co_attainments" ALTER COLUMN "cohortId" DROP NOT NULL;
ALTER TABLE "co_attainments" ADD COLUMN IF NOT EXISTS "subjectId" UUID;
ALTER TABLE "co_attainments" ADD COLUMN IF NOT EXISTS "cieLevel" DECIMAL(4,2);
ALTER TABLE "co_attainments" ADD COLUMN IF NOT EXISTS "seeLevel" DECIMAL(4,2);
ALTER TABLE "co_attainments" ADD COLUMN IF NOT EXISTS "directLevel" DECIMAL(4,2);
ALTER TABLE "co_attainments" ADD COLUMN IF NOT EXISTS "indirectLevel" DECIMAL(4,2);
ALTER TABLE "co_attainments" ADD COLUMN IF NOT EXISTS "finalLevel" DECIMAL(4,2);
ALTER TABLE "co_attainments" ADD COLUMN IF NOT EXISTS "attained" BOOLEAN;
ALTER TABLE "co_attainments" ADD COLUMN IF NOT EXISTS "frozenBy" UUID;
DROP INDEX IF EXISTS "co_attainments_coId_cohortId_academicYear_key";
CREATE UNIQUE INDEX IF NOT EXISTS "co_attainments_coId_academicYear_key" ON "co_attainments"("coId", "academicYear");
CREATE INDEX IF NOT EXISTS "co_attainments_tenantId_subjectId_academicYear_idx" ON "co_attainments"("tenantId", "subjectId", "academicYear");

-- OB6: saved PO attainment per program and year
CREATE TABLE IF NOT EXISTS "po_attainments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "programId" UUID NOT NULL,
  "poId" UUID NOT NULL,
  "academicYear" VARCHAR(50) NOT NULL,
  "finalLevel" DECIMAL(4,2),
  "attained" BOOLEAN,
  "subjectCount" INTEGER NOT NULL DEFAULT 0,
  "frozenBy" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "po_attainments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "po_attainments_poId_academicYear_key" ON "po_attainments"("poId", "academicYear");
CREATE INDEX IF NOT EXISTS "po_attainments_tenantId_programId_academicYear_idx" ON "po_attainments"("tenantId", "programId", "academicYear");
DO $$ BEGIN
  ALTER TABLE "po_attainments" ADD CONSTRAINT "po_attainments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "po_attainments" ADD CONSTRAINT "po_attainments_programId_fkey" FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "po_attainments" ADD CONSTRAINT "po_attainments_poId_fkey" FOREIGN KEY ("poId") REFERENCES "program_outcomes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
