-- F13: Exam Seating Plan
CREATE TABLE IF NOT EXISTS "exam_rooms" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" VARCHAR(100) NOT NULL,
  "rows" INTEGER NOT NULL,
  "benchesPerRow" INTEGER NOT NULL,
  "seatsPerBench" INTEGER NOT NULL DEFAULT 2,
  "blockedSeats" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "exam_rooms_tenant_name_key" ON "exam_rooms"("tenantId","name");

CREATE TABLE IF NOT EXISTS "exam_seats" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "examDate" DATE NOT NULL,
  "session" VARCHAR(10) NOT NULL,
  "examScheduleId" UUID NOT NULL REFERENCES "exam_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "studentId" UUID NOT NULL REFERENCES "student_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "roomId" UUID NOT NULL REFERENCES "exam_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "seatLabel" VARCHAR(20) NOT NULL,
  "isPublished" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "exam_seats_student_slot" ON "exam_seats"("tenantId","examDate","session","studentId");
CREATE UNIQUE INDEX IF NOT EXISTS "exam_seats_room_seat_slot" ON "exam_seats"("tenantId","examDate","session","roomId","seatLabel");
