-- Allow one parent user account to be linked to multiple children (siblings)
DROP INDEX IF EXISTS "parent_profiles_userId_key";
CREATE INDEX IF NOT EXISTS "parent_profiles_userId_idx" ON "parent_profiles"("userId");
