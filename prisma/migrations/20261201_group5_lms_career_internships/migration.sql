-- Group 5: Career Profiles, Internship Workspace, Video Progress, Course Licenses
ALTER TABLE "lms_course_lessons"
  ADD COLUMN IF NOT EXISTS "quizJson" JSONB;

CREATE TABLE IF NOT EXISTS "lms_lesson_progress" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "courseId" UUID NOT NULL,
  "lessonId" UUID NOT NULL,
  "secondsWatched" INTEGER NOT NULL DEFAULT 0,
  "lastPositionSeconds" INTEGER NOT NULL DEFAULT 0,
  "lastHeartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lms_lesson_progress_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "lms_lesson_progress_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "lms_lesson_progress_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "lms_lesson_progress_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "lms_courses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "lms_lesson_progress_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "lms_course_lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "lms_lesson_progress_tenantId_studentId_lessonId_key" ON "lms_lesson_progress"("tenantId", "studentId", "lessonId");
CREATE INDEX IF NOT EXISTS "lms_lesson_progress_tenantId_idx" ON "lms_lesson_progress"("tenantId");
CREATE INDEX IF NOT EXISTS "lms_lesson_progress_studentId_idx" ON "lms_lesson_progress"("studentId");
CREATE INDEX IF NOT EXISTS "lms_lesson_progress_courseId_idx" ON "lms_lesson_progress"("courseId");

CREATE TABLE IF NOT EXISTS "lms_course_licenses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "courseId" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "assignedBy" VARCHAR(255),
  "status" VARCHAR(50) NOT NULL DEFAULT 'Active',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lms_course_licenses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "lms_course_licenses_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "lms_courses"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "lms_course_licenses_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "lms_course_licenses_courseId_tenantId_key" ON "lms_course_licenses"("courseId", "tenantId");
CREATE INDEX IF NOT EXISTS "lms_course_licenses_tenantId_idx" ON "lms_course_licenses"("tenantId");

CREATE TABLE IF NOT EXISTS "student_career_profiles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "educationJson" JSONB,
  "skillsJson" JSONB,
  "projectsJson" JSONB,
  "experienceJson" JSONB,
  "certificationsJson" JSONB,
  "portfolioJson" JSONB,
  "resumeFileId" UUID,
  "isPortfolioPublic" BOOLEAN NOT NULL DEFAULT false,
  "portfolioSlug" VARCHAR(120),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "student_career_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "student_career_profiles_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "student_career_profiles_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "student_career_profiles_resumeFileId_fkey" FOREIGN KEY ("resumeFileId") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "student_career_profiles_studentId_key" ON "student_career_profiles"("studentId");
CREATE UNIQUE INDEX IF NOT EXISTS "student_career_profiles_portfolioSlug_key" ON "student_career_profiles"("portfolioSlug");
CREATE INDEX IF NOT EXISTS "student_career_profiles_tenantId_idx" ON "student_career_profiles"("tenantId");

CREATE TABLE IF NOT EXISTS "internship_milestones" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "postingId" UUID NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "description" TEXT,
  "dueDate" DATE,
  "weight" INTEGER NOT NULL DEFAULT 10,
  "order" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "internship_milestones_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "internship_milestones_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_milestones_postingId_fkey" FOREIGN KEY ("postingId") REFERENCES "internship_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "internship_milestones_tenantId_idx" ON "internship_milestones"("tenantId");
CREATE INDEX IF NOT EXISTS "internship_milestones_postingId_idx" ON "internship_milestones"("postingId");

CREATE TABLE IF NOT EXISTS "internship_applications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "postingId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "mentorStaffId" UUID,
  "status" VARCHAR(50) NOT NULL DEFAULT 'Applied',
  "resumeFileId" UUID,
  "remarks" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "internship_applications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "internship_applications_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_applications_postingId_fkey" FOREIGN KEY ("postingId") REFERENCES "internship_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_applications_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_applications_mentorStaffId_fkey" FOREIGN KEY ("mentorStaffId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "internship_applications_resumeFileId_fkey" FOREIGN KEY ("resumeFileId") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "internship_applications_tenantId_postingId_studentId_key" ON "internship_applications"("tenantId", "postingId", "studentId");
CREATE INDEX IF NOT EXISTS "internship_applications_tenantId_idx" ON "internship_applications"("tenantId");
CREATE INDEX IF NOT EXISTS "internship_applications_studentId_idx" ON "internship_applications"("studentId");
CREATE INDEX IF NOT EXISTS "internship_applications_mentorStaffId_idx" ON "internship_applications"("mentorStaffId");

CREATE TABLE IF NOT EXISTS "internship_milestone_submissions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "applicationId" UUID NOT NULL,
  "milestoneId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "fileId" UUID,
  "note" TEXT,
  "status" VARCHAR(50) NOT NULL DEFAULT 'Submitted',
  "score" INTEGER,
  "feedback" TEXT,
  "reviewedByStaffId" UUID,
  "reviewedBySupervisor" VARCHAR(255),
  "reviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "internship_milestone_submissions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "internship_milestone_submissions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_milestone_submissions_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "internship_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_milestone_submissions_milestoneId_fkey" FOREIGN KEY ("milestoneId") REFERENCES "internship_milestones"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_milestone_submissions_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_milestone_submissions_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "stored_files"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "internship_milestone_submissions_reviewedByStaffId_fkey" FOREIGN KEY ("reviewedByStaffId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "internship_milestone_submissions_applicationId_milestoneId_key" ON "internship_milestone_submissions"("applicationId", "milestoneId");
CREATE INDEX IF NOT EXISTS "internship_milestone_submissions_tenantId_idx" ON "internship_milestone_submissions"("tenantId");
CREATE INDEX IF NOT EXISTS "internship_milestone_submissions_applicationId_idx" ON "internship_milestone_submissions"("applicationId");

CREATE TABLE IF NOT EXISTS "internship_supervisor_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "applicationId" UUID NOT NULL,
  "tokenHash" VARCHAR(128) NOT NULL,
  "supervisorName" VARCHAR(255),
  "supervisorEmail" VARCHAR(255),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "internship_supervisor_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "internship_supervisor_tokens_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "internship_supervisor_tokens_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "internship_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "internship_supervisor_tokens_tokenHash_key" ON "internship_supervisor_tokens"("tokenHash");
CREATE INDEX IF NOT EXISTS "internship_supervisor_tokens_tenantId_idx" ON "internship_supervisor_tokens"("tenantId");
CREATE INDEX IF NOT EXISTS "internship_supervisor_tokens_applicationId_idx" ON "internship_supervisor_tokens"("applicationId");
