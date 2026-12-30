-- Employment type of a staff member (values come from HR → HR Settings → Employment Types).
ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "employmentType" VARCHAR(100);
