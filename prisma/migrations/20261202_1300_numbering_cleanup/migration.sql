-- Numbering clean-up.
-- 1) Sequences that nothing uses any more.
DROP SEQUENCE IF EXISTS "finance_invoice_seq";
DROP SEQUENCE IF EXISTS "transport_pass_seq";
DROP SEQUENCE IF EXISTS "transport_rfid_seq";

-- 2) Keep the shared counters ahead of numbers already issued, so a new number never
--    repeats one that exists (safe on an empty database: nothing changes).
CREATE SEQUENCE IF NOT EXISTS "invoice_number_seq" START 1;
CREATE SEQUENCE IF NOT EXISTS "transport_pass_number_seq" START 1;

DO $$
DECLARE
  max_invoice BIGINT;
  max_pass BIGINT;
BEGIN
  SELECT COALESCE(MAX((regexp_match("invoiceNumber", '^INV-[0-9]{4}-([0-9]+)$'))[1]::BIGINT), 0)
    INTO max_invoice FROM "student_invoices";
  IF max_invoice > (SELECT last_value FROM "invoice_number_seq") THEN
    PERFORM setval('invoice_number_seq', max_invoice);
  END IF;

  SELECT COALESCE(MAX((regexp_match("passNumber", '^(?:BUS-)?PASS-(?:[0-9]{4}-)?([0-9]+)$'))[1]::BIGINT), 0)
    INTO max_pass FROM "transport_subscriptions";
  IF max_pass > (SELECT last_value FROM "transport_pass_number_seq") THEN
    PERFORM setval('transport_pass_number_seq', max_pass);
  END IF;
END $$;
