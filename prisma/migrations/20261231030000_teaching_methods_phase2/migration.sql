-- Teaching methods, Phase 2: student groups, group assignments, peer ratings, rubrics, activity types.
-- Additive only: new tables, and new columns that are optional or have a default.

ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "isGroupAssignment" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "groupSetId" UUID;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "peerRatingEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "rubricJson" JSONB;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "activityType" VARCHAR(30) NOT NULL DEFAULT 'STANDARD';

ALTER TABLE "assignment_submissions" ADD COLUMN IF NOT EXISTS "groupId" UUID;
ALTER TABLE "assignment_submissions" ADD COLUMN IF NOT EXISTS "submittedByStudentId" UUID;
ALTER TABLE "assignment_submissions" ADD COLUMN IF NOT EXISTS "rubricScoresJson" JSONB;

CREATE TABLE IF NOT EXISTS "student_group_sets" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subjectId" UUID NOT NULL,
    "sectionId" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "createdByStaffId" UUID,
    "academicYear" VARCHAR(50),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "student_group_sets_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "student_group_sets_tenantId_idx" ON "student_group_sets"("tenantId");
CREATE INDEX IF NOT EXISTS "student_group_sets_tenantId_subjectId_sectionId_idx" ON "student_group_sets"("tenantId", "subjectId", "sectionId");

CREATE TABLE IF NOT EXISTS "student_groups" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "groupSetId" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "student_groups_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "student_groups_tenantId_idx" ON "student_groups"("tenantId");
CREATE INDEX IF NOT EXISTS "student_groups_groupSetId_idx" ON "student_groups"("groupSetId");
DO $$ BEGIN
  ALTER TABLE "student_groups" ADD CONSTRAINT "student_groups_groupSetId_fkey"
    FOREIGN KEY ("groupSetId") REFERENCES "student_group_sets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "student_group_members" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "student_group_members_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "student_group_members_groupId_studentId_key" ON "student_group_members"("groupId", "studentId");
CREATE INDEX IF NOT EXISTS "student_group_members_tenantId_idx" ON "student_group_members"("tenantId");
CREATE INDEX IF NOT EXISTS "student_group_members_studentId_idx" ON "student_group_members"("studentId");
DO $$ BEGIN
  ALTER TABLE "student_group_members" ADD CONSTRAINT "student_group_members_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "student_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "assignment_peer_ratings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "raterStudentId" UUID NOT NULL,
    "rateeStudentId" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "assignment_peer_ratings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "assignment_peer_ratings_rater_ratee_key" ON "assignment_peer_ratings"("assessmentId", "raterStudentId", "rateeStudentId");
CREATE INDEX IF NOT EXISTS "assignment_peer_ratings_tenantId_idx" ON "assignment_peer_ratings"("tenantId");
CREATE INDEX IF NOT EXISTS "assignment_peer_ratings_assessmentId_idx" ON "assignment_peer_ratings"("assessmentId");
