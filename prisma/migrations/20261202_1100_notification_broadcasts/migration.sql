CREATE TABLE IF NOT EXISTS "notification_broadcasts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "message" TEXT NOT NULL,
  "audience" VARCHAR(50) NOT NULL,
  "targetLabel" VARCHAR(255),
  "senderUserId" UUID,
  "senderName" VARCHAR(255),
  "sentCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "notification_broadcasts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_broadcasts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "notification_broadcasts_tenantId_createdAt_idx"
  ON "notification_broadcasts"("tenantId", "createdAt");

ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "broadcastId" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'notifications_broadcastId_fkey'
  ) THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_broadcastId_fkey"
      FOREIGN KEY ("broadcastId") REFERENCES "notification_broadcasts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "notifications_broadcastId_idx" ON "notifications"("broadcastId");
