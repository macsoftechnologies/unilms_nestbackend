-- F5: Add epsWageCeiling to payroll_statutory_settings (additive only)

ALTER TABLE "payroll_statutory_settings"
  ADD COLUMN IF NOT EXISTS "epsWageCeiling" DECIMAL(12, 2) NOT NULL DEFAULT 15000.00;
