-- Staff specialization (subject area) shown on staff and faculty profiles
ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "specialization" VARCHAR(255);
