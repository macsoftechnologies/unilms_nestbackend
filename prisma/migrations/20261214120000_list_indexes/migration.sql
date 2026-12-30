-- Composite indexes for server-side list filtering, paging, and status counts (Phase 2 L1)
CREATE INDEX IF NOT EXISTS "student_profiles_tenantId_cohortId_sectionId_idx" ON "student_profiles"("tenantId", "cohortId", "sectionId");
CREATE INDEX IF NOT EXISTS "student_profiles_tenantId_status_idx" ON "student_profiles"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "student_invoices_tenantId_status_semester_idx" ON "student_invoices"("tenantId", "status", "semester");
CREATE INDEX IF NOT EXISTS "applications_tenantId_status_programId_idx" ON "applications"("tenantId", "status", "programId");
CREATE INDEX IF NOT EXISTS "attendance_records_tenantId_date_idx" ON "attendance_records"("tenantId", "date");
