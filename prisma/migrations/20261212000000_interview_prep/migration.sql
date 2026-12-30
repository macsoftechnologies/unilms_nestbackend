CREATE TABLE IF NOT EXISTS "interview_questions" (
  "id" UUID NOT NULL,
  "tenantId" UUID,
  "domain" VARCHAR(60) NOT NULL,
  "targetRoles" TEXT[] NOT NULL DEFAULT '{}',
  "skillTags" TEXT[] NOT NULL DEFAULT '{}',
  "type" VARCHAR(20) NOT NULL,
  "difficulty" VARCHAR(10) NOT NULL DEFAULT 'MEDIUM',
  "questionText" TEXT NOT NULL,
  "options" JSONB,
  "correctOptionIndex" INTEGER,
  "modelAnswer" TEXT,
  "explanation" TEXT,
  "videoUrl" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" VARCHAR(255),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "interview_questions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "interview_questions_domain_idx" ON "interview_questions"("domain", "isActive");
CREATE INDEX IF NOT EXISTS "interview_questions_tenant_idx" ON "interview_questions"("tenantId");

CREATE TABLE IF NOT EXISTS "interview_sessions" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "domain" VARCHAR(60) NOT NULL,
  "targetRole" VARCHAR(120) NOT NULL,
  "type" VARCHAR(20) NOT NULL,
  "difficulty" VARCHAR(10) NOT NULL,
  "questionIds" UUID[] NOT NULL,
  "profileSnapshot" JSONB NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'IN_PROGRESS',
  "mcqScore" INTEGER NOT NULL DEFAULT 0,
  "mcqTotal" INTEGER NOT NULL DEFAULT 0,
  "skillBreakdown" JSONB,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "interview_sessions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "interview_sessions_student_idx" ON "interview_sessions"("tenantId", "studentId");

CREATE TABLE IF NOT EXISTS "interview_answers" (
  "id" UUID NOT NULL,
  "sessionId" UUID NOT NULL,
  "questionId" UUID NOT NULL,
  "selectedOptionIndex" INTEGER,
  "answerText" TEXT,
  "isCorrect" BOOLEAN,
  "selfRating" INTEGER,
  "timeTakenSeconds" INTEGER,
  "answeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "interview_answers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "interview_answers_session_question_key" ON "interview_answers"("sessionId", "questionId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'interview_questions_tenantId_fkey') THEN
    ALTER TABLE "interview_questions" ADD CONSTRAINT "interview_questions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'interview_sessions_tenantId_fkey') THEN
    ALTER TABLE "interview_sessions" ADD CONSTRAINT "interview_sessions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'interview_sessions_studentId_fkey') THEN
    ALTER TABLE "interview_sessions" ADD CONSTRAINT "interview_sessions_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'interview_answers_sessionId_fkey') THEN
    ALTER TABLE "interview_answers" ADD CONSTRAINT "interview_answers_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "interview_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'interview_answers_questionId_fkey') THEN
    ALTER TABLE "interview_answers" ADD CONSTRAINT "interview_answers_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "interview_questions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
