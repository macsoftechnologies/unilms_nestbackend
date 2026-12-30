-- F11: Staff Attendance + Biometric Import
CREATE TABLE IF NOT EXISTS "staff_shifts" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" VARCHAR(100) NOT NULL,
  "startTime" VARCHAR(5) NOT NULL,
  "endTime" VARCHAR(5) NOT NULL,
  "graceMinutes" INTEGER NOT NULL DEFAULT 10,
  "halfDayAfterMinutes" INTEGER NOT NULL DEFAULT 120,
  "minHoursFullDay" DECIMAL(4,2) NOT NULL DEFAULT 6.0,
  "weeklyOffDays" INTEGER[] NOT NULL DEFAULT ARRAY[0],
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "shiftId" UUID REFERENCES "staff_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "staff_profiles" ADD COLUMN IF NOT EXISTS "biometricId" VARCHAR(50);
CREATE UNIQUE INDEX IF NOT EXISTS "staff_profiles_tenant_biometric_key" ON "staff_profiles"("tenantId","biometricId") WHERE "biometricId" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "attendance_devices" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" VARCHAR(100) NOT NULL,
  "location" VARCHAR(150),
  "apiKeyHash" VARCHAR(128) NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "lastSeenAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_devices_apiKeyHash_key" ON "attendance_devices"("apiKeyHash");

CREATE TABLE IF NOT EXISTS "staff_punches" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "staffId" UUID NOT NULL REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "punchAt" TIMESTAMP(3) NOT NULL,
  "source" VARCHAR(20) NOT NULL,
  "deviceId" UUID REFERENCES "attendance_devices"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "createdBy" UUID,
  "note" VARCHAR(255),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "staff_punches_unique" ON "staff_punches"("tenantId","staffId","punchAt");
CREATE INDEX IF NOT EXISTS "staff_punches_tenant_date_idx" ON "staff_punches"("tenantId","punchAt");

CREATE TABLE IF NOT EXISTS "staff_daily_attendance" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "staffId" UUID NOT NULL REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "date" DATE NOT NULL,
  "firstIn" TIMESTAMP(3),
  "lastOut" TIMESTAMP(3),
  "workedMinutes" INTEGER NOT NULL DEFAULT 0,
  "lateMinutes" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(20) NOT NULL,
  "lopFraction" DECIMAL(3,2) NOT NULL DEFAULT 0,
  "isLocked" BOOLEAN NOT NULL DEFAULT false,
  "overriddenBy" UUID,
  "overrideReason" VARCHAR(255),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "staff_daily_attendance_unique" ON "staff_daily_attendance"("tenantId","staffId","date");
