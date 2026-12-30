-- F12: Tally Export
CREATE TABLE IF NOT EXISTS "tally_ledger_mappings" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sourceType" VARCHAR(30) NOT NULL,
  "sourceId" UUID,
  "tallyLedgerName" VARCHAR(255) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "tally_ledger_mappings_unique"
  ON "tally_ledger_mappings"("tenantId","sourceType",COALESCE("sourceId",'00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE IF NOT EXISTS "tally_export_batches" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "fromDate" DATE NOT NULL,
  "toDate" DATE NOT NULL,
  "voucherCount" INTEGER NOT NULL,
  "fileId" UUID,
  "xmlContent" TEXT,
  "exportedBy" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "tally_exported_vouchers" (
  "batchId" UUID NOT NULL REFERENCES "tally_export_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "tenantId" UUID NOT NULL,
  "sourceKind" VARCHAR(20) NOT NULL,
  "sourceId" UUID NOT NULL,
  PRIMARY KEY ("tenantId","sourceKind","sourceId")
);
