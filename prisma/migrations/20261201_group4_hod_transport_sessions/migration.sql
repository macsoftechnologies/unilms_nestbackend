-- Group 4: transport pass sequence, transport_requests, transport_routes.annualFee, class_sessions.sectionId
CREATE SEQUENCE IF NOT EXISTS transport_pass_number_seq START 1;

ALTER TABLE "transport_routes"
  ADD COLUMN IF NOT EXISTS "annualFee" DECIMAL(10, 2) NOT NULL DEFAULT 0;

ALTER TABLE "class_sessions"
  ADD COLUMN IF NOT EXISTS "sectionId" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'class_sessions_sectionId_fkey'
  ) THEN
    ALTER TABLE "class_sessions"
      ADD CONSTRAINT "class_sessions_sectionId_fkey"
      FOREIGN KEY ("sectionId") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "transport_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "routeId" UUID NOT NULL,
  "stopId" UUID,
  "academicYear" VARCHAR(50) NOT NULL DEFAULT '2026-2027',
  "reason" TEXT,
  "status" VARCHAR(30) NOT NULL DEFAULT 'Pending',
  "decidedByStaffId" UUID,
  "decidedAt" TIMESTAMP(3),
  "decisionNote" TEXT,
  "subscriptionId" UUID,
  "invoiceId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "transport_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "transport_requests_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "transport_requests_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "transport_requests_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "transport_routes"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "transport_requests_tenantId_idx" ON "transport_requests"("tenantId");
CREATE INDEX IF NOT EXISTS "transport_requests_studentId_idx" ON "transport_requests"("studentId");
CREATE INDEX IF NOT EXISTS "transport_requests_routeId_idx" ON "transport_requests"("routeId");
CREATE INDEX IF NOT EXISTS "transport_requests_status_idx" ON "transport_requests"("status");
