-- 25.12.2026: e-mail z potwierdzeniem zakupu, wysyłany przed włączeniem Premium (zgoda właściciela 25.12, 23:21).
--  * Klient ma dostać umowę, zgodę i regulamin na trwałym nośniku, zanim zacznie się usługa.
--  * Wysyła Worker rozliczeń: najpierw claim_confirmation (jeden wysyłający naraz), potem e-mail, na końcu settle_order.
--  * Awaria poczty nie zatrzymuje opłaconego Premium: brak wysyłki widać w panelu, a kolejne próby robi uzgodnienie.
--  * Adresu e-mail tu nie zapisujemy, tylko numer wiadomości.
BEGIN;
CREATE TABLE IF NOT EXISTS billing.confirmations (
  order_id uuid PRIMARY KEY REFERENCES billing.orders(id),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 1,
  sent_at timestamptz,
  message_id text,
  last_error text
);

-- Zamówienie, któremu należy się e-mail: opłacone albo z potwierdzoną pełną wpłatą, która za chwilę włączy Premium.
CREATE OR REPLACE FUNCTION billing.confirmation_needed(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
  SELECT EXISTS (SELECT 1 FROM billing.orders o JOIN app_private.user_profiles p ON p.auth_user_id = o.auth_user_id
    WHERE o.id = p_order AND p.email IS NOT NULL AND (o.status = 'paid' OR (
      o.min_units <= (SELECT COALESCE(sum(t.amount_units), 0) FROM billing.transfers t WHERE t.order_id = o.id AND t.status = 'confirmed' AND t.kind = 'match')
      AND NOT EXISTS (SELECT 1 FROM app_private.entitlement_grants g WHERE g.auth_user_id = o.auth_user_id AND g.revoked_at IS NULL AND g.starts_at <= clock_timestamp() AND g.ends_at IS NULL))))
$$;

-- Zajmuje wysyłkę i zwraca wszystko, co trafia do e-maila. Pusty wynik: nic do wysłania albo ktoś właśnie wysyła.
CREATE OR REPLACE FUNCTION billing.claim_confirmation(p_order uuid)
RETURNS TABLE (email text, lang text, plan_code text, period_days int, amount_units text, decimals int, symbol text, network text, created_at timestamptz,
  consent_at timestamptz, consent_text text, terms_version text, terms_text text, transactions text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
#variable_conflict use_column
BEGIN
  IF NOT billing.confirmation_needed(p_order) THEN RETURN; END IF;
  INSERT INTO billing.confirmations AS c (order_id) VALUES (p_order)
    ON CONFLICT (order_id) DO UPDATE SET claimed_at = clock_timestamp(), attempts = c.attempts + 1
      WHERE c.sent_at IS NULL AND c.attempts < 12 AND (c.last_error IS NOT NULL OR c.claimed_at < clock_timestamp() - interval '5 minutes');
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE billing.confirmations SET last_error = NULL WHERE order_id = p_order;
  RETURN QUERY SELECT p.email::text, k.lang, o.plan_code, o.period_days, o.amount_units::text, a.decimals::int, a.symbol, a.network, o.created_at,
      k.accepted_at, ks.body, ts.version, ts.body,
      ARRAY(SELECT t.tx_hash FROM billing.transfers t WHERE t.order_id = o.id AND t.status = 'confirmed' AND t.kind = 'match' ORDER BY t.id)
    FROM billing.orders o JOIN app_private.user_profiles p ON p.auth_user_id = o.auth_user_id JOIN billing.assets a ON a.id = o.asset_id
    -- Przy ponowionym zamówieniu liczy się ostatnia zaakceptowana wersja.
    LEFT JOIN LATERAL (SELECT * FROM billing.consents x WHERE x.order_id = o.id AND x.kind = 'immediate_delivery' ORDER BY x.id DESC LIMIT 1) k ON true
    LEFT JOIN billing.statements ks ON ks.kind = k.kind AND ks.version = k.version AND ks.lang = k.lang
    LEFT JOIN LATERAL (SELECT * FROM billing.consents x WHERE x.order_id = o.id AND x.kind = 'terms' ORDER BY x.id DESC LIMIT 1) r ON true
    LEFT JOIN billing.statements ts ON ts.kind = r.kind AND ts.version = r.version AND ts.lang = r.lang
    WHERE o.id = p_order;
END $$;

CREATE OR REPLACE FUNCTION billing.record_confirmation(p_order uuid, p_message_id text, p_error text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
BEGIN
  IF (p_message_id IS NULL) = (p_error IS NULL) THEN RAISE EXCEPTION 'confirmation_result_invalid' USING ERRCODE = 'P0001'; END IF;
  UPDATE billing.confirmations SET sent_at = CASE WHEN p_error IS NULL THEN clock_timestamp() END, message_id = left(p_message_id, 200), last_error = left(p_error, 200)
    WHERE order_id = p_order AND sent_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO billing.events (order_id, type, data) VALUES (p_order, CASE WHEN p_error IS NULL THEN 'confirmation_sent' ELSE 'confirmation_failed' END,
    CASE WHEN p_error IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('error', left(p_error, 200)) END);
END $$;

-- Dla uzgodnienia: zamówienia bez wysłanego e-maila, w tym nadane ręcznie.
CREATE OR REPLACE FUNCTION billing.confirmations_due() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
  SELECT o.id FROM billing.orders o LEFT JOIN billing.confirmations c ON c.order_id = o.id
    WHERE c.sent_at IS NULL AND COALESCE(c.attempts, 0) < 12 AND o.status IN ('paid', 'confirming', 'partially_paid', 'pending', 'expired', 'manual_review')
      AND (o.status = 'paid' OR EXISTS (SELECT 1 FROM billing.transfers t WHERE t.order_id = o.id AND t.status = 'confirmed'))
      AND billing.confirmation_needed(o.id)
    ORDER BY o.created_at LIMIT 50
$$;

-- Kopia księgi obejmuje także potwierdzenia.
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
      'consents', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]') FROM billing.consents t),
      'confirmations', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.order_id), '[]') FROM billing.confirmations t)))::text
$$;

REVOKE ALL ON billing.confirmations FROM PUBLIC;
REVOKE ALL ON FUNCTION billing.confirmation_needed(uuid), billing.claim_confirmation(uuid), billing.record_confirmation(uuid, text, text), billing.confirmations_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing.claim_confirmation(uuid), billing.record_confirmation(uuid, text, text), billing.confirmations_due() TO predyktor_billing_settler;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('predyktor_admin_api', 'predyktor_admin_test') LOOP
    EXECUTE format('GRANT SELECT ON billing.confirmations TO %I', r);
  END LOOP;
END $$;
COMMIT;
