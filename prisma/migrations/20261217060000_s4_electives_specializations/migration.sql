-- S4: Electives and Specializations (Section 6)
-- Additive migration only (IF NOT EXISTS)

-- 1. Subject extensions
ALTER TABLE "subjects"
  ADD COLUMN IF NOT EXISTS "category" VARCHAR(30) NOT NULL DEFAULT 'CORE',
  ADD COLUMN IF NOT EXISTS "electiveGroupId" UUID,
  ADD COLUMN IF NOT EXISTS "maxSeats" INTEGER,
  ADD COLUMN IF NOT EXISTS "offeredToProgramIds" JSONB;

-- 2. Specialization tracks
CREATE TABLE IF NOT EXISTS "specialization_tracks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "programId" UUID NOT NULL,
  "regulationId" UUID NOT NULL,
  "name" VARCHAR(150) NOT NULL,
  "code" VARCHAR(30) NOT NULL,
  "minCredits" DECIMAL(4,1) NOT NULL DEFAULT 0,
  "chooseInSemester" INTEGER NOT NULL DEFAULT 3,
  "maxStudents" INTEGER,
  "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "specialization_tracks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "specialization_tracks_tenantId_programId_regulationId_code_key"
  ON "specialization_tracks"("tenantId", "programId", "regulationId", "code");
CREATE INDEX IF NOT EXISTS "specialization_tracks_tenantId_idx" ON "specialization_tracks"("tenantId");

-- 3. Elective groups
CREATE TABLE IF NOT EXISTS "elective_groups" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "programId" UUID NOT NULL,
  "regulationId" UUID NOT NULL,
  "semester" INTEGER NOT NULL,
  "name" VARCHAR(150) NOT NULL,
  "code" VARCHAR(30) NOT NULL,
  "category" VARCHAR(30) NOT NULL DEFAULT 'PROFESSIONAL_ELECTIVE',
  "minChoose" INTEGER NOT NULL DEFAULT 1,
  "maxChoose" INTEGER NOT NULL DEFAULT 1,
  "creditsRequired" DECIMAL(4,1),
  "trackId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "elective_groups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "elective_groups_tenantId_programId_regulationId_code_key"
  ON "elective_groups"("tenantId", "programId", "regulationId", "code");
CREATE INDEX IF NOT EXISTS "elective_groups_tenantId_programId_semester_idx"
  ON "elective_groups"("tenantId", "programId", "semester");

-- 4. Student tracks
CREATE TABLE IF NOT EXISTS "student_tracks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "trackId" UUID NOT NULL,
  "chosenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedBy" UUID,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "reason" TEXT,
  CONSTRAINT "student_tracks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "student_tracks_tenantId_studentId_idx" ON "student_tracks"("tenantId", "studentId");
CREATE INDEX IF NOT EXISTS "student_tracks_trackId_idx" ON "student_tracks"("trackId");

-- 5. Subject registration windows
CREATE TABLE IF NOT EXISTS "subject_registration_windows" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "cohortId" UUID NOT NULL,
  "academicYearId" UUID NOT NULL,
  "semester" INTEGER NOT NULL,
  "opensAt" TIMESTAMP(3) NOT NULL,
  "closesAt" TIMESTAMP(3) NOT NULL,
  "approvalMode" VARCHAR(20) NOT NULL DEFAULT 'AUTO',
  "status" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "subject_registration_windows_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "subject_registration_windows_tenantId_cohortId_semester_idx"
  ON "subject_registration_windows"("tenantId", "cohortId", "semester");

-- 6. Elective classes
CREATE TABLE IF NOT EXISTS "elective_classes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "subjectId" UUID NOT NULL,
  "academicYearId" UUID NOT NULL,
  "semester" INTEGER NOT NULL,
  "name" VARCHAR(150) NOT NULL,
  "sectionIds" JSONB,
  "capacity" INTEGER,
  "roomId" UUID,
  "room" VARCHAR(100),
  "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "elective_classes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "elective_classes_tenantId_subjectId_academicYearId_idx"
  ON "elective_classes"("tenantId", "subjectId", "academicYearId");

-- 7. Student subject registrations
CREATE TABLE IF NOT EXISTS "student_subject_registrations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "subjectId" UUID NOT NULL,
  "electiveGroupId" UUID,
  "windowId" UUID,
  "academicYearId" UUID NOT NULL,
  "semester" INTEGER NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "source" VARCHAR(10) NOT NULL DEFAULT 'SELF',
  "preferenceRank" INTEGER,
  "electiveClassId" UUID,
  "decidedBy" UUID,
  "decidedAt" TIMESTAMP(3),
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "student_subject_registrations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "student_subject_registrations_studentId_subjectId_academicYearId_key"
  ON "student_subject_registrations"("studentId", "subjectId", "academicYearId");
CREATE INDEX IF NOT EXISTS "student_subject_registrations_tenantId_subjectId_academicYearId_idx"
  ON "student_subject_registrations"("tenantId", "subjectId", "academicYearId");
CREATE INDEX IF NOT EXISTS "student_subject_registrations_studentId_semester_idx"
  ON "student_subject_registrations"("studentId", "semester");

-- 8. Teaching, Timetable, Attendance, Assessments & Exams electiveClassId
ALTER TABLE "faculty_subject_allocations" ADD COLUMN IF NOT EXISTS "electiveClassId" UUID;
ALTER TABLE "timetable_slots" ADD COLUMN IF NOT EXISTS "electiveClassId" UUID;
ALTER TABLE "class_sessions" ADD COLUMN IF NOT EXISTS "electiveClassId" UUID;
ALTER TABLE "continuous_assessments" ADD COLUMN IF NOT EXISTS "electiveClassId" UUID;
ALTER TABLE "exam_schedules" ADD COLUMN IF NOT EXISTS "electiveClassId" UUID;
