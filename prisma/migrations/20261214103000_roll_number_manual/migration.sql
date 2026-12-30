ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "universityRegNo" VARCHAR(50);
CREATE UNIQUE INDEX IF NOT EXISTS "student_profiles_tenant_univreg_key"
  ON "student_profiles"("tenantId","universityRegNo") WHERE "universityRegNo" IS NOT NULL;
