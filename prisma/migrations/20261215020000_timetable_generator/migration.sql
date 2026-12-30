-- F15: Automatic Timetable Generator
CREATE TABLE IF NOT EXISTS "teacher_unavailability" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "staffId" UUID NOT NULL REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "day" VARCHAR(20) NOT NULL,
  "periodId" UUID NOT NULL REFERENCES "timetable_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "teacher_unavailability_unique" ON "teacher_unavailability"("tenantId","staffId","day","periodId");

CREATE TABLE IF NOT EXISTS "timetable_generation_runs" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "scope" JSONB NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "score" INTEGER,
  "unplaced" JSONB,
  "previousSlots" JSONB,
  "createdBy" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "timetable_draft_slots" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "runId" UUID NOT NULL REFERENCES "timetable_generation_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "day" VARCHAR(20) NOT NULL,
  "periodId" UUID NOT NULL REFERENCES "timetable_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "cohortId" UUID,
  "sectionId" UUID,
  "subjectId" UUID NOT NULL REFERENCES "subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "staffId" UUID REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "room" VARCHAR(100)
);
CREATE INDEX IF NOT EXISTS "timetable_draft_slots_run_idx" ON "timetable_draft_slots"("runId");
