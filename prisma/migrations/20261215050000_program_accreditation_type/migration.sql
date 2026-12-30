-- Program accreditation type: decides which standard Program Outcomes (POs) a program gets.
-- ENGINEERING | MANAGEMENT | PHARMACY | COMPUTER_APPLICATIONS | ARCHITECTURE | GENERAL
ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "accreditationType" VARCHAR(30) NOT NULL DEFAULT 'ENGINEERING';

-- One-time backfill from the old name-based guess (the college can correct it on the Programs page).
UPDATE "programs" p SET "accreditationType" = CASE
    WHEN UPPER(p."code" || ' ' || p."name" || ' ' || COALESCE(d."name", '') || ' ' || COALESCE(d."code", '')) ~ '(MBA|PGDM|MANAGEMENT|\mBBA\M|BUSINESS ADMIN)' THEN 'MANAGEMENT'
    WHEN UPPER(p."code" || ' ' || p."name" || ' ' || COALESCE(d."name", '') || ' ' || COALESCE(d."code", '')) ~ 'PHARM' THEN 'PHARMACY'
    WHEN UPPER(p."code" || ' ' || p."name" || ' ' || COALESCE(d."name", '') || ' ' || COALESCE(d."code", '')) ~ '(\mMCA\M|COMPUTER APPLICATION)' THEN 'COMPUTER_APPLICATIONS'
    WHEN UPPER(p."code" || ' ' || p."name" || ' ' || COALESCE(d."name", '') || ' ' || COALESCE(d."code", '')) ~ '(B\.? ?ARCH\M|ARCHITECTURE)' THEN 'ARCHITECTURE'
    WHEN UPPER(p."code" || ' ' || p."name" || ' ' || COALESCE(d."name", '') || ' ' || COALESCE(d."code", '')) ~ '(B\.? ?COM\M|M\.? ?COM\M|COMMERCE|\mARTS\M|\mB\.? ?SC\M|\mM\.? ?SC\M)' THEN 'GENERAL'
    ELSE 'ENGINEERING'
  END
FROM "departments" d
WHERE d."id" = p."departmentId" AND p."accreditationType" = 'ENGINEERING';
