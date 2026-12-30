-- ABC organization E2E fixes: additive columns only (ADD COLUMN IF NOT EXISTS).

-- F12-22: keep the priority the student chose on a complaint.
ALTER TABLE "student_complaints"
  ADD COLUMN IF NOT EXISTS "priority" VARCHAR(20) NOT NULL DEFAULT 'Normal';

-- F11-12: let a student see their own anonymous feedback without storing who wrote it.
ALTER TABLE "student_feedbacks"
  ADD COLUMN IF NOT EXISTS "ownerHash" VARCHAR(64);
CREATE INDEX IF NOT EXISTS "student_feedbacks_ownerHash_idx" ON "student_feedbacks"("ownerHash");

-- F01-07 / F01-10: college address, admin name and a subscription start date set by the Super Admin.
ALTER TABLE "tenants"
  ADD COLUMN IF NOT EXISTS "subscriptionStartDate" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "adminName" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "address" TEXT;

-- F06-01: next follow-up date on a front-office admission enquiry.
ALTER TABLE "front_office_enquiries"
  ADD COLUMN IF NOT EXISTS "nextFollowUpDate" TIMESTAMP(3);
