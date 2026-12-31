-- Practice interviews remember which department's question set the student chose (additive only).
ALTER TABLE "interview_sessions" ADD COLUMN IF NOT EXISTS "practiceDepartmentId" UUID;
ALTER TABLE "interview_sessions" ADD COLUMN IF NOT EXISTS "practiceDepartmentName" VARCHAR(255);
