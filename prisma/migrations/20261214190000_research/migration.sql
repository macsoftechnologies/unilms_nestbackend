-- F6: Research and publications (additive only)

CREATE TABLE "research_outputs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "staffId" UUID NOT NULL,
  "type" VARCHAR(40) NOT NULL,
  "title" VARCHAR(500) NOT NULL,
  "venue" VARCHAR(255),
  "issnIsbn" VARCHAR(100),
  "indexing" VARCHAR(30) NOT NULL DEFAULT 'NONE',
  "publishedOn" DATE,
  "coAuthors" TEXT,
  "doiUrl" VARCHAR(500),
  "amount" DECIMAL(14, 2),
  "agency" VARCHAR(255),
  "academicYear" VARCHAR(50) NOT NULL,
  "fileIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" VARCHAR(30) NOT NULL DEFAULT 'SUBMITTED',
  "verifiedBy" UUID,
  "verifiedAt" TIMESTAMP(3),
  "remarks" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "research_outputs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "research_outputs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "research_outputs_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "research_outputs_tenantId_staffId_idx" ON "research_outputs"("tenantId", "staffId");
CREATE INDEX "research_outputs_tenantId_academicYear_type_idx" ON "research_outputs"("tenantId", "academicYear", "type");
