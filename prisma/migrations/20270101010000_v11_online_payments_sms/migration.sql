-- Version 1.1: online fee payments (Razorpay, per college) and SMS log. Additive only.
CREATE TABLE IF NOT EXISTS "online_payments" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "payerUserId" UUID,
  "payerRole" VARCHAR(20),
  "provider" VARCHAR(20) NOT NULL DEFAULT 'RAZORPAY',
  "mode" VARCHAR(10) NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(5) NOT NULL DEFAULT 'INR',
  "allocationsJson" JSONB NOT NULL,
  "providerOrderId" VARCHAR(64) NOT NULL,
  "providerPaymentId" VARCHAR(64),
  "method" VARCHAR(30),
  "status" VARCHAR(30) NOT NULL DEFAULT 'CREATED',
  "failureReason" TEXT,
  "feePaymentIds" UUID[] DEFAULT ARRAY[]::UUID[],
  "receiptNumbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "refundedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "refundNote" TEXT,
  "refundRef" VARCHAR(100),
  "refundedAt" TIMESTAMP(3),
  "refundedBy" VARCHAR(255),
  "paidAt" TIMESTAMP(3),
  "lastCheckedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "online_payments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "online_payments_provider_providerOrderId_key" ON "online_payments"("provider", "providerOrderId");
CREATE INDEX IF NOT EXISTS "online_payments_tenantId_status_idx" ON "online_payments"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "online_payments_tenantId_createdAt_idx" ON "online_payments"("tenantId", "createdAt");
CREATE INDEX IF NOT EXISTS "online_payments_studentId_idx" ON "online_payments"("studentId");

CREATE TABLE IF NOT EXISTS "sms_logs" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "event" VARCHAR(40) NOT NULL,
  "provider" VARCHAR(20) NOT NULL,
  "phone" VARCHAR(20) NOT NULL,
  "recipientName" VARCHAR(255),
  "templateId" VARCHAR(64),
  "variables" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "status" VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
  "providerMessageId" VARCHAR(128),
  "error" TEXT,
  "isTest" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "sms_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "sms_logs_tenantId_createdAt_idx" ON "sms_logs"("tenantId", "createdAt");
CREATE INDEX IF NOT EXISTS "sms_logs_tenantId_event_idx" ON "sms_logs"("tenantId", "event");
