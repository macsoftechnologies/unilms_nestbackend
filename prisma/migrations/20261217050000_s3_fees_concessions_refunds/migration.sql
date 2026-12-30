ALTER TABLE "fee_payments"
  ADD COLUMN IF NOT EXISTS "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "cancelledBy" UUID,
  ADD COLUMN IF NOT EXISTS "cancelReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reversalTransactionId" UUID;

CREATE TABLE IF NOT EXISTS "fee_accounting_settings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "feeIncomeHeadId" UUID,
  "concessionHeadId" UUID,
  "lateFeeHeadId" UUID,
  "refundHeadId" UUID,
  "bankByModeJson" JSONB,
  "receiptCancelSameDayRole" VARCHAR(30) NOT NULL DEFAULT 'cashier',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fee_accounting_settings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fee_accounting_settings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "fee_accounting_settings_tenantId_key" ON "fee_accounting_settings"("tenantId");

CREATE TABLE IF NOT EXISTS "invoice_adjustments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "type" VARCHAR(20) NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "sourceType" VARCHAR(30),
  "sourceId" UUID,
  "createdBy" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cancelledAt" TIMESTAMP(3),
  "cancelledBy" UUID,
  "cancelReason" TEXT,
  CONSTRAINT "invoice_adjustments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invoice_adjustments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE,
  CONSTRAINT "invoice_adjustments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "student_invoices"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "invoice_adjustments_tenant_invoice_idx" ON "invoice_adjustments"("tenantId", "invoiceId");

CREATE TABLE IF NOT EXISTS "fee_concessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "academicYearId" UUID,
  "semester" INTEGER,
  "feeTypeId" UUID,
  "kind" VARCHAR(20) NOT NULL,
  "payer" VARCHAR(20) NOT NULL DEFAULT 'COLLEGE',
  "mode" VARCHAR(10) NOT NULL,
  "value" DECIMAL(12,2) NOT NULL,
  "scholarshipId" UUID,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "requestedBy" UUID,
  "approvedBy" UUID,
  "approvedAt" TIMESTAMP(3),
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fee_concessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fee_concessions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE,
  CONSTRAINT "fee_concessions_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "fee_concessions_tenant_student_idx" ON "fee_concessions"("tenantId", "studentId");

CREATE TABLE IF NOT EXISTS "late_fee_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "feeTypeId" UUID,
  "programId" UUID,
  "graceDays" INTEGER NOT NULL DEFAULT 0,
  "mode" VARCHAR(10) NOT NULL DEFAULT 'PER_DAY',
  "amount" DECIMAL(10,2) NOT NULL DEFAULT 0,
  "slabsJson" JSONB,
  "maxAmount" DECIMAL(10,2),
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "late_fee_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "late_fee_rules_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "late_fee_rules_tenant_idx" ON "late_fee_rules"("tenantId");

CREATE TABLE IF NOT EXISTS "fee_refunds" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "invoiceId" UUID NOT NULL,
  "paymentId" UUID NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "mode" VARCHAR(30),
  "bankAccountId" UUID,
  "utrOrChequeNo" VARCHAR(100),
  "status" VARCHAR(20) NOT NULL DEFAULT 'REQUESTED',
  "requestedBy" UUID,
  "approvedBy" UUID,
  "paidBy" UUID,
  "paidAt" TIMESTAMP(3),
  "voucherId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "fee_refunds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fee_refunds_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE,
  CONSTRAINT "fee_refunds_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "fee_refunds_tenant_student_idx" ON "fee_refunds"("tenantId", "studentId");
