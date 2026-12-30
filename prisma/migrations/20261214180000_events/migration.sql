-- F7: Events & extension activities (additive only)

CREATE TABLE "institution_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "type" VARCHAR(40) NOT NULL,
  "departmentId" UUID,
  "startDate" DATE NOT NULL,
  "endDate" DATE,
  "venue" VARCHAR(255),
  "resourcePerson" VARCHAR(255),
  "collaborator" VARCHAR(255),
  "studentCount" INTEGER NOT NULL DEFAULT 0,
  "staffCount" INTEGER NOT NULL DEFAULT 0,
  "externalCount" INTEGER NOT NULL DEFAULT 0,
  "budget" DECIMAL(12, 2),
  "reportText" TEXT,
  "fileIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" VARCHAR(30) NOT NULL DEFAULT 'PLANNED',
  "approvedBy" UUID,
  "academicYear" VARCHAR(50) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "institution_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "institution_events_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "institution_events_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "institution_events_tenantId_academicYear_type_idx" ON "institution_events"("tenantId", "academicYear", "type");
CREATE INDEX "institution_events_tenantId_status_idx" ON "institution_events"("tenantId", "status");

CREATE TABLE "event_participants" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "eventId" UUID NOT NULL,
  "studentId" UUID,
  "staffId" UUID,
  "role" VARCHAR(30) NOT NULL DEFAULT 'PARTICIPANT',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "event_participants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_participants_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "institution_events"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_participants_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_participants_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "event_participants_eventId_idx" ON "event_participants"("eventId");
CREATE INDEX "event_participants_studentId_idx" ON "event_participants"("studentId");
CREATE INDEX "event_participants_staffId_idx" ON "event_participants"("staffId");
