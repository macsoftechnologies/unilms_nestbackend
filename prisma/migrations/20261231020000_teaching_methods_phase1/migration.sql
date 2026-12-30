-- Teaching methods, Phase 1. Additive only: a new table and new optional columns with defaults.
-- Old classes keep an empty method list and read as "Not recorded".

CREATE TABLE IF NOT EXISTS "teaching_methods" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "category" VARCHAR(30) NOT NULL,
    "isStudentCentric" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "teaching_methods_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "teaching_methods_tenantId_code_key" ON "teaching_methods"("tenantId", "code");
CREATE INDEX IF NOT EXISTS "teaching_methods_tenantId_idx" ON "teaching_methods"("tenantId");
DO $$ BEGIN
  ALTER TABLE "teaching_methods" ADD CONSTRAINT "teaching_methods_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "class_sessions" ADD COLUMN IF NOT EXISTS "teachingMethodCodes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "class_sessions" ADD COLUMN IF NOT EXISTS "activityNote" TEXT;
ALTER TABLE "class_sessions" ADD COLUMN IF NOT EXISTS "evidenceFileIds" UUID[] DEFAULT ARRAY[]::UUID[];
ALTER TABLE "class_sessions" ADD COLUMN IF NOT EXISTS "peerTeacherStudentIds" UUID[] DEFAULT ARRAY[]::UUID[];
CREATE INDEX IF NOT EXISTS "class_sessions_tenantId_sessionDate_idx" ON "class_sessions"("tenantId", "sessionDate");

ALTER TABLE "lesson_plans" ADD COLUMN IF NOT EXISTS "plannedMethodCodes" TEXT[] DEFAULT ARRAY[]::TEXT[];
