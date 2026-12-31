-- Interview questions written by content creators and sent to chosen departments (additive only).
ALTER TABLE "interview_questions" ADD COLUMN IF NOT EXISTS "creatorId" UUID;
ALTER TABLE "interview_questions" ADD COLUMN IF NOT EXISTS "targetDepartmentIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
CREATE INDEX IF NOT EXISTS "interview_questions_creator_idx" ON "interview_questions"("creatorId");
