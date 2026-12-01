-- Phase 2: Server-side sequences for Transport & External Registrations + Examination & GradingScale tables
CREATE SEQUENCE IF NOT EXISTS transport_gps_seq START 1;
CREATE SEQUENCE IF NOT EXISTS transport_route_seq START 1;
CREATE SEQUENCE IF NOT EXISTS transport_pass_seq START 1;
CREATE SEQUENCE IF NOT EXISTS transport_rfid_seq START 1;
CREATE SEQUENCE IF NOT EXISTS exam_ext_reg_seq START 1;

CREATE TABLE IF NOT EXISTS "exam_invigilation_duties" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "examName" VARCHAR(255) NOT NULL,
  "examDate" DATE NOT NULL,
  "sessionSlot" VARCHAR(50) NOT NULL DEFAULT 'FN',
  "hallRoom" VARCHAR(100) NOT NULL,
  "staffId" UUID,
  "facultyName" VARCHAR(255) NOT NULL,
  "role" VARCHAR(100) NOT NULL DEFAULT 'Invigilator',
  "status" VARCHAR(50) NOT NULL DEFAULT 'Assigned',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "exam_invigilation_duties_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "exam_invigilation_duties_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "exam_invigilation_duties_tenantId_examDate_idx" ON "exam_invigilation_duties"("tenantId", "examDate");

CREATE TABLE IF NOT EXISTS "exam_question_papers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "examName" VARCHAR(255) NOT NULL,
  "subjectCode" VARCHAR(100) NOT NULL,
  "subjectName" VARCHAR(255) NOT NULL,
  "setLabel" VARCHAR(50) NOT NULL DEFAULT 'Set A',
  "facultyName" VARCHAR(255),
  "maxMarks" INTEGER NOT NULL DEFAULT 100,
  "durationMinutes" INTEGER NOT NULL DEFAULT 180,
  "instructions" TEXT,
  "questionsJson" JSONB,
  "status" VARCHAR(50) NOT NULL DEFAULT 'Draft',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "exam_question_papers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "exam_question_papers_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "exam_question_papers_tenantId_subjectCode_idx" ON "exam_question_papers"("tenantId", "subjectCode");

CREATE TABLE IF NOT EXISTS "exam_external_registrations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "regNumber" VARCHAR(100) NOT NULL,
  "studentName" VARCHAR(255) NOT NULL,
  "rollNumber" VARCHAR(100),
  "universityName" VARCHAR(255),
  "examName" VARCHAR(255) NOT NULL,
  "subjectCodes" TEXT,
  "feeAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "paymentStatus" VARCHAR(50) NOT NULL DEFAULT 'Pending',
  "status" VARCHAR(50) NOT NULL DEFAULT 'Registered',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "exam_external_registrations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "exam_external_registrations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "exam_external_registrations_tenantId_regNumber_key" ON "exam_external_registrations"("tenantId", "regNumber");
CREATE INDEX IF NOT EXISTS "exam_external_registrations_tenantId_idx" ON "exam_external_registrations"("tenantId");

CREATE TABLE IF NOT EXISTS "exam_finance_records" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "examName" VARCHAR(255) NOT NULL,
  "category" VARCHAR(100) NOT NULL,
  "payeeName" VARCHAR(255) NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "status" VARCHAR(50) NOT NULL DEFAULT 'Pending',
  "remarks" TEXT,
  "recordDate" DATE NOT NULL DEFAULT CURRENT_DATE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "exam_finance_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "exam_finance_records_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "exam_finance_records_tenantId_idx" ON "exam_finance_records"("tenantId");

CREATE TABLE IF NOT EXISTS "grading_scales" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "regulationCode" VARCHAR(100),
  "scheduleId" UUID,
  "bandsJson" JSONB NOT NULL,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "grading_scales_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "grading_scales_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "grading_scales_tenantId_scheduleId_idx" ON "grading_scales"("tenantId", "scheduleId");
CREATE INDEX IF NOT EXISTS "grading_scales_tenantId_regulationCode_idx" ON "grading_scales"("tenantId", "regulationCode");
