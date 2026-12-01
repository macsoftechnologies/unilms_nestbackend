-- Keep stored files when an uploading user is deleted
ALTER TABLE "stored_files" ALTER COLUMN "uploadedByUserId" DROP NOT NULL;
ALTER TABLE "stored_files" DROP CONSTRAINT IF EXISTS "stored_files_uploadedByUserId_fkey";
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_uploadedByUserId_fkey"
  FOREIGN KEY ("uploadedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
