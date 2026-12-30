-- F9: Mentor-Mentee tables (additive only)

CREATE TABLE "mentor_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "studentId" UUID NOT NULL,
  "staffId" UUID NOT NULL,
  "fromDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "toDate" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "mentor_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mentor_assignments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "mentor_assignments_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "mentor_assignments_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "mentor_assignments_tenantId_staffId_toDate_idx" ON "mentor_assignments"("tenantId", "staffId", "toDate");
CREATE INDEX "mentor_assignments_tenantId_studentId_toDate_idx" ON "mentor_assignments"("tenantId", "studentId", "toDate");
CREATE UNIQUE INDEX "mentor_assignments_one_open_per_student_idx" ON "mentor_assignments"("tenantId", "studentId") WHERE "toDate" IS NULL;

CREATE TABLE "mentor_meetings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "staffId" UUID NOT NULL,
  "date" TIMESTAMP(3) NOT NULL,
  "studentIds" UUID[] NOT NULL,
  "mode" VARCHAR(30) NOT NULL DEFAULT 'ONE_TO_ONE',
  "notes" TEXT NOT NULL,
  "concerns" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "followUpOn" TIMESTAMP(3),
  "confidential" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "mentor_meetings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mentor_meetings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "mentor_meetings_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "mentor_meetings_tenantId_staffId_date_idx" ON "mentor_meetings"("tenantId", "staffId", "date");
