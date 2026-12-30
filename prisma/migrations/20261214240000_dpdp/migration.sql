-- F4: DPDP basics (additive only)

ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "dpoContact" JSONB;

CREATE TABLE IF NOT EXISTS "privacy_notices" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "version" VARCHAR(30) NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "body" TEXT NOT NULL,
  "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "privacy_notices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "privacy_notices_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "privacy_notices_tenantId_version_key" ON "privacy_notices"("tenantId", "version");
CREATE INDEX IF NOT EXISTS "privacy_notices_tenantId_active_idx" ON "privacy_notices"("tenantId", "active");

CREATE TABLE IF NOT EXISTS "consent_records" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "subjectType" VARCHAR(30) NOT NULL,
  "subjectId" UUID NOT NULL,
  "noticeVersion" VARCHAR(30) NOT NULL,
  "purposes" JSONB NOT NULL,
  "givenBy" VARCHAR(20) NOT NULL DEFAULT 'SELF',
  "guardianId" UUID,
  "ip" VARCHAR(100),
  "userAgent" VARCHAR(500),
  "givenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "withdrawnAt" TIMESTAMP(3),

  CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "consent_records_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "consent_records_tenantId_subjectType_subjectId_idx" ON "consent_records"("tenantId", "subjectType", "subjectId");

CREATE TABLE IF NOT EXISTS "data_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "requesterType" VARCHAR(30) NOT NULL,
  "requesterId" UUID NOT NULL,
  "type" VARCHAR(30) NOT NULL,
  "details" TEXT,
  "status" VARCHAR(30) NOT NULL DEFAULT 'OPEN',
  "dueBy" TIMESTAMP(3) NOT NULL,
  "handledBy" UUID,
  "resolution" TEXT,
  "fileId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMP(3),

  CONSTRAINT "data_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "data_requests_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "data_requests_tenantId_status_idx" ON "data_requests"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "data_requests_tenantId_requesterId_idx" ON "data_requests"("tenantId", "requesterId");

CREATE TABLE IF NOT EXISTS "retention_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "dataType" VARCHAR(50) NOT NULL,
  "keepMonths" INTEGER NOT NULL DEFAULT 12,
  "action" VARCHAR(20) NOT NULL DEFAULT 'ANONYMISE',
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "retention_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "retention_rules_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "retention_rules_tenantId_dataType_key" ON "retention_rules"("tenantId", "dataType");

CREATE TABLE IF NOT EXISTS "breach_incidents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "detectedAt" TIMESTAMP(3) NOT NULL,
  "description" TEXT NOT NULL,
  "dataTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "peopleAffected" INTEGER NOT NULL DEFAULT 0,
  "actions" TEXT NOT NULL,
  "notifiedBoardAt" TIMESTAMP(3),
  "notifiedPeopleAt" TIMESTAMP(3),
  "status" VARCHAR(30) NOT NULL DEFAULT 'OPEN',
  "createdBy" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "breach_incidents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "breach_incidents_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "breach_incidents_tenantId_status_idx" ON "breach_incidents"("tenantId", "status");
