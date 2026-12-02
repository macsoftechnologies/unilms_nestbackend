-- The old one-allocation-per-subject rule was never removed (an earlier migration dropped a
-- misspelled index name), so a teacher could not teach the same subject to two sections.
-- The correct rule (staff + subject + section + academic year) already exists.
DROP INDEX IF EXISTS "faculty_subject_allocations_tenantId_staffId_subjectId_acad_key";
