-- AlterTable regulations
ALTER TABLE "regulations"
ADD COLUMN IF NOT EXISTS "yearEndCreditRulePct" INTEGER,
ADD COLUMN IF NOT EXISTS "maxBacklogsToPromote" INTEGER,
ADD COLUMN IF NOT EXISTS "detainedPolicy" VARCHAR(50) DEFAULT 'JUNIOR_BATCH';

-- AlterTable applications
ALTER TABLE "applications"
ADD COLUMN IF NOT EXISTS "admissionType" VARCHAR(50) NOT NULL DEFAULT 'REGULAR',
ADD COLUMN IF NOT EXISTS "entrySemester" INTEGER NOT NULL DEFAULT 1;

-- AlterTable student_profiles
ALTER TABLE "student_profiles"
ADD COLUMN IF NOT EXISTS "admissionType" VARCHAR(50) NOT NULL DEFAULT 'REGULAR',
ADD COLUMN IF NOT EXISTS "entrySemester" INTEGER NOT NULL DEFAULT 1;

-- CreateTable student_semester_history
CREATE TABLE IF NOT EXISTS "student_semester_history" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "cohortId" UUID,
    "cohortName" VARCHAR(255),
    "semester" INTEGER NOT NULL,
    "academicYear" VARCHAR(100) NOT NULL,
    "regulationId" UUID,
    "regulationCode" VARCHAR(50),
    "result" VARCHAR(60) NOT NULL,
    "reason" TEXT,
    "doneBy" VARCHAR(255),
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_semester_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "student_semester_history_tenantId_studentId_idx" ON "student_semester_history"("tenantId", "studentId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_semester_history_tenantId_fkey') THEN
    ALTER TABLE "student_semester_history" ADD CONSTRAINT "student_semester_history_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_semester_history_studentId_fkey') THEN
    ALTER TABLE "student_semester_history" ADD CONSTRAINT "student_semester_history_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
