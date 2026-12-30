-- Degree catalogue: which catalogue degree a program came from, its branch, and the outcome list version used
ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "degreeCode" VARCHAR(30);
ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "branchName" VARCHAR(255);
ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "outcomeVersion" VARCHAR(60);
