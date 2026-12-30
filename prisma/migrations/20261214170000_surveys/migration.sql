-- F8: Feedback surveys, questions, responses, external tokens (additive only)

CREATE TABLE "surveys" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "description" TEXT,
  "audience" VARCHAR(30) NOT NULL,
  "targetJson" JSONB,
  "academicYear" VARCHAR(50) NOT NULL,
  "opensAt" TIMESTAMP(3),
  "closesAt" TIMESTAMP(3),
  "anonymous" BOOLEAN NOT NULL DEFAULT true,
  "status" VARCHAR(30) NOT NULL DEFAULT 'DRAFT',
  "actionTaken" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "surveys_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "surveys_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "surveys_tenantId_status_idx" ON "surveys"("tenantId", "status");
CREATE INDEX "surveys_tenantId_academicYear_idx" ON "surveys"("tenantId", "academicYear");

CREATE TABLE "survey_questions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "surveyId" UUID NOT NULL,
  "order" INTEGER NOT NULL DEFAULT 1,
  "text" TEXT NOT NULL,
  "type" VARCHAR(30) NOT NULL DEFAULT 'RATING_5',
  "options" JSONB,
  "subjectWise" BOOLEAN NOT NULL DEFAULT false,

  CONSTRAINT "survey_questions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_questions_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "surveys"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "survey_questions_surveyId_order_idx" ON "survey_questions"("surveyId", "order");

CREATE TABLE "survey_responses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "surveyId" UUID NOT NULL,
  "respondentKey" VARCHAR(128) NOT NULL,
  "subjectId" UUID,
  "subjectKey" VARCHAR(64) NOT NULL DEFAULT '',
  "staffId" UUID,
  "answers" JSONB NOT NULL,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "survey_responses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_responses_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "surveys"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "survey_responses_surveyId_respondentKey_subjectKey_key" ON "survey_responses"("surveyId", "respondentKey", "subjectKey");
CREATE INDEX "survey_responses_surveyId_idx" ON "survey_responses"("surveyId");

CREATE TABLE "survey_external_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "surveyId" UUID NOT NULL,
  "tokenHash" VARCHAR(128) NOT NULL,
  "recipientName" VARCHAR(150),
  "recipientEmail" VARCHAR(255),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "survey_external_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "survey_external_tokens_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "survey_external_tokens_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "surveys"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "survey_external_tokens_tokenHash_key" ON "survey_external_tokens"("tokenHash");
CREATE INDEX "survey_external_tokens_tenantId_surveyId_idx" ON "survey_external_tokens"("tenantId", "surveyId");
