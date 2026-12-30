-- MP1: a regulation may set its own attendance rule (null = the college rule)
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "attendanceThresholdPct" DECIMAL(5,2);
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "condonationMinPct" DECIMAL(5,2);
ALTER TABLE "regulations" ADD COLUMN IF NOT EXISTS "onDutyCapPct" DECIMAL(5,2);
