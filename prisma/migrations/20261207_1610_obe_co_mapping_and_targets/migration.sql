-- AlterTable
ALTER TABLE "course_outcomes" ADD COLUMN IF NOT EXISTS "targetPercentage" DECIMAL(5,2) NOT NULL DEFAULT 60.0;

-- AlterTable
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "coCodesJson" JSONB,
ADD COLUMN IF NOT EXISTS "questionCoMapJson" JSONB;

-- AlterTable
ALTER TABLE "continuous_assessment_marks" ADD COLUMN IF NOT EXISTS "questionScoresJson" JSONB;
