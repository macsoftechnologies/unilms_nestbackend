-- Add termType ('SEMESTER' | 'ANNUAL') to programs for semester vs annual courses (e.g. D.Pharm)
ALTER TABLE "programs" ADD COLUMN IF NOT EXISTS "termType" VARCHAR(20) NOT NULL DEFAULT 'SEMESTER';
