ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "apaarId" VARCHAR(12);
ALTER TABLE "applications"     ADD COLUMN IF NOT EXISTS "apaarId" VARCHAR(12);
CREATE UNIQUE INDEX IF NOT EXISTS "student_profiles_tenant_apaar_key" ON "student_profiles"("tenantId","apaarId") WHERE "apaarId" IS NOT NULL;
