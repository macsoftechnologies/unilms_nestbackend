CREATE TABLE IF NOT EXISTS "staff_appraisals" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "staffId" UUID NOT NULL,
  "cycle" VARCHAR(50) NOT NULL,
  "reviewerUserId" UUID,
  "selfScore" DECIMAL(5,2),
  "reviewerScore" DECIMAL(5,2),
  "finalRating" VARCHAR(50),
  "strengths" TEXT,
  "improvements" TEXT,
  "status" VARCHAR(30) NOT NULL DEFAULT 'Draft',
  "submittedAt" TIMESTAMP(3),
  "reviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "staff_appraisals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "staff_appraisals_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "staff_appraisals_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "staff_appraisals_tenantId_staffId_cycle_key"
  ON "staff_appraisals"("tenantId", "staffId", "cycle");

CREATE INDEX IF NOT EXISTS "staff_appraisals_tenantId_cycle_idx"
  ON "staff_appraisals"("tenantId", "cycle");
