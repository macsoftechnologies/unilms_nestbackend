-- Teaching methods, Phase 3: Projects module. New tables only; no existing table changes.

CREATE TABLE IF NOT EXISTS "project_cycles" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "type" VARCHAR(30) NOT NULL,
    "cohortId" UUID NOT NULL,
    "departmentId" UUID,
    "semester" INTEGER,
    "academicYear" VARCHAR(50),
    "teamSizeMax" INTEGER NOT NULL DEFAULT 4,
    "guideMode" VARCHAR(20) NOT NULL DEFAULT 'ASSIGN',
    "status" VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    "createdByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "project_cycles_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "project_cycles_tenantId_idx" ON "project_cycles"("tenantId");
CREATE INDEX IF NOT EXISTS "project_cycles_tenantId_cohortId_idx" ON "project_cycles"("tenantId", "cohortId");

CREATE TABLE IF NOT EXISTS "project_review_stages" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "cycleId" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "sequence" INTEGER NOT NULL DEFAULT 1,
    "reviewDate" TIMESTAMP(3),
    "maxMarks" DECIMAL(6,2) NOT NULL DEFAULT 25,
    "isFinal" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "project_review_stages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "project_review_stages_tenantId_idx" ON "project_review_stages"("tenantId");
CREATE INDEX IF NOT EXISTS "project_review_stages_cycleId_idx" ON "project_review_stages"("cycleId");
DO $$ BEGIN
  ALTER TABLE "project_review_stages" ADD CONSTRAINT "project_review_stages_cycleId_fkey"
    FOREIGN KEY ("cycleId") REFERENCES "project_cycles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "projects" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "cycleId" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "abstract" TEXT,
    "status" VARCHAR(30) NOT NULL DEFAULT 'PROPOSED',
    "guideStaffId" UUID,
    "guideRequestStaffId" UUID,
    "guideComment" TEXT,
    "panelStaffIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "tagPbl" BOOLEAN NOT NULL DEFAULT true,
    "createdByStudentId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "projects_tenantId_idx" ON "projects"("tenantId");
CREATE INDEX IF NOT EXISTS "projects_cycleId_idx" ON "projects"("cycleId");
CREATE INDEX IF NOT EXISTS "projects_guideStaffId_idx" ON "projects"("guideStaffId");
DO $$ BEGIN
  ALTER TABLE "projects" ADD CONSTRAINT "projects_cycleId_fkey"
    FOREIGN KEY ("cycleId") REFERENCES "project_cycles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "project_members" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "isLeader" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_members_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "project_members_projectId_studentId_key" ON "project_members"("projectId", "studentId");
CREATE INDEX IF NOT EXISTS "project_members_tenantId_idx" ON "project_members"("tenantId");
CREATE INDEX IF NOT EXISTS "project_members_studentId_idx" ON "project_members"("studentId");
DO $$ BEGIN
  ALTER TABLE "project_members" ADD CONSTRAINT "project_members_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "project_reviews" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "stageId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "marks" DECIMAL(6,2) NOT NULL,
    "remarks" VARCHAR(1000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "project_reviews_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "project_reviews_unique_entry" ON "project_reviews"("projectId", "stageId", "studentId", "staffId");
CREATE INDEX IF NOT EXISTS "project_reviews_tenantId_idx" ON "project_reviews"("tenantId");
CREATE INDEX IF NOT EXISTS "project_reviews_projectId_idx" ON "project_reviews"("projectId");
DO $$ BEGIN
  ALTER TABLE "project_reviews" ADD CONSTRAINT "project_reviews_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "project_documents" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "stageId" UUID,
    "kind" VARCHAR(30) NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "fileId" UUID,
    "url" VARCHAR(500),
    "uploadedByStudentId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_documents_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "project_documents_tenantId_idx" ON "project_documents"("tenantId");
CREATE INDEX IF NOT EXISTS "project_documents_projectId_idx" ON "project_documents"("projectId");
DO $$ BEGIN
  ALTER TABLE "project_documents" ADD CONSTRAINT "project_documents_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
