-- Case-insensitive, whitespace-trimmed unique index on rollNumber per tenant (D1b)
CREATE UNIQUE INDEX IF NOT EXISTS "student_profiles_tenant_rollno_key"
  ON "student_profiles"("tenantId", UPPER(TRIM("rollNumber"))) WHERE "rollNumber" IS NOT NULL;
