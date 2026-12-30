ALTER TABLE "academic_notices"
  ADD COLUMN IF NOT EXISTS "expiryDate" TIMESTAMP(3);
