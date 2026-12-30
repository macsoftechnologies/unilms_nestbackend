-- Phase 6 Review Fixes (P6-1, P6-13, P6-15, Tally index sync)
CREATE TABLE IF NOT EXISTS "job_runs" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "jobName" VARCHAR(100) NOT NULL,
  "runDate" VARCHAR(20) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "job_runs_name_date_key" ON "job_runs"("jobName", "runDate");

ALTER TABLE "attendance_devices" ADD COLUMN IF NOT EXISTS "serialNumber" VARCHAR(100);
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_devices_serialNumber_key" ON "attendance_devices"("serialNumber") WHERE "serialNumber" IS NOT NULL;

ALTER TABLE "timetable_generation_runs" ADD COLUMN IF NOT EXISTS "publishedSectionIds" JSONB;

CREATE INDEX IF NOT EXISTS "tally_ledger_mappings_tenantId_sourceType_sourceId_idx"
  ON "tally_ledger_mappings"("tenantId", "sourceType", "sourceId");
