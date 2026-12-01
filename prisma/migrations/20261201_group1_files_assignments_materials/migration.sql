-- Group 1: File Storage, Cohort Regulation, Scoped Materials, Assessments & Submissions, Section-scoped Allocations

-- 1. Cohort.regulationId
ALTER TABLE "cohorts" ADD COLUMN IF NOT EXISTS "regulationId" UUID;
CREATE INDEX IF NOT EXISTS "cohorts_regulationId_idx" ON "cohorts"("regulationId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cohorts_regulationId_fkey') THEN
    ALTER TABLE "cohorts" ADD CONSTRAINT "cohorts_regulationId_fkey" FOREIGN KEY ("regulationId") REFERENCES "regulations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. StoredFile table
CREATE TABLE IF NOT EXISTS "stored_files" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" UUID NOT NULL,
    "uploadedByUserId" UUID NOT NULL,
    "purpose" VARCHAR(50) NOT NULL,
    "originalName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(150) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storageKey" VARCHAR(500) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stored_files_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "stored_files_tenantId_idx" ON "stored_files"("tenantId");
CREATE INDEX IF NOT EXISTS "stored_files_purpose_idx" ON "stored_files"("purpose");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stored_files_tenantId_fkey') THEN
    ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stored_files_uploadedByUserId_fkey') THEN
    ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. StudyMaterial new columns + clear broken storage.unilms.edu links
ALTER TABLE "study_materials" ADD COLUMN IF NOT EXISTS "sectionId" UUID;
ALTER TABLE "study_materials" ADD COLUMN IF NOT EXISTS "fileId" UUID;
ALTER TABLE "study_materials" ADD COLUMN IF NOT EXISTS "createdByStaffId" UUID;
CREATE INDEX IF NOT EXISTS "study_materials_sectionId_idx" ON "study_materials"("sectionId");
CREATE INDEX IF NOT EXISTS "study_materials_fileId_idx" ON "study_materials"("fileId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'study_materials_sectionId_fkey') THEN
    ALTER TABLE "study_materials" ADD CONSTRAINT "study_materials_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'study_materials_fileId_fkey') THEN
    ALTER TABLE "study_materials" ADD CONSTRAINT "study_materials_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'study_materials_createdByStaffId_fkey') THEN
    ALTER TABLE "study_materials" ADD CONSTRAINT "study_materials_createdByStaffId_fkey" FOREIGN KEY ("createdByStaffId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
UPDATE "study_materials" SET "fileUrl" = NULL WHERE "fileUrl" LIKE 'https://storage.unilms.edu/%';

-- 4. ContinuousAssessment new columns + safe backfill
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "cohortId" UUID;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "sectionId" UUID;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "createdByStaffId" UUID;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "kind" VARCHAR(30) NOT NULL DEFAULT 'INTERNAL';
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "description" TEXT;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "dueAt" TIMESTAMP(3);
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "allowLateSubmission" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "submissionType" VARCHAR(30) NOT NULL DEFAULT 'BOTH';
CREATE INDEX IF NOT EXISTS "continuous_assessments_sectionId_idx" ON "continuous_assessments"("sectionId");
CREATE INDEX IF NOT EXISTS "continuous_assessments_kind_idx" ON "continuous_assessments"("kind");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'continuous_assessments_cohortId_fkey') THEN
    ALTER TABLE "continuous_assessments" ADD CONSTRAINT "continuous_assessments_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "cohorts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'continuous_assessments_sectionId_fkey') THEN
    ALTER TABLE "continuous_assessments" ADD CONSTRAINT "continuous_assessments_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'continuous_assessments_createdByStaffId_fkey') THEN
    ALTER TABLE "continuous_assessments" ADD CONSTRAINT "continuous_assessments_createdByStaffId_fkey" FOREIGN KEY ("createdByStaffId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

UPDATE "continuous_assessments"
SET "kind" = CASE WHEN LOWER(COALESCE("examType", '')) LIKE '%assignment%' THEN 'ASSIGNMENT' ELSE 'INTERNAL' END;

UPDATE "continuous_assessments" ca
SET "sectionId" = a."sectionId", "cohortId" = a."cohortId"
FROM (
  SELECT "tenantId", "subjectId", MIN("sectionId"::text)::uuid AS "sectionId", MIN("cohortId"::text)::uuid AS "cohortId"
  FROM "faculty_subject_allocations"
  WHERE "sectionId" IS NOT NULL AND "cohortId" IS NOT NULL
  GROUP BY "tenantId", "subjectId"
  HAVING COUNT(DISTINCT "sectionId") = 1
) a
WHERE ca."tenantId" = a."tenantId" AND ca."subjectId" = a."subjectId" AND ca."sectionId" IS NULL;

-- 5. AssignmentSubmission table
CREATE TABLE IF NOT EXISTS "assignment_submissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "text" TEXT,
    "fileId" UUID,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isLate" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(30) NOT NULL DEFAULT 'SUBMITTED',
    "score" DECIMAL(5,2),
    "feedback" TEXT,
    "gradedByStaffId" UUID,
    "gradedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "assignment_submissions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "assignment_submissions_assessmentId_studentId_key" ON "assignment_submissions"("assessmentId", "studentId");
CREATE INDEX IF NOT EXISTS "assignment_submissions_tenantId_idx" ON "assignment_submissions"("tenantId");
CREATE INDEX IF NOT EXISTS "assignment_submissions_studentId_idx" ON "assignment_submissions"("studentId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assignment_submissions_tenantId_fkey') THEN
    ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assignment_submissions_assessmentId_fkey') THEN
    ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "continuous_assessments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assignment_submissions_studentId_fkey') THEN
    ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assignment_submissions_fileId_fkey') THEN
    ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assignment_submissions_gradedByStaffId_fkey') THEN
    ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_gradedByStaffId_fkey" FOREIGN KEY ("gradedByStaffId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 6. FacultySubjectAllocation section backfill + updated unique constraint
UPDATE "faculty_subject_allocations" fsa
SET "sectionId" = s."id"
FROM (
  SELECT "cohortId", MIN("id"::text)::uuid AS "id"
  FROM "sections"
  GROUP BY "cohortId"
  HAVING COUNT(*) = 1
) s
WHERE fsa."cohortId" = s."cohortId" AND fsa."sectionId" IS NULL;

DROP INDEX IF EXISTS "faculty_subject_allocations_tenantId_staffId_subjectId_academi_key";
CREATE UNIQUE INDEX IF NOT EXISTS "faculty_subject_allocations_tenantId_staffId_subjectId_sect_key" ON "faculty_subject_allocations"("tenantId", "staffId", "subjectId", "sectionId", "academicYear");
CREATE INDEX IF NOT EXISTS "faculty_subject_allocations_sectionId_idx" ON "faculty_subject_allocations"("sectionId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'faculty_subject_allocations_cohortId_fkey') THEN
    ALTER TABLE "faculty_subject_allocations" ADD CONSTRAINT "faculty_subject_allocations_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "cohorts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'faculty_subject_allocations_sectionId_fkey') THEN
    ALTER TABLE "faculty_subject_allocations" ADD CONSTRAINT "faculty_subject_allocations_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
