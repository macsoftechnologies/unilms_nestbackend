-- Content creator pipeline: platform creator accounts, course review workflow, video links.

-- 1. Platform creator accounts (not tied to a college unless assigned).
CREATE TABLE IF NOT EXISTS "content_creators" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" VARCHAR(255) NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "passwordHash" VARCHAR(255) NOT NULL,
  "phone" VARCHAR(50),
  "bio" TEXT,
  "status" VARCHAR(50) NOT NULL DEFAULT 'active',
  "tenantId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "content_creators_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_creators_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "content_creators_email_key" ON "content_creators"("email");
CREATE INDEX IF NOT EXISTS "content_creators_tenantId_idx" ON "content_creators"("tenantId");

-- Move existing creator logins (users with role CREATOR) into the new table, keeping id, email,
-- password and assigned college. The old user rows are switched off so they can no longer sign in.
INSERT INTO "content_creators" ("id", "name", "email", "passwordHash", "phone", "status", "tenantId", "createdAt", "updatedAt")
SELECT u."id", u."name", lower(trim(u."email")), u."passwordHash", u."phone", u."status", u."tenantId", u."createdAt", u."updatedAt"
FROM "users" u
WHERE u."role" = 'CREATOR' AND u."email" IS NOT NULL AND trim(u."email") <> ''
ON CONFLICT DO NOTHING;

UPDATE "users" SET "status" = 'inactive' WHERE "role" = 'CREATOR';

-- 2. Courses: optional owner college, author, review status.
ALTER TABLE "lms_courses" ALTER COLUMN "tenantId" DROP NOT NULL;
ALTER TABLE "lms_courses"
  ADD COLUMN IF NOT EXISTS "creatorId" UUID,
  ADD COLUMN IF NOT EXISTS "authorUserId" UUID,
  ADD COLUMN IF NOT EXISTS "status" VARCHAR(30) NOT NULL DEFAULT 'Draft',
  ADD COLUMN IF NOT EXISTS "reviewNote" TEXT,
  ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3);

DO $$ BEGIN
  ALTER TABLE "lms_courses" ADD CONSTRAINT "lms_courses_creatorId_fkey"
    FOREIGN KEY ("creatorId") REFERENCES "content_creators"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "lms_courses_creatorId_idx" ON "lms_courses"("creatorId");
CREATE INDEX IF NOT EXISTS "lms_courses_status_idx" ON "lms_courses"("status");

-- Existing courses keep their visibility.
UPDATE "lms_courses" SET "status" = 'Published', "publishedAt" = COALESCE("publishedAt", "updatedAt")
WHERE "isPublished" = true AND "status" = 'Draft';

-- 3. Modules and lessons of platform courses have no college either.
ALTER TABLE "lms_course_modules" ALTER COLUMN "tenantId" DROP NOT NULL;
ALTER TABLE "lms_course_lessons" ALTER COLUMN "tenantId" DROP NOT NULL;

-- 4. Lessons: video provider + id (links), exact duration.
ALTER TABLE "lms_course_lessons"
  ADD COLUMN IF NOT EXISTS "videoProvider" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "videoRef" VARCHAR(100),
  ADD COLUMN IF NOT EXISTS "durationSec" INTEGER;
