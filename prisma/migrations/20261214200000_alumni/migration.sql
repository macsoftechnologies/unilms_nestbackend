-- F10: Alumni profiles and contributions (additive only)

CREATE TABLE "alumni_profiles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "passingYear" INTEGER NOT NULL,
  "programId" UUID NOT NULL,
  "status" VARCHAR(30) NOT NULL DEFAULT 'UNKNOWN',
  "organisation" VARCHAR(255),
  "role" VARCHAR(255),
  "city" VARCHAR(150),
  "linkedinUrl" VARCHAR(500),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "alumni_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "alumni_profiles_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "alumni_profiles_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "alumni_profiles_programId_fkey" FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "alumni_profiles_studentId_key" ON "alumni_profiles"("studentId");
CREATE INDEX "alumni_profiles_tenantId_passingYear_idx" ON "alumni_profiles"("tenantId", "passingYear");
CREATE INDEX "alumni_profiles_tenantId_programId_idx" ON "alumni_profiles"("tenantId", "programId");
CREATE INDEX "alumni_profiles_tenantId_status_idx" ON "alumni_profiles"("tenantId", "status");

CREATE TABLE "alumni_contributions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "alumniId" UUID NOT NULL,
  "date" DATE NOT NULL,
  "type" VARCHAR(30) NOT NULL,
  "amount" DECIMAL(14, 2),
  "description" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "alumni_contributions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "alumni_contributions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "alumni_contributions_alumniId_fkey" FOREIGN KEY ("alumniId") REFERENCES "alumni_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "alumni_contributions_tenantId_alumniId_idx" ON "alumni_contributions"("tenantId", "alumniId");
CREATE INDEX "alumni_contributions_tenantId_date_idx" ON "alumni_contributions"("tenantId", "date");
