-- MY1: timetable slots belong to an academic year and a semester; promoted batches' slots are archived, not overwritten
ALTER TABLE "timetable_slots" ADD COLUMN IF NOT EXISTS "academicYear" VARCHAR(50);
ALTER TABLE "timetable_slots" ADD COLUMN IF NOT EXISTS "semester" INTEGER;
ALTER TABLE "timetable_slots" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "timetable_slots_tenantId_sectionId_archivedAt_idx" ON "timetable_slots"("tenantId", "sectionId", "archivedAt");
CREATE INDEX IF NOT EXISTS "timetable_slots_tenantId_academicYear_semester_idx" ON "timetable_slots"("tenantId", "academicYear", "semester");

-- backfill: the batch's current semester and the college's active academic year
UPDATE "timetable_slots" ts
SET "semester" = NULLIF(regexp_replace(COALESCE(c."semesterName", ''), '\D', '', 'g'), '')::int
FROM "sections" s JOIN "cohorts" c ON c."id" = s."cohortId"
WHERE s."id" = ts."sectionId" AND ts."semester" IS NULL;

UPDATE "timetable_slots" ts
SET "academicYear" = ay."name"
FROM (
  SELECT DISTINCT ON ("tenantId") "tenantId", "name"
  FROM "academic_years"
  WHERE LOWER("status") = 'active'
  ORDER BY "tenantId", "startDate" DESC
) ay
WHERE ay."tenantId" = ts."tenantId" AND ts."academicYear" IS NULL;

-- MY2: no hard-coded academic year on faculty allocations
ALTER TABLE "faculty_subject_allocations" ALTER COLUMN "academicYear" DROP DEFAULT;
