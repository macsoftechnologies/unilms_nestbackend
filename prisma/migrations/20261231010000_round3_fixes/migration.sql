-- Round 3 fixes (ABC report F14-F17, N-checks, launch report). Safe to run more than once.

-- N2-08: the standard Principal group no longer has payroll access, so staff salaries are hidden.
-- It gets read-only staff directory access instead. Only the shipped (isSystem) Principal group changes.
UPDATE "access_groups"
SET "permissions" = array_append(array_remove("permissions", 'hr_payroll'), 'staff_view'),
    "updatedAt" = NOW()
WHERE "isSystem" = true AND "name" = 'Principal' AND 'hr_payroll' = ANY("permissions")
  AND NOT ('staff_view' = ANY("permissions"));

UPDATE "access_groups"
SET "permissions" = array_remove("permissions", 'hr_payroll'),
    "updatedAt" = NOW()
WHERE "isSystem" = true AND "name" = 'Principal' AND 'hr_payroll' = ANY("permissions");

UPDATE "access_groups"
SET "permissionsCount" = COALESCE(array_length("permissions", 1), 0)
WHERE "isSystem" = true AND "name" = 'Principal';
