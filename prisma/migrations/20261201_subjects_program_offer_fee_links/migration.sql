-- DropIndex
DROP INDEX "subjects_tenantId_code_key";

-- AlterTable
ALTER TABLE "applications" ADD COLUMN     "offerDueDate" VARCHAR(50),
ADD COLUMN     "offerFee" DECIMAL(12,2),
ALTER COLUMN "email" DROP NOT NULL;

-- AlterTable
ALTER TABLE "front_office_enquiries" ADD COLUMN     "programId" UUID;

-- AlterTable
ALTER TABLE "subjects" ADD COLUMN     "programId" UUID,
ADD COLUMN     "regulationId" UUID,
ADD COLUMN     "semester" INTEGER DEFAULT 1;

-- Backfill existing records cleanly within the same tenant
UPDATE "subjects" s
SET
  "programId" = COALESCE(
    s."programId",
    (SELECT p."id" FROM "programs" p WHERE p."tenantId" = s."tenantId" AND p."departmentId" = s."departmentId" ORDER BY p."createdAt" ASC LIMIT 1)
  ),
  "regulationId" = COALESCE(
    s."regulationId",
    (SELECT r."id" FROM "regulations" r WHERE r."tenantId" = s."tenantId" ORDER BY r."createdAt" ASC LIMIT 1)
  ),
  "semester" = COALESCE(s."semester", 1);

UPDATE "front_office_enquiries" e
SET "programId" = (
  SELECT p."id" FROM "programs" p
  WHERE p."tenantId" = e."tenantId"
    AND (LOWER(TRIM(p."name")) = LOWER(TRIM(e."program")) OR LOWER(TRIM(p."code")) = LOWER(TRIM(e."program")))
  LIMIT 1
)
WHERE e."programId" IS NULL;

UPDATE "leads" l
SET "programId" = (
  SELECT p."id" FROM "programs" p
  WHERE p."tenantId" = l."tenantId"
    AND l."programName" IS NOT NULL
    AND (LOWER(TRIM(p."name")) = LOWER(TRIM(l."programName")) OR LOWER(TRIM(p."code")) = LOWER(TRIM(l."programName")))
  LIMIT 1
)
WHERE l."programId" IS NULL AND l."programName" IS NOT NULL;

UPDATE "applications" a
SET "programId" = (
  SELECT p."id" FROM "programs" p
  WHERE p."tenantId" = a."tenantId"
    AND a."programName" IS NOT NULL
    AND (LOWER(TRIM(p."name")) = LOWER(TRIM(a."programName")) OR LOWER(TRIM(p."code")) = LOWER(TRIM(a."programName")))
  LIMIT 1
)
WHERE a."programId" IS NULL AND a."programName" IS NOT NULL;

-- Extract any legacy ?fee=...&dueDate=... query parameters into dedicated Application columns and clean offerLetterUrl
UPDATE "applications"
SET
  "offerFee" = CASE
    WHEN "offerLetterUrl" ~ 'fee=[0-9]+(\.[0-9]+)?'
    THEN (regexp_match("offerLetterUrl", 'fee=([0-9]+(\.[0-9]+)?)'))[1]::DECIMAL(12,2)
    ELSE "offerFee"
  END,
  "offerDueDate" = CASE
    WHEN "offerLetterUrl" ~ 'dueDate=[^&]+'
    THEN (regexp_match("offerLetterUrl", 'dueDate=([^&]+)'))[1]
    ELSE "offerDueDate"
  END,
  "offerLetterUrl" = split_part("offerLetterUrl", '?', 1)
WHERE "offerLetterUrl" IS NOT NULL AND "offerLetterUrl" LIKE '%?%';

-- CreateIndex
CREATE INDEX "front_office_enquiries_programId_idx" ON "front_office_enquiries"("programId");

-- CreateIndex
CREATE INDEX "subjects_programId_idx" ON "subjects"("programId");

-- CreateIndex
CREATE INDEX "subjects_regulationId_idx" ON "subjects"("regulationId");

-- CreateIndex
CREATE UNIQUE INDEX "subjects_tenantId_programId_regulationId_code_key" ON "subjects"("tenantId", "programId", "regulationId", "code");

-- AddForeignKey
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_programId_fkey" FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_regulationId_fkey" FOREIGN KEY ("regulationId") REFERENCES "regulations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "front_office_enquiries" ADD CONSTRAINT "front_office_enquiries_programId_fkey" FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
