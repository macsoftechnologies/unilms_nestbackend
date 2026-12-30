CREATE TABLE IF NOT EXISTS "section_class_teachers" (
  "id" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "sectionId" UUID NOT NULL,
  "staffId" UUID NOT NULL,
  "fromDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "toDate" TIMESTAMP(3),
  "assignedBy" VARCHAR(255),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "section_class_teachers_pkey" PRIMARY KEY ("id")
);

-- only one open assignment per section
CREATE UNIQUE INDEX IF NOT EXISTS "section_class_teachers_open_key"
  ON "section_class_teachers"("sectionId") WHERE "toDate" IS NULL;
CREATE INDEX IF NOT EXISTS "section_class_teachers_staff_idx"
  ON "section_class_teachers"("tenantId","staffId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'section_class_teachers_tenantId_fkey') THEN
    ALTER TABLE "section_class_teachers" ADD CONSTRAINT "section_class_teachers_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'section_class_teachers_sectionId_fkey') THEN
    ALTER TABLE "section_class_teachers" ADD CONSTRAINT "section_class_teachers_sectionId_fkey"
      FOREIGN KEY ("sectionId") REFERENCES "sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'section_class_teachers_staffId_fkey') THEN
    ALTER TABLE "section_class_teachers" ADD CONSTRAINT "section_class_teachers_staffId_fkey"
      FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
