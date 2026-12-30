-- AC1: sanctioned intake per program and academic year (NAAC 2.1.1 / NBA 4.1 / NIRF)
CREATE TABLE IF NOT EXISTS "program_intakes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "programId" UUID NOT NULL,
  "academicYear" VARCHAR(50) NOT NULL,
  "sanctionedIntake" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "program_intakes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "program_intakes_programId_academicYear_key" ON "program_intakes"("programId", "academicYear");
CREATE INDEX IF NOT EXISTS "program_intakes_tenantId_academicYear_idx" ON "program_intakes"("tenantId", "academicYear");
DO $$ BEGIN
  ALTER TABLE "program_intakes" ADD CONSTRAINT "program_intakes_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "program_intakes" ADD CONSTRAINT "program_intakes_programId_fkey" FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
