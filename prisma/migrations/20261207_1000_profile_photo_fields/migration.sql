-- Columns added to schema.prisma without a migration: photos, extra student details,
-- and the regulation an applicant is admitted under. All additive and nullable.

ALTER TABLE "applications"
  ADD COLUMN IF NOT EXISTS "photoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "regulationId" UUID;

ALTER TABLE "student_profiles"
  ADD COLUMN IF NOT EXISTS "photoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "motherName" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "aadharNumber" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "emergencyContact" VARCHAR(50),
  ADD COLUMN IF NOT EXISTS "city" VARCHAR(100),
  ADD COLUMN IF NOT EXISTS "state" VARCHAR(100),
  ADD COLUMN IF NOT EXISTS "pincode" VARCHAR(20);

ALTER TABLE "staff_profiles"
  ADD COLUMN IF NOT EXISTS "specialization" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "photoUrl" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'applications_regulationId_fkey') THEN
    ALTER TABLE "applications"
      ADD CONSTRAINT "applications_regulationId_fkey"
      FOREIGN KEY ("regulationId") REFERENCES "regulations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
