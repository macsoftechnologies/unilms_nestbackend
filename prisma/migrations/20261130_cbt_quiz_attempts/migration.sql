-- Online exams: link each attempt to its quiz, store results, optional target cohort per quiz

-- AlterTable
ALTER TABLE "cbt_quizzes" ADD COLUMN "cohortId" UUID;

-- AlterTable
ALTER TABLE "cbt_exam_sessions" ADD COLUMN "quizId" UUID,
ADD COLUMN "submittedAt" TIMESTAMP(3),
ADD COLUMN "marksObtained" DECIMAL(7,2),
ADD COLUMN "maxMarks" DECIMAL(7,2),
ADD COLUMN "passed" BOOLEAN;

-- CreateIndex
CREATE INDEX "cbt_quizzes_cohortId_idx" ON "cbt_quizzes"("cohortId");

-- CreateIndex
CREATE INDEX "cbt_exam_sessions_quizId_idx" ON "cbt_exam_sessions"("quizId");

-- AddForeignKey
ALTER TABLE "cbt_quizzes" ADD CONSTRAINT "cbt_quizzes_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "cohorts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cbt_exam_sessions" ADD CONSTRAINT "cbt_exam_sessions_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "cbt_quizzes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
