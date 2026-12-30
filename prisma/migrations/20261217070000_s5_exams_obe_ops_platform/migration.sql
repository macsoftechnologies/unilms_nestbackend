-- S5: Exams, OBE, Operations & Platform (Sections 8 & 9)
-- Additive migration only (IF NOT EXISTS)

-- 1. Regulation: Class award & grace mark rules
ALTER TABLE "regulations"
  ADD COLUMN IF NOT EXISTS "classAwardRulesJson" JSONB,
  ADD COLUMN IF NOT EXISTS "graceMaxPerSubject" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS "graceMaxPerSemester" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS "graceOnlyToPass" BOOLEAN NOT NULL DEFAULT true;

-- 2. Transcripts / Consolidated Marks Memos
CREATE TABLE IF NOT EXISTS "transcript_issues" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "kind" VARCHAR(20) NOT NULL DEFAULT 'CONSOLIDATED',
  "semester" INTEGER,
  "documentNo" VARCHAR(40) NOT NULL,
  "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "issuedBy" UUID,
  "verificationToken" VARCHAR(64) NOT NULL,
  "snapshotJson" JSONB NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  "revokeReason" TEXT,
  CONSTRAINT "transcript_issues_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "transcript_issues_tenantId_documentNo_key" ON "transcript_issues"("tenantId", "documentNo");
CREATE UNIQUE INDEX IF NOT EXISTS "transcript_issues_verificationToken_key" ON "transcript_issues"("verificationToken");
CREATE INDEX IF NOT EXISTS "transcript_issues_tenantId_studentId_idx" ON "transcript_issues"("tenantId", "studentId");

