-- Versioned edits for published courses: a draft copy that is applied to the live course on approval.
ALTER TABLE "lms_courses" ADD COLUMN IF NOT EXISTS "revisionOfId" UUID;
CREATE INDEX IF NOT EXISTS "lms_courses_revisionOfId_idx" ON "lms_courses"("revisionOfId");
ALTER TABLE "lms_course_modules" ADD COLUMN IF NOT EXISTS "sourceModuleId" UUID;
ALTER TABLE "lms_course_lessons" ADD COLUMN IF NOT EXISTS "sourceLessonId" UUID;
