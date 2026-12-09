-- AlterTable
ALTER TABLE "fee_structures"
ADD COLUMN IF NOT EXISTS "semester" INTEGER,
ADD COLUMN IF NOT EXISTS "batchLabel" VARCHAR(50);
