ALTER TABLE "period_attendances"
  ADD COLUMN IF NOT EXISTS "correctedBy" UUID,
  ADD COLUMN IF NOT EXISTS "correctedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "correctionReason" TEXT;

CREATE TABLE IF NOT EXISTS "attendance_condonations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "subjectId" UUID NOT NULL,
  "academicYear" VARCHAR(50) NOT NULL,
  "semester" VARCHAR(50) NOT NULL,
  "pctAtApproval" DECIMAL(5,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "evidenceFileId" UUID,
  "approvedByUserId" UUID NOT NULL,
  "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "attendance_condonations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "attendance_condonations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "attendance_condonations_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "attendance_condonations_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "attendance_condonations_tenantId_studentId_subjectId_academicYear_semester_key"
  ON "attendance_condonations"("tenantId", "studentId", "subjectId", "academicYear", "semester");

CREATE INDEX IF NOT EXISTS "attendance_condonations_tenantId_studentId_idx"
  ON "attendance_condonations"("tenantId", "studentId");
