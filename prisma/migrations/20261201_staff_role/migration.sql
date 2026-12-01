-- Non-teaching staff get their own role; access comes from access groups.
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'STAFF';
