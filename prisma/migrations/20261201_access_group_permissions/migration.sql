-- Access groups carry their permissions in a real column, and users are linked to groups
-- by id (renaming a group no longer breaks its members).

ALTER TABLE "access_groups"
  ADD COLUMN "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "isSystem" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "isAdminGroup" BOOLEAN NOT NULL DEFAULT false;

-- Permissions used to be hidden inside the description as <!--PERMS:[...]-->.
DO $$
DECLARE
  g RECORD;
BEGIN
  FOR g IN SELECT "id", substring("description" from '<!--PERMS:(.*?)-->') AS raw
           FROM "access_groups" WHERE "description" LIKE '%<!--PERMS:%'
  LOOP
    BEGIN
      UPDATE "access_groups"
      SET "permissions" = ARRAY(SELECT jsonb_array_elements_text(g.raw::jsonb))
      WHERE "id" = g."id";
    EXCEPTION WHEN others THEN
      -- Unreadable list: leave the group with no permissions.
      NULL;
    END;
  END LOOP;
END $$;

UPDATE "access_groups"
SET "description" = btrim(regexp_replace("description", '\n?<!--PERMS:.*?-->', '', 'g'))
WHERE "description" LIKE '%<!--PERMS:%';

UPDATE "access_groups"
SET "isSystem" = true
WHERE lower("name") IN (
  'front office / reception desk', 'accounts officer / fee cashier', 'admissions counselor',
  'examinations assistant', 'hostel warden', 'transport supervisor', 'librarian / library assistant',
  'hr operations executive', 'training & placement officer (tpo)', 'it systems & user security desk',
  'admin / college administrator', 'hod (head of department)', 'class teacher', 'faculty / teaching staff'
);

UPDATE "access_groups"
SET "isAdminGroup" = true
WHERE lower("name") = 'admin / college administrator';

-- Users must change a password that someone else chose for them.
ALTER TABLE "users" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "user_access_groups" (
    "userId" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_access_groups_pkey" PRIMARY KEY ("userId","groupId")
);

CREATE INDEX "user_access_groups_tenantId_idx" ON "user_access_groups"("tenantId");
CREATE INDEX "user_access_groups_groupId_idx" ON "user_access_groups"("groupId");

ALTER TABLE "user_access_groups" ADD CONSTRAINT "user_access_groups_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_access_groups" ADD CONSTRAINT "user_access_groups_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "access_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_access_groups" ADD CONSTRAINT "user_access_groups_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Existing memberships (stored as lists of group names in platform_settings under
-- "<tenantId>:user_access_group:<userId>") are moved by the server on its next start
-- (AccessService.migrateLegacyOnce), which also gives standard groups their starting
-- permissions and moves non-teaching staff to the STAFF role.
