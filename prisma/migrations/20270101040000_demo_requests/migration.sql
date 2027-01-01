-- CreateTable
CREATE TABLE IF NOT EXISTS "demo_requests" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "role" VARCHAR(80) NOT NULL,
    "college" VARCHAR(200) NOT NULL,
    "strength" VARCHAR(60) NOT NULL,
    "phone" VARCHAR(30) NOT NULL,
    "email" VARCHAR(160) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'NEW',
    "notes" TEXT,
    "ipAddress" VARCHAR(64),
    "userAgent" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demo_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "demo_requests_status_createdAt_idx" ON "demo_requests"("status", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "demo_requests_email_createdAt_idx" ON "demo_requests"("email", "createdAt");
