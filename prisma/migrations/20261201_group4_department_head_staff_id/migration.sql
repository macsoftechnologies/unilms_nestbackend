-- Add headStaffId to departments and backfill from matching staff/HOD profiles
ALTER TABLE "departments"
  ADD COLUMN IF NOT EXISTS "headStaffId" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'departments_headStaffId_fkey'
  ) THEN
    ALTER TABLE "departments"
      ADD CONSTRAINT "departments_headStaffId_fkey"
      FOREIGN KEY ("headStaffId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Backfill headStaffId where headOfDepartment matches staff full name
UPDATE "departments" d
SET "headStaffId" = s."id"
FROM "staff_profiles" s
WHERE d."headStaffId" IS NULL
  AND d."tenantId" = s."tenantId"
  AND d."headOfDepartment" IS NOT NULL
  AND LOWER(TRIM(CONCAT(s."firstName", ' ', COALESCE(s."lastName", '')))) = LOWER(TRIM(d."headOfDepartment"));

-- Backfill headStaffId for departments that have an active HOD user (email like hod.% or designation Professor & HOD) in that department
UPDATE "departments" d
SET "headStaffId" = s."id"
FROM "staff_profiles" s
WHERE d."headStaffId" IS NULL
  AND d."tenantId" = s."tenantId"
  AND s."departmentId" = d."id"
  AND (LOWER(COALESCE(s."email", '')) LIKE 'hod.%' OR LOWER(COALESCE(s."designation", '')) LIKE '%& hod%');
