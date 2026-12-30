-- F3: Accreditation (NAAC / NBA / NIRF) + StaffProfile.highestQualification (additive only)

ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "highestQualification" VARCHAR(100);

CREATE TABLE "accreditation_frameworks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(30) NOT NULL,
  "version" VARCHAR(30) NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "accreditation_frameworks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "accreditation_frameworks_code_version_key" ON "accreditation_frameworks"("code", "version");

CREATE TABLE "accreditation_metrics" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "frameworkId" UUID NOT NULL,
  "criterion" VARCHAR(120) NOT NULL,
  "code" VARCHAR(40) NOT NULL,
  "title" VARCHAR(500) NOT NULL,
  "type" VARCHAR(30) NOT NULL DEFAULT 'QUANTITATIVE',
  "source" VARCHAR(80) NOT NULL DEFAULT 'MANUAL',
  "unit" VARCHAR(60),
  "order" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "accreditation_metrics_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accreditation_metrics_frameworkId_fkey" FOREIGN KEY ("frameworkId") REFERENCES "accreditation_frameworks"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "accreditation_metrics_frameworkId_code_key" ON "accreditation_metrics"("frameworkId", "code");
CREATE INDEX "accreditation_metrics_frameworkId_criterion_order_idx" ON "accreditation_metrics"("frameworkId", "criterion", "order");

CREATE TABLE "accreditation_evidences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "metricId" UUID NOT NULL,
  "academicYear" VARCHAR(50) NOT NULL,
  "value" JSONB,
  "narrative" TEXT,
  "fileIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "ownerStaffId" UUID,
  "status" VARCHAR(30) NOT NULL DEFAULT 'DRAFT',
  "comments" TEXT,
  "updatedBy" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "accreditation_evidences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "accreditation_evidences_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "accreditation_evidences_metricId_fkey" FOREIGN KEY ("metricId") REFERENCES "accreditation_metrics"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "accreditation_evidences_ownerStaffId_fkey" FOREIGN KEY ("ownerStaffId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "accreditation_evidences_tenantId_metricId_academicYear_key" ON "accreditation_evidences"("tenantId", "metricId", "academicYear");
CREATE INDEX "accreditation_evidences_tenantId_academicYear_idx" ON "accreditation_evidences"("tenantId", "academicYear");