-- 3. Grace & Moderation Marks
CREATE TABLE IF NOT EXISTS "exam_mark_adjustments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "kind" VARCHAR(20) NOT NULL,
  "examMarkId" UUID,
  "scheduleId" UUID,
  "marksAdded" DECIMAL(5,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "approvedBy" UUID,
  "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cancelledAt" TIMESTAMP(3),
  "cancelledBy" UUID,
  CONSTRAINT "exam_mark_adjustments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "exam_mark_adjustments_tenantId_examMarkId_idx" ON "exam_mark_adjustments"("tenantId", "examMarkId");
CREATE INDEX IF NOT EXISTS "exam_mark_adjustments_tenantId_scheduleId_idx" ON "exam_mark_adjustments"("tenantId", "scheduleId");

-- 4. Malpractice Cases
CREATE TABLE IF NOT EXISTS "malpractice_cases" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "scheduleId" UUID NOT NULL,
  "reportedBy" UUID,
  "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "category" VARCHAR(30) NOT NULL,
  "description" TEXT NOT NULL,
  "evidenceFileIds" JSONB,
  "hearingAt" TIMESTAMP(3),
  "decision" VARCHAR(30),
  "debarSemesters" INTEGER,
  "decidedBy" UUID,
  "decidedAt" TIMESTAMP(3),
  "decisionNotes" TEXT,
  "status" VARCHAR(20) NOT NULL DEFAULT 'REPORTED',
  CONSTRAINT "malpractice_cases_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "malpractice_cases_tenantId_studentId_idx" ON "malpractice_cases"("tenantId", "studentId");
CREATE INDEX IF NOT EXISTS "malpractice_cases_tenantId_status_idx" ON "malpractice_cases"("tenantId", "status");

-- 5. OBE Surveys extensions & Action-Taken Plans
ALTER TABLE "surveys"
  ADD COLUMN IF NOT EXISTS "programId" UUID,
  ADD COLUMN IF NOT EXISTS "cohortId" UUID;
ALTER TABLE "survey_questions"
  ADD COLUMN IF NOT EXISTS "outcomeCodesJson" JSONB;

CREATE TABLE IF NOT EXISTS "obe_action_plans" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "programId" UUID NOT NULL,
  "level" VARCHAR(10) NOT NULL,
  "outcomeId" UUID NOT NULL,
  "subjectId" UUID,
  "academicYear" VARCHAR(20) NOT NULL,
  "targetLevel" DECIMAL(4,2) NOT NULL DEFAULT 0,
  "attainedLevel" DECIMAL(4,2) NOT NULL DEFAULT 0,
  "gapReason" TEXT,
  "actionPlanned" TEXT,
  "responsibleStaffId" UUID,
  "dueDate" DATE,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PLANNED',
  "evidenceFileIds" JSONB,
  "verifiedBy" UUID,
  "verifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "obe_action_plans_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "obe_action_plans_tenantId_programId_academicYear_idx" ON "obe_action_plans"("tenantId", "programId", "academicYear");

-- 6. ID Cards
CREATE TABLE IF NOT EXISTS "id_card_templates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "audience" VARCHAR(20) NOT NULL DEFAULT 'STUDENT',
  "orientation" VARCHAR(20) NOT NULL DEFAULT 'PORTRAIT',
  "fieldsJson" JSONB,
  "colour" VARCHAR(30) DEFAULT '#1E3A8A',
  "validityText" VARCHAR(120),
  "signatureFileId" UUID,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "id_card_templates_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "id_card_templates_tenantId_audience_idx" ON "id_card_templates"("tenantId", "audience");

ALTER TABLE "student_profiles"
  ADD COLUMN IF NOT EXISTS "photoFileId" UUID,
  ADD COLUMN IF NOT EXISTS "idCardNo" VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "idCardIssuedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "idCardVerificationToken" VARCHAR(64);

ALTER TABLE "staff_profiles"
  ADD COLUMN IF NOT EXISTS "photoFileId" UUID,
  ADD COLUMN IF NOT EXISTS "bloodGroup" VARCHAR(10),
  ADD COLUMN IF NOT EXISTS "idCardNo" VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "idCardIssuedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "idCardVerificationToken" VARCHAR(64);

-- 7. Hostel Room Changes
CREATE TABLE IF NOT EXISTS "hostel_room_changes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "allocationId" UUID NOT NULL,
  "fromRoomId" UUID NOT NULL,
  "toRoomId" UUID NOT NULL,
  "fromBed" VARCHAR(20),
  "toBed" VARCHAR(20),
  "reason" TEXT NOT NULL,
  "requestedBy" VARCHAR(10) NOT NULL DEFAULT 'WARDEN',
  "status" VARCHAR(20) NOT NULL DEFAULT 'REQUESTED',
  "decidedBy" UUID,
  "decidedAt" TIMESTAMP(3),
  "effectiveDate" DATE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "hostel_room_changes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "hostel_room_changes_tenantId_status_idx" ON "hostel_room_changes"("tenantId", "status");

-- 8. Vehicle & Driver Documents
CREATE TABLE IF NOT EXISTS "vehicle_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "vehicleId" UUID,
  "driverStaffId" UUID,
  "docType" VARCHAR(20) NOT NULL,
  "docNumber" VARCHAR(60) NOT NULL,
  "issuedOn" DATE,
  "expiresOn" DATE NOT NULL,
  "fileId" UUID,
  "remindDaysBefore" INTEGER NOT NULL DEFAULT 30,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "vehicle_documents_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "vehicle_documents_tenantId_vehicleId_idx" ON "vehicle_documents"("tenantId", "vehicleId");
CREATE INDEX IF NOT EXISTS "vehicle_documents_tenantId_expiresOn_idx" ON "vehicle_documents"("tenantId", "expiresOn");

-- 9. Library Settings & Lost/Damaged
CREATE TABLE IF NOT EXISTS "library_settings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "finePerDay" DECIMAL(8,2) NOT NULL DEFAULT 2.00,
  "graceDays" INTEGER NOT NULL DEFAULT 0,
  "maxFinePerBook" DECIMAL(8,2),
  "studentMaxBooks" INTEGER NOT NULL DEFAULT 3,
  "staffMaxBooks" INTEGER NOT NULL DEFAULT 10,
  "studentLoanDays" INTEGER NOT NULL DEFAULT 14,
  "staffLoanDays" INTEGER NOT NULL DEFAULT 30,
  "maxRenewals" INTEGER NOT NULL DEFAULT 2,
  "lostBookCharge" VARCHAR(20) NOT NULL DEFAULT 'BOOK_PRICE_PLUS_FEE',
  "processingFee" DECIMAL(8,2) NOT NULL DEFAULT 100.00,
  "maxUnpaidFineLimit" DECIMAL(8,2) NOT NULL DEFAULT 500.00,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "library_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "library_settings_tenantId_key" ON "library_settings"("tenantId");

ALTER TABLE "library_issues"
  ADD COLUMN IF NOT EXISTS "chargeAmount" DECIMAL(10,2),
  ADD COLUMN IF NOT EXISTS "chargeAdjustmentId" UUID;

-- 10. Password Reset Tokens & Job Runs
CREATE TABLE IF NOT EXISTS "password_reset_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "tokenHash" VARCHAR(128) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "requestIp" VARCHAR(64),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "password_reset_tokens_userId_idx" ON "password_reset_tokens"("userId");
CREATE INDEX IF NOT EXISTS "password_reset_tokens_tokenHash_idx" ON "password_reset_tokens"("tokenHash");

ALTER TABLE "job_runs"
  ADD COLUMN IF NOT EXISTS "status" VARCHAR(20) DEFAULT 'SUCCESS',
  ADD COLUMN IF NOT EXISTS "summary" TEXT,
  ADD COLUMN IF NOT EXISTS "startedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "finishedAt" TIMESTAMP(3);
