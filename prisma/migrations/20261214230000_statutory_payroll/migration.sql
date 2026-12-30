-- F5: Statutory Payroll (additive only)

ALTER TABLE "staff_profiles"
  ADD COLUMN IF NOT EXISTS "uan" VARCHAR(50),
  ADD COLUMN IF NOT EXISTS "pfNumber" VARCHAR(50),
  ADD COLUMN IF NOT EXISTS "esiNumber" VARCHAR(50),
  ADD COLUMN IF NOT EXISTS "taxRegime" VARCHAR(20) NOT NULL DEFAULT 'NEW',
  ADD COLUMN IF NOT EXISTS "pfApplicable" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "esiApplicable" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "ptState" VARCHAR(60);

ALTER TABLE "payroll_runs"
  ADD COLUMN IF NOT EXISTS "approvedBy" UUID,
  ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "payroll_statutory_settings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "financialYear" VARCHAR(20) NOT NULL,
  "pfEmployeePct" DECIMAL(5, 2) NOT NULL DEFAULT 12.00,
  "pfEmployerEpfPct" DECIMAL(5, 2) NOT NULL DEFAULT 3.67,
  "pfEmployerEpsPct" DECIMAL(5, 2) NOT NULL DEFAULT 8.33,
  "pfWageCeiling" DECIMAL(12, 2) NOT NULL DEFAULT 15000.00,
  "pfOnActualBasic" BOOLEAN NOT NULL DEFAULT false,
  "esiEmployeePct" DECIMAL(5, 2) NOT NULL DEFAULT 0.75,
  "esiEmployerPct" DECIMAL(5, 2) NOT NULL DEFAULT 3.25,
  "esiGrossLimit" DECIMAL(12, 2) NOT NULL DEFAULT 21000.00,
  "ptState" VARCHAR(60) NOT NULL DEFAULT 'TELANGANA',
  "ptSlabs" JSONB NOT NULL,
  "tdsNewSlabs" JSONB NOT NULL,
  "tdsOldSlabs" JSONB NOT NULL,
  "standardDeductionNew" DECIMAL(12, 2) NOT NULL DEFAULT 75000.00,
  "standardDeductionOld" DECIMAL(12, 2) NOT NULL DEFAULT 50000.00,
  "cessPct" DECIMAL(5, 2) NOT NULL DEFAULT 4.00,
  "rebateRules" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "payroll_statutory_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payroll_statutory_settings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "payroll_statutory_settings_tenantId_financialYear_key"
  ON "payroll_statutory_settings"("tenantId", "financialYear");

CREATE TABLE IF NOT EXISTS "staff_tax_declarations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "staffId" UUID NOT NULL,
  "financialYear" VARCHAR(20) NOT NULL,
  "items" JSONB NOT NULL,
  "proofsFileIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" VARCHAR(30) NOT NULL DEFAULT 'SUBMITTED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "staff_tax_declarations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "staff_tax_declarations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "staff_tax_declarations_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "staff_tax_declarations_tenantId_staffId_financialYear_key"
  ON "staff_tax_declarations"("tenantId", "staffId", "financialYear");
CREATE INDEX IF NOT EXISTS "staff_tax_declarations_tenantId_financialYear_idx"
  ON "staff_tax_declarations"("tenantId", "financialYear");

CREATE TABLE IF NOT EXISTS "payslip_lines" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "payslipId" UUID NOT NULL,
  "code" VARCHAR(40) NOT NULL,
  "label" VARCHAR(150) NOT NULL,
  "type" VARCHAR(20) NOT NULL,
  "amount" DECIMAL(12, 2) NOT NULL,

  CONSTRAINT "payslip_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payslip_lines_payslipId_fkey" FOREIGN KEY ("payslipId") REFERENCES "payslips"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "payslip_lines_payslipId_idx" ON "payslip_lines"("payslipId");
