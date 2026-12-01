-- In-app notifications for Super Admins and content creators (accounts outside any college).
CREATE TABLE "platform_notifications" (
    "id" UUID NOT NULL,
    "recipientType" VARCHAR(20) NOT NULL,
    "recipientId" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "message" TEXT NOT NULL,
    "type" VARCHAR(50) NOT NULL DEFAULT 'info',
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_notifications_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "platform_notifications_recipientType_recipientId_isRead_idx" ON "platform_notifications"("recipientType", "recipientId", "isRead");
