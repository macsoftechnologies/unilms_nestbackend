-- Group 2 invoice sequence + Group 3 placements schema
CREATE SEQUENCE IF NOT EXISTS invoice_number_seq START 1;

ALTER TABLE "placement_drives"
  ADD COLUMN IF NOT EXISTS "roundsCount" INTEGER NOT NULL DEFAULT 2;

CREATE TABLE IF NOT EXISTS "placement_drive_eligibilities" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "driveId" UUID NOT NULL,
  "programId" UUID,
  "cohortId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "placement_drive_eligibilities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "placement_drive_eligibilities_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "placement_drive_eligibilities_driveId_fkey" FOREIGN KEY ("driveId") REFERENCES "placement_drives"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "placement_drive_eligibilities_programId_fkey" FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "placement_drive_eligibilities_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "cohorts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "placement_drive_eligibilities_tenantId_idx" ON "placement_drive_eligibilities"("tenantId");
CREATE INDEX IF NOT EXISTS "placement_drive_eligibilities_driveId_idx" ON "placement_drive_eligibilities"("driveId");
CREATE INDEX IF NOT EXISTS "placement_drive_eligibilities_programId_idx" ON "placement_drive_eligibilities"("programId");
CREATE INDEX IF NOT EXISTS "placement_drive_eligibilities_cohortId_idx" ON "placement_drive_eligibilities"("cohortId");

ALTER TABLE "placement_applications"
  ADD COLUMN IF NOT EXISTS "roundNumber" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "resumeFileId" UUID;

ALTER TABLE "placement_applications"
  ALTER COLUMN "currentRound" SET DEFAULT 'Applied',
  ALTER COLUMN "status" SET DEFAULT 'Applied';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'placement_applications_resumeFileId_fkey'
  ) THEN
    ALTER TABLE "placement_applications"
      ADD CONSTRAINT "placement_applications_resumeFileId_fkey"
      FOREIGN KEY ("resumeFileId") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "placement_offers"
  ADD COLUMN IF NOT EXISTS "driveId" UUID,
  ADD COLUMN IF NOT EXISTS "applicationId" UUID;
