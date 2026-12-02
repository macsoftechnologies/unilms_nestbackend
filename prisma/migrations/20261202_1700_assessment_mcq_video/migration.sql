-- Add optional fields on continuous_assessments and assignment_submissions to support
-- inline MCQ (CBT_QUIZ) and Video-Pause MCQ Checkpoints (INTERACTIVE_VIDEO).
-- All columns are nullable so existing FILE/TEXT/BOTH assignments remain unaffected.

ALTER TABLE "continuous_assessments"
  ADD COLUMN IF NOT EXISTS "videoUrl" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "durationMinutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "quizConfigJson" JSONB;

ALTER TABLE "assignment_submissions"
  ADD COLUMN IF NOT EXISTS "answersJson" JSONB;
