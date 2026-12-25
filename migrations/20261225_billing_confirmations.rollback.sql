-- Usuwa dziennik potwierdzeń i przywraca kopię księgi bez niego. Najpierw wycofaj Worker rozliczeń.
BEGIN;
DROP FUNCTION IF EXISTS billing.confirmations_due(), billing.claim_confirmation(uuid), billing.record_confirmation(uuid, text, text), billing.confirmation_needed(uuid);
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
DROP TABLE IF EXISTS billing.confirmations;
COMMIT;
