-- AlterTable
ALTER TABLE "exams" ADD COLUMN IF NOT EXISTS "resultsPublished" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "resultsPublishedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "evaluatorStaffId" UUID;

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'exam_schedules_evaluatorStaffId_fkey'
  ) THEN
    ALTER TABLE "exam_schedules" ADD CONSTRAINT "exam_schedules_evaluatorStaffId_fkey" FOREIGN KEY ("evaluatorStaffId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
