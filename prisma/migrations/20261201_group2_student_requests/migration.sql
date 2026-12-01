-- Group 2: Student Leave, Exam Applications, Hostel Requests, and Certificate Requests

-- 1. Exam.examFee & HostelRoom.monthlyFee
ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "examFee" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "hostel_rooms" ADD COLUMN IF NOT EXISTS "monthlyFee" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- 2. StudentLeaveRequest
CREATE TABLE IF NOT EXISTS "student_leave_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "sectionId" UUID,
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "sessions" VARCHAR(30) NOT NULL DEFAULT 'FULL',
    "reason" TEXT NOT NULL,
    "attachmentFileId" UUID,
    "status" VARCHAR(30) NOT NULL DEFAULT 'Pending',
    "decidedByStaffId" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "student_leave_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "student_leave_requests_tenantId_idx" ON "student_leave_requests"("tenantId");
CREATE INDEX IF NOT EXISTS "student_leave_requests_studentId_idx" ON "student_leave_requests"("studentId");
CREATE INDEX IF NOT EXISTS "student_leave_requests_sectionId_idx" ON "student_leave_requests"("sectionId");
CREATE INDEX IF NOT EXISTS "student_leave_requests_status_idx" ON "student_leave_requests"("status");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_leave_requests_tenantId_fkey') THEN
    ALTER TABLE "student_leave_requests" ADD CONSTRAINT "student_leave_requests_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_leave_requests_studentId_fkey') THEN
    ALTER TABLE "student_leave_requests" ADD CONSTRAINT "student_leave_requests_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_leave_requests_attachmentFileId_fkey') THEN
    ALTER TABLE "student_leave_requests" ADD CONSTRAINT "student_leave_requests_attachmentFileId_fkey" FOREIGN KEY ("attachmentFileId") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. HostelRequest
CREATE TABLE IF NOT EXISTS "hostel_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenantId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "preferredHostelId" UUID,
    "roomType" VARCHAR(50),
    "fromDate" DATE NOT NULL,
    "reason" TEXT,
    "status" VARCHAR(30) NOT NULL DEFAULT 'Pending',
    "decidedByStaffId" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "allocationId" UUID,
    "invoiceId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "hostel_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "hostel_requests_tenantId_idx" ON "hostel_requests"("tenantId");
CREATE INDEX IF NOT EXISTS "hostel_requests_studentId_idx" ON "hostel_requests"("studentId");
CREATE INDEX IF NOT EXISTS "hostel_requests_status_idx" ON "hostel_requests"("status");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hostel_requests_tenantId_fkey') THEN
    ALTER TABLE "hostel_requests" ADD CONSTRAINT "hostel_requests_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hostel_requests_studentId_fkey') THEN
    ALTER TABLE "hostel_requests" ADD CONSTRAINT "hostel_requests_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. StudentCertificateRequest updates + sequence
CREATE SEQUENCE IF NOT EXISTS "certificate_number_seq" START WITH 1001;
ALTER TABLE "student_certificate_requests" ADD COLUMN IF NOT EXISTS "certificateNumber" VARCHAR(100);
ALTER TABLE "student_certificate_requests" ADD COLUMN IF NOT EXISTS "fileId" UUID;
ALTER TABLE "student_certificate_requests" ADD COLUMN IF NOT EXISTS "issuedByStaffId" UUID;
ALTER TABLE "student_certificate_requests" ADD COLUMN IF NOT EXISTS "issuedAt" TIMESTAMP(3);
ALTER TABLE "student_certificate_requests" ADD COLUMN IF NOT EXISTS "rejectReason" TEXT;
ALTER TABLE "student_certificate_requests" ALTER COLUMN "status" SET DEFAULT 'Pending';
UPDATE "student_certificate_requests" SET "status" = 'Pending' WHERE "status" = 'Under Review';
CREATE INDEX IF NOT EXISTS "student_certificate_requests_status_idx" ON "student_certificate_requests"("status");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_certificate_requests_studentId_fkey') THEN
    ALTER TABLE "student_certificate_requests" ADD CONSTRAINT "student_certificate_requests_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_certificate_requests_fileId_fkey') THEN
    ALTER TABLE "student_certificate_requests" ADD CONSTRAINT "student_certificate_requests_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 5. StudentExamRegistration updates + hall ticket sequence
CREATE SEQUENCE IF NOT EXISTS "hall_ticket_number_seq" START WITH 1001;
ALTER TABLE "student_exam_registrations" ALTER COLUMN "hallTicketNumber" DROP NOT NULL;
ALTER TABLE "student_exam_registrations" ALTER COLUMN "feeStatus" SET DEFAULT 'No Fee';
ALTER TABLE "student_exam_registrations" ALTER COLUMN "status" SET DEFAULT 'Pending';
ALTER TABLE "student_exam_registrations" ADD COLUMN IF NOT EXISTS "approvedByStaffId" UUID;
ALTER TABLE "student_exam_registrations" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "student_exam_registrations" ADD COLUMN IF NOT EXISTS "rejectReason" TEXT;
ALTER TABLE "student_exam_registrations" ADD COLUMN IF NOT EXISTS "invoiceId" UUID;
CREATE INDEX IF NOT EXISTS "student_exam_registrations_status_idx" ON "student_exam_registrations"("status");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_exam_registrations_studentId_fkey') THEN
    ALTER TABLE "student_exam_registrations" ADD CONSTRAINT "student_exam_registrations_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
