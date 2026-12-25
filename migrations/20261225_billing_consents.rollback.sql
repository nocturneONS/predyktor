-- Zgody są dowodem zakupu: przy istniejących zgodach ten plik niczego nie usunie.
BEGIN;
DO $$ BEGIN
  IF to_regclass('billing.consents') IS NOT NULL AND EXISTS (SELECT 1 FROM billing.consents) THEN RAISE EXCEPTION 'billing.consents is not empty'; END IF;
END $$;
-- Funkcję settle_order przywraca ponowne uruchomienie 20261225_billing_core.sql (przed usunięciem kolumny manual_grant).
DROP TRIGGER IF EXISTS reopen_review ON billing.orders;
DROP FUNCTION IF EXISTS billing.reopen_review(), billing.admin_resolve(uuid, text, text, uuid), billing.create_order(uuid, text, text, bigint, text, text, text, text), billing.accept_statements(uuid, uuid, text, text, text);
DROP TABLE IF EXISTS billing.consents, billing.statements;
DROP FUNCTION IF EXISTS billing.guard_consents();
ALTER TABLE billing.orders DROP COLUMN IF EXISTS reviewed_at, DROP COLUMN IF EXISTS reviewed_by, DROP COLUMN IF EXISTS review_note, DROP COLUMN IF EXISTS manual_grant;
GRANT EXECUTE ON FUNCTION billing.create_order(uuid, text, text, bigint, text) TO predyktor_user_api;
COMMIT;
