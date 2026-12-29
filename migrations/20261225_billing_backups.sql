-- 25.12.2026: kopia księgi płatności poza bazą (zgoda właściciela 25.12, 12:36).
--  * billing.export_ledger() zwraca całą księgę jako jeden tekst JSON; Worker rozliczeń zapisuje go w prywatnym R2.
--  * W kopii nie ma e-maili ani nazw: tylko uuid konta, adresy wpłat i publiczne numery transakcji.
--  * billing.backups to dowód, że kopia powstała; panel admina pokazuje datę ostatniej.
-- Odtworzenie: scripts/billing_ledger_restore.py.
BEGIN;
CREATE TABLE IF NOT EXISTS billing.backups (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  object_key text NOT NULL UNIQUE,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes int NOT NULL CHECK (bytes > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION billing.export_ledger() RETURNS text
-- Stała strefa: ta sama księga ma dać ten sam tekst w każdej bazie.
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' SET timezone TO 'UTC' AS $$
  SELECT jsonb_build_object('format', 1, 'exported_at', now(),
    -- Najwyższy użyty numer adresu: bez niego nie wiadomo, jak daleko szukać środków w portfelu.
    'address_index', (SELECT jsonb_build_object('last_value', s.last_value, 'is_called', s.is_called) FROM billing.address_index_seq s),
    'tables', jsonb_build_object(
      'plans', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.code), '[]') FROM billing.plans t),
      'assets', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]') FROM billing.assets t),
      'statements', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.kind, t.version, t.lang), '[]') FROM billing.statements t),
      'orders', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.address_index), '[]') FROM billing.orders t),
      'transfers', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]') FROM billing.transfers t),
      'events', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]') FROM billing.events t),
      'consents', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]') FROM billing.consents t)))::text
$$;

CREATE OR REPLACE FUNCTION billing.record_backup(p_key text, p_sha256 text, p_bytes int) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
  INSERT INTO billing.backups (object_key, sha256, bytes) VALUES (p_key, p_sha256, p_bytes)
$$;

REVOKE ALL ON billing.backups FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.export_ledger(), billing.record_backup(text, text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.export_ledger(), billing.record_backup(text, text, int) TO predyktor_billing_settler;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('predyktor_admin_api', 'predyktor_admin_test') LOOP
    EXECUTE format('GRANT SELECT ON billing.backups TO %I', r);
  END LOOP;
END $$;
COMMIT;
