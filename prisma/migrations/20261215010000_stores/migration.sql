-- F14: Stores, Inventory, Purchase Orders, GRN, Stock Ledger & Fixed Assets
CREATE TABLE IF NOT EXISTS "item_categories" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" VARCHAR(120) NOT NULL,
  "type" VARCHAR(20) NOT NULL DEFAULT 'CONSUMABLE',
  "defaultDepreciationMethod" VARCHAR(10) DEFAULT 'SLM',
  "defaultDepreciationRatePct" DECIMAL(5,2) DEFAULT 15.00,
  "defaultUsefulLifeYears" INTEGER DEFAULT 5,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "item_categories_tenant_name_key" ON "item_categories"("tenantId","name");

CREATE TABLE IF NOT EXISTS "items" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "categoryId" UUID NOT NULL REFERENCES "item_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "code" VARCHAR(60) NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "unit" VARCHAR(30) NOT NULL DEFAULT 'Nos',
  "reorderLevel" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "items_tenant_code_key" ON "items"("tenantId","code");

CREATE TABLE IF NOT EXISTS "vendors" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" VARCHAR(200) NOT NULL,
  "gstin" VARCHAR(30),
  "pan" VARCHAR(20),
  "phone" VARCHAR(50),
  "email" VARCHAR(200),
  "address" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "stores" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" VARCHAR(150) NOT NULL,
  "location" VARCHAR(200),
  "inchargeStaffId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "indents" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "number" VARCHAR(60) NOT NULL,
  "departmentId" UUID,
  "requestedBy" UUID NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
  "approvedBy" UUID,
  "approvedAt" TIMESTAMP(3),
  "remarks" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "indents_tenant_number_key" ON "indents"("tenantId","number");

CREATE TABLE IF NOT EXISTS "indent_lines" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "indentId" UUID NOT NULL REFERENCES "indents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "itemId" UUID NOT NULL REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "qty" DECIMAL(12,2) NOT NULL,
  "remarks" VARCHAR(255)
);

CREATE TABLE IF NOT EXISTS "purchase_orders" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "number" VARCHAR(60) NOT NULL,
  "vendorId" UUID NOT NULL REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "indentId" UUID REFERENCES "indents"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "orderDate" DATE NOT NULL,
  "status" VARCHAR(30) NOT NULL DEFAULT 'DRAFT',
  "approvedBy" UUID,
  "totalAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "taxAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_tenant_number_key" ON "purchase_orders"("tenantId","number");

CREATE TABLE IF NOT EXISTS "po_lines" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "poId" UUID NOT NULL REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "itemId" UUID NOT NULL REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "qty" DECIMAL(12,2) NOT NULL,
  "rate" DECIMAL(12,2) NOT NULL,
  "taxPct" DECIMAL(5,2) NOT NULL DEFAULT 0,
  "amount" DECIMAL(14,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS "goods_receipts" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "number" VARCHAR(60) NOT NULL,
  "poId" UUID NOT NULL REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "storeId" UUID NOT NULL REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "receivedOn" DATE NOT NULL,
  "invoiceNo" VARCHAR(100),
  "invoiceDate" DATE,
  "receivedBy" UUID,
  "payableVoucherId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "goods_receipts_tenant_number_key" ON "goods_receipts"("tenantId","number");

CREATE TABLE IF NOT EXISTS "grn_lines" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "grnId" UUID NOT NULL REFERENCES "goods_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "poLineId" UUID NOT NULL REFERENCES "po_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "itemId" UUID NOT NULL REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "qtyReceived" DECIMAL(12,2) NOT NULL,
  "qtyAccepted" DECIMAL(12,2) NOT NULL,
  "rate" DECIMAL(12,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS "stock_ledger" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "storeId" UUID NOT NULL REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "itemId" UUID NOT NULL REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "date" DATE NOT NULL,
  "refType" VARCHAR(20) NOT NULL,
  "refId" UUID NOT NULL,
  "qtyIn" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "qtyOut" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "rate" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "balanceQty" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "stock_ledger_lookup_idx" ON "stock_ledger"("tenantId","storeId","itemId","date");

CREATE TABLE IF NOT EXISTS "stock_issues" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "number" VARCHAR(60) NOT NULL,
  "storeId" UUID NOT NULL REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "issuedToDepartmentId" UUID,
  "issuedToStaffId" UUID,
  "issuedOn" DATE NOT NULL,
  "issuedBy" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "stock_issues_tenant_number_key" ON "stock_issues"("tenantId","number");

CREATE TABLE IF NOT EXISTS "stock_issue_lines" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "issueId" UUID NOT NULL REFERENCES "stock_issues"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "itemId" UUID NOT NULL REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "qty" DECIMAL(12,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS "assets" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "tag" VARCHAR(80) NOT NULL,
  "itemId" UUID NOT NULL REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "description" VARCHAR(255),
  "serialNo" VARCHAR(100),
  "grnLineId" UUID REFERENCES "grn_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "purchaseDate" DATE NOT NULL,
  "cost" DECIMAL(14,2) NOT NULL,
  "location" VARCHAR(150),
  "departmentId" UUID,
  "custodianStaffId" UUID,
  "depreciationMethod" VARCHAR(10) NOT NULL DEFAULT 'SLM',
  "depreciationRatePct" DECIMAL(5,2) NOT NULL DEFAULT 15.00,
  "usefulLifeYears" INTEGER NOT NULL DEFAULT 5,
  "salvageValue" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "status" VARCHAR(20) NOT NULL DEFAULT 'IN_USE',
  "disposedOn" DATE,
  "disposalValue" DECIMAL(14,2),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "assets_tenant_tag_key" ON "assets"("tenantId","tag");

CREATE TABLE IF NOT EXISTS "asset_transfers" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "assetId" UUID NOT NULL REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "fromLocation" VARCHAR(150),
  "toLocation" VARCHAR(150),
  "fromCustodian" UUID,
  "toCustodian" UUID,
  "transferredOn" DATE NOT NULL,
  "by" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "asset_maintenance" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "assetId" UUID NOT NULL REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "date" DATE NOT NULL,
  "vendorId" UUID REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "cost" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "description" TEXT,
  "nextDueOn" DATE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
