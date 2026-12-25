-- 25.12.2026: Etap 10, zamówienia i rozliczenia płatności w stablecoinach (decyzje właściciela 25.12, 09:05-09:16).
--  * USDC: Polygon, Arbitrum, Base. USDT: Polygon, Arbitrum. Plany: miesiąc, rok, dożywotni.
--  * Każde zamówienie ma własny adres z klucza publicznego portfela „kasa”; adres nigdy nie wraca do puli.
--  * Premium powstaje wyłącznie jako grant w app_private.entitlement_grants (source 'order'); drugiego systemu nie ma.
--  * Zakup wydłuża koniec obecnego dostępu (jak nagroda za polecenie): grant zaczyna się teraz, a kończy
--    w max(teraz, obecny koniec) + okres. recompute_entitlement() nie widzi grantów, które zaczną się później.
--  * Kwoty w najmniejszych jednostkach tokena (6 miejsc), zawsze liczby całkowite.
--  * Pary walut są tu WYŁĄCZONE (enabled = false). Włączenie to osobna, świadoma decyzja.
-- Tabele billing nie mają klucza obcego do konta: usunięcie konta nie może skasować księgi. Zostaje w niej tylko uuid.
BEGIN;
CREATE SCHEMA IF NOT EXISTS billing;
REVOKE ALL ON SCHEMA billing FROM PUBLIC;

DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['predyktor_billing_monitor', 'predyktor_billing_settler'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN', r); END IF;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS billing.plans (
  code text PRIMARY KEY CHECK (code IN ('month', 'year', 'lifetime')),
  price_cents int NOT NULL CHECK (price_cents > 0),
  period_days int CHECK (period_days > 0),
  referral_months int NOT NULL CHECK (referral_months >= 1),
  active boolean NOT NULL DEFAULT true,
  CHECK ((code = 'lifetime') = (period_days IS NULL))
);
INSERT INTO billing.plans (code, price_cents, period_days, referral_months) VALUES
  ('month', 1999, 30, 1), ('year', 11999, 365, 12), ('lifetime', 19900, NULL, 12)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS billing.assets (
  id text PRIMARY KEY,
  network text NOT NULL,
  chain_id bigint NOT NULL,
  symbol text NOT NULL CHECK (symbol IN ('USDC', 'USDT')),
  contract text NOT NULL CHECK (contract ~ '^0x[0-9a-f]{40}$'),
  decimals int NOT NULL CHECK (decimals BETWEEN 2 AND 18),
  issuer text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  UNIQUE (chain_id, contract)
);
INSERT INTO billing.assets (id, network, chain_id, symbol, contract, decimals, issuer) VALUES
  ('usdc-polygon',  'polygon',  137,   'USDC', '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', 6, 'Circle'),
  ('usdc-arbitrum', 'arbitrum', 42161, 'USDC', '0xaf88d065e77c8cc2239327c5edb3a432268e5831', 6, 'Circle'),
  ('usdc-base',     'base',     8453,  'USDC', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 6, 'Circle'),
  ('usdt-polygon',  'polygon',  137,   'USDT', '0xc2132d05d31c914a87c6611c10748aeb04b58e8f', 6, 'USDT0'),
  ('usdt-arbitrum', 'arbitrum', 42161, 'USDT', '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9', 6, 'USDT0')
ON CONFLICT (id) DO NOTHING;

-- Kolejny numer adresu. Numer spalony (błąd po drodze) zostaje pusty: to bezpieczniejsze niż ponowne użycie.
CREATE SEQUENCE IF NOT EXISTS billing.address_index_seq AS bigint MINVALUE 0 START 0 MAXVALUE 2147483647 NO CYCLE;

CREATE TABLE IF NOT EXISTS billing.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid NOT NULL,
  plan_code text NOT NULL REFERENCES billing.plans(code),
  period_days int,
  referral_months int NOT NULL,
  asset_id text NOT NULL REFERENCES billing.assets(id),
  amount_units numeric(38,0) NOT NULL CHECK (amount_units > 0),
  min_units numeric(38,0) NOT NULL CHECK (min_units > 0),
  received_units numeric(38,0) NOT NULL DEFAULT 0,
  address_index bigint NOT NULL UNIQUE,
  address text NOT NULL UNIQUE CHECK (address ~ '^0x[0-9a-f]{40}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirming', 'partially_paid', 'paid', 'expired', 'manual_review')),
  review_reason text,
  late boolean NOT NULL DEFAULT false,
  grant_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  paid_at timestamptz,
  CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  CHECK (min_units <= amount_units)
);
CREATE INDEX IF NOT EXISTS orders_user ON billing.orders (auth_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_open ON billing.orders (expires_at) WHERE status IN ('pending', 'confirming', 'partially_paid');

CREATE TABLE IF NOT EXISTS billing.transfers (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain_id bigint NOT NULL,
  tx_hash text NOT NULL CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  log_index int NOT NULL CHECK (log_index >= 0),
  contract text NOT NULL CHECK (contract ~ '^0x[0-9a-f]{40}$'),
  from_address text NOT NULL CHECK (from_address ~ '^0x[0-9a-f]{40}$'),
  to_address text NOT NULL CHECK (to_address ~ '^0x[0-9a-f]{40}$'),
  amount_units numeric(38,0) NOT NULL CHECK (amount_units >= 0),
  block_number bigint NOT NULL CHECK (block_number >= 0),
  block_time timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('detected', 'confirmed', 'reorged')),
  kind text NOT NULL CHECK (kind IN ('match', 'wrong_asset')),
  order_id uuid NOT NULL REFERENCES billing.orders(id),
  detected_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  UNIQUE (chain_id, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS transfers_order ON billing.transfers (order_id);

CREATE TABLE IF NOT EXISTS billing.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid REFERENCES billing.orders(id),
  type text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_order ON billing.events (order_id, id);

-- Księga zdarzeń tylko do dopisywania; zamówień i transferów nie wolno kasować ani zmieniać ich tożsamości.
CREATE OR REPLACE FUNCTION billing.guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR TG_TABLE_NAME = 'events' THEN
    RAISE EXCEPTION 'billing.% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_TABLE_NAME = 'orders' THEN
    IF (OLD.id, OLD.auth_user_id, OLD.plan_code, OLD.asset_id, OLD.amount_units, OLD.min_units, OLD.address, OLD.address_index, OLD.created_at, OLD.expires_at)
       IS DISTINCT FROM (NEW.id, NEW.auth_user_id, NEW.plan_code, NEW.asset_id, NEW.amount_units, NEW.min_units, NEW.address, NEW.address_index, NEW.created_at, NEW.expires_at)
       OR OLD.period_days IS DISTINCT FROM NEW.period_days
       OR (OLD.status = 'paid' AND (NEW.status <> 'paid' OR NEW.grant_id IS DISTINCT FROM OLD.grant_id OR NEW.paid_at IS DISTINCT FROM OLD.paid_at)) THEN
      RAISE EXCEPTION 'order terms are frozen' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF (OLD.chain_id, OLD.tx_hash, OLD.log_index, OLD.contract, OLD.from_address, OLD.to_address, OLD.amount_units, OLD.order_id, OLD.kind)
       IS DISTINCT FROM (NEW.chain_id, NEW.tx_hash, NEW.log_index, NEW.contract, NEW.from_address, NEW.to_address, NEW.amount_units, NEW.order_id, NEW.kind) THEN
    RAISE EXCEPTION 'transfer identity is frozen' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['orders', 'transfers', 'events'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS guard_rows ON billing.%I', t);
    EXECUTE format('CREATE TRIGGER guard_rows BEFORE UPDATE OR DELETE ON billing.%I FOR EACH ROW EXECUTE FUNCTION billing.guard()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS guard_truncate ON billing.%I', t);
    EXECUTE format('CREATE TRIGGER guard_truncate BEFORE TRUNCATE ON billing.%I FOR EACH STATEMENT EXECUTE FUNCTION billing.guard()', t);
  END LOOP;
END $$;

-- Sprawdza, czy konto może złożyć zamówienie; zwraca już otwarte takie samo zamówienie albo rezerwuje numer adresu.
CREATE OR REPLACE FUNCTION billing.prepare_order(p_user uuid, p_plan text, p_asset text)
RETURNS TABLE(existing_order uuid, address_index bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
#variable_conflict use_column
DECLARE v_existing uuid;
BEGIN
  PERFORM 1 FROM app_private.user_profiles WHERE auth_user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'user_not_found' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM billing.plans WHERE code = p_plan AND active) THEN RAISE EXCEPTION 'plan_unavailable' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM billing.assets WHERE id = p_asset AND enabled) THEN RAISE EXCEPTION 'asset_unavailable' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM app_private.entitlement_grants g WHERE g.auth_user_id = p_user AND g.revoked_at IS NULL AND g.starts_at <= now() AND g.ends_at IS NULL) THEN
    RAISE EXCEPTION 'already_lifetime' USING ERRCODE = 'P0001';
  END IF;
  SELECT o.id INTO v_existing FROM billing.orders o JOIN billing.plans p ON p.code = o.plan_code JOIN billing.assets a ON a.id = o.asset_id
    WHERE o.auth_user_id = p_user AND o.plan_code = p_plan AND o.asset_id = p_asset AND o.status IN ('pending', 'confirming', 'partially_paid')
      AND (o.status <> 'pending' OR (o.expires_at > now() + interval '10 minutes' AND o.amount_units = p.price_cents * 10::numeric ^ (a.decimals - 2)))
    ORDER BY o.created_at DESC LIMIT 1;
  IF FOUND THEN RETURN QUERY SELECT v_existing, NULL::bigint; RETURN; END IF;
  IF (SELECT count(*) FROM billing.orders WHERE auth_user_id = p_user AND status = 'pending' AND expires_at > now()) >= 3
     OR (SELECT count(*) FROM billing.orders WHERE auth_user_id = p_user AND created_at > now() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'too_many_orders' USING ERRCODE = 'P0001';
  END IF;
  RETURN QUERY SELECT NULL::uuid, nextval('billing.address_index_seq');
END $$;

-- Cena i okres zawsze z tabeli planów, nigdy z przeglądarki. Ważność 60 minut.
CREATE OR REPLACE FUNCTION billing.create_order(p_user uuid, p_plan text, p_asset text, p_index bigint, p_address text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE p billing.plans%ROWTYPE; a billing.assets%ROWTYPE; v_amount numeric; v_id uuid; v_last bigint; v_called boolean;
BEGIN
  PERFORM 1 FROM app_private.user_profiles WHERE auth_user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'user_not_found' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO p FROM billing.plans WHERE code = p_plan AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO a FROM billing.assets WHERE id = p_asset AND enabled;
  IF NOT FOUND THEN RAISE EXCEPTION 'asset_unavailable' USING ERRCODE = 'P0001'; END IF;
  SELECT last_value, is_called INTO v_last, v_called FROM billing.address_index_seq;
  IF p_index IS NULL OR p_index < 0 OR NOT v_called OR p_index > v_last THEN RAISE EXCEPTION 'address_index_not_reserved' USING ERRCODE = 'P0001'; END IF;
  -- Drugi raz ten sam limit, bo dwa równoległe żądania mogły przejść przez prepare_order.
  IF (SELECT count(*) FROM billing.orders WHERE auth_user_id = p_user AND status = 'pending' AND expires_at > now()) >= 3 THEN
    RAISE EXCEPTION 'too_many_orders' USING ERRCODE = 'P0001';
  END IF;
  v_amount := p.price_cents * 10::numeric ^ (a.decimals - 2);
  INSERT INTO billing.orders (auth_user_id, plan_code, period_days, referral_months, asset_id, amount_units, min_units, address_index, address, expires_at)
    VALUES (p_user, p.code, p.period_days, p.referral_months, a.id, v_amount, v_amount - floor(v_amount / 100), p_index, lower(p_address), now() + interval '60 minutes')
    RETURNING id INTO v_id;
  INSERT INTO billing.events (order_id, type, data) VALUES (v_id, 'created', jsonb_build_object('plan', p.code, 'asset', a.id, 'amount_units', v_amount::text, 'address_index', p_index));
  RETURN v_id;
END $$;

-- Zapis transferu z sieci. Tylko zapisuje: nie nadaje Premium. NULL = adres nie należy do żadnego zamówienia.
CREATE OR REPLACE FUNCTION billing.record_transfer(p_chain bigint, p_tx text, p_log int, p_contract text, p_from text, p_to text,
  p_amount numeric, p_block bigint, p_block_time timestamptz, p_confirmed boolean)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE o billing.orders%ROWTYPE; a billing.assets%ROWTYPE; t billing.transfers%ROWTYPE; v_kind text;
BEGIN
  SELECT * INTO o FROM billing.orders WHERE address = lower(p_to) FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_amount IS NULL OR p_amount <> trunc(p_amount) THEN RAISE EXCEPTION 'amount must be an integer' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_amount = 0 THEN RETURN NULL; END IF; -- transfery zerowe to typowa sztuczka z podszywaniem się pod adres
  SELECT * INTO a FROM billing.assets WHERE id = o.asset_id;
  v_kind := CASE WHEN a.chain_id = p_chain AND a.contract = lower(p_contract) THEN 'match' ELSE 'wrong_asset' END;
  -- Obcy token, którego nie znamy z żadnej sieci, to spam: nie może blokować ani zaśmiecać zamówień.
  IF v_kind = 'wrong_asset' AND NOT EXISTS (SELECT 1 FROM billing.assets WHERE chain_id = p_chain AND contract = lower(p_contract)) THEN RETURN NULL; END IF;
  SELECT * INTO t FROM billing.transfers WHERE chain_id = p_chain AND tx_hash = lower(p_tx) AND log_index = p_log FOR UPDATE;
  IF FOUND THEN
    IF t.to_address <> lower(p_to) OR t.contract <> lower(p_contract) OR t.amount_units <> p_amount THEN
      RAISE EXCEPTION 'transfer data mismatch' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    -- Potwierdzonego transferu spóźnione zdarzenie „wykryto” nie cofa.
    IF (p_confirmed AND t.status <> 'confirmed') OR (NOT p_confirmed AND t.status = 'reorged') THEN
      UPDATE billing.transfers SET status = CASE WHEN p_confirmed THEN 'confirmed' ELSE 'detected' END,
        confirmed_at = CASE WHEN p_confirmed THEN now() END, block_number = p_block, block_time = p_block_time WHERE id = t.id;
      INSERT INTO billing.events (order_id, type, data) VALUES (o.id, CASE WHEN p_confirmed THEN 'transfer_confirmed' ELSE 'transfer_detected' END, jsonb_build_object('transfer_id', t.id));
    END IF;
    RETURN o.id;
  END IF;
  INSERT INTO billing.transfers (chain_id, tx_hash, log_index, contract, from_address, to_address, amount_units, block_number, block_time, status, kind, order_id, confirmed_at)
    VALUES (p_chain, lower(p_tx), p_log, lower(p_contract), lower(p_from), lower(p_to), p_amount, p_block, p_block_time,
            CASE WHEN p_confirmed THEN 'confirmed' ELSE 'detected' END, v_kind, o.id, CASE WHEN p_confirmed THEN now() END)
    RETURNING * INTO t;
  INSERT INTO billing.events (order_id, type, data) VALUES (o.id, CASE WHEN p_confirmed THEN 'transfer_confirmed' ELSE 'transfer_detected' END,
    jsonb_build_object('transfer_id', t.id, 'kind', v_kind, 'amount_units', p_amount::text));
  RETURN o.id;
END $$;

-- Transfer zniknął z łańcucha (reorganizacja).
CREATE OR REPLACE FUNCTION billing.mark_reorged(p_chain bigint, p_tx text, p_log int)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE v_order uuid; v_id bigint;
BEGIN
  SELECT t.order_id INTO v_order FROM billing.transfers t WHERE t.chain_id = p_chain AND t.tx_hash = lower(p_tx) AND t.log_index = p_log;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM billing.orders WHERE id = v_order FOR UPDATE; -- ta sama kolejność blokad co w record_transfer
  UPDATE billing.transfers SET status = 'reorged', confirmed_at = NULL WHERE chain_id = p_chain AND tx_hash = lower(p_tx) AND log_index = p_log AND status <> 'reorged' RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN INSERT INTO billing.events (order_id, type, data) VALUES (v_order, 'transfer_reorged', jsonb_build_object('transfer_id', v_id)); END IF;
  RETURN v_order;
END $$;

-- Jedyne miejsce, które zamienia wpłatę w Premium. Można wywołać dowolnie wiele razy: jedno zamówienie = jeden grant.
CREATE OR REPLACE FUNCTION billing.settle_order(p_order uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE o billing.orders%ROWTYPE; v_user uuid; v_ok numeric; v_all numeric; v_last timestamptz; v_wrong boolean; v_status text; v_reason text;
  v_lifetime boolean; v_until timestamptz; v_end timestamptz; v_grant bigint; v_over numeric;
BEGIN
  -- Kolejność blokad: konto, potem zamówienie. Dwa zamówienia jednej osoby rozliczają się po kolei i nie nadpisują końca Premium.
  SELECT auth_user_id INTO v_user FROM billing.orders WHERE id = p_order;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found' USING ERRCODE = 'no_data_found'; END IF;
  PERFORM 1 FROM app_private.user_profiles WHERE auth_user_id = v_user FOR UPDATE;
  IF NOT FOUND THEN v_reason := 'account_deleted'; END IF;
  SELECT * INTO o FROM billing.orders WHERE id = p_order FOR UPDATE;
  -- Nadpłatę sprawdza człowiek dopiero od 1 USD (decyzja właściciela 25.12, 13:23); mniejszą widać w kwocie zamówienia.
  SELECT o.amount_units + 10::numeric ^ a.decimals INTO v_over FROM billing.assets a WHERE a.id = o.asset_id;

  SELECT COALESCE(sum(amount_units) FILTER (WHERE status = 'confirmed' AND kind = 'match'), 0),
         COALESCE(sum(amount_units) FILTER (WHERE status <> 'reorged' AND kind = 'match'), 0),
         max(block_time) FILTER (WHERE status = 'confirmed' AND kind = 'match'),
         COALESCE(bool_or(kind = 'wrong_asset' AND status <> 'reorged'), false)
    INTO v_ok, v_all, v_last, v_wrong FROM billing.transfers WHERE order_id = o.id;

  IF o.status = 'paid' THEN
    -- Premium nie cofa się samo: sprawdza człowiek.
    v_reason := CASE WHEN v_ok < o.min_units THEN 'reorg_after_paid' WHEN v_wrong THEN 'wrong_asset' WHEN v_ok >= v_over THEN 'overpaid' END;
    IF v_ok <> o.received_units OR v_reason IS DISTINCT FROM o.review_reason THEN
      UPDATE billing.orders SET received_units = v_ok, review_reason = v_reason WHERE id = o.id;
      INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'paid_order_changed', jsonb_build_object('received_units', v_ok::text, 'review', v_reason));
    END IF;
    RETURN 'paid';
  END IF;

  IF v_ok >= o.min_units AND v_reason IS NULL THEN
    -- clock_timestamp(), nie now(): now() to początek transakcji, a ta mogła czekać na blokadę konta i nie widziałaby okresu dopisanego w tym czasie.
    SELECT COALESCE(bool_or(g.ends_at IS NULL), false), max(g.ends_at) INTO v_lifetime, v_until FROM app_private.entitlement_grants g
      WHERE g.auth_user_id = v_user AND g.revoked_at IS NULL AND g.starts_at <= clock_timestamp() AND (g.ends_at IS NULL OR g.ends_at > now());
    IF v_lifetime THEN v_reason := 'already_lifetime';
    ELSE
      v_end := CASE WHEN o.period_days IS NULL THEN NULL ELSE greatest(now(), COALESCE(v_until, now())) + make_interval(days => o.period_days) END;
      INSERT INTO app_private.entitlement_grants (auth_user_id, source, source_ref, starts_at, ends_at, reason)
        VALUES (v_user, 'order', 'crypto:' || o.id, now(), v_end, 'Zakup Premium: ' || o.plan_code) RETURNING id INTO v_grant;
      INSERT INTO app_private.entitlement_audit (auth_user_id, action, grant_id, after_state, reason)
        VALUES (v_user, 'granted', v_grant, jsonb_build_object('ends_at', v_end, 'order_id', o.id), 'crypto order');
      PERFORM 1 FROM app_private.recompute_entitlement(v_user);
      UPDATE billing.orders SET status = 'paid', paid_at = now(), grant_id = v_grant, received_units = v_ok, late = (v_last > o.expires_at),
        review_reason = CASE WHEN v_wrong THEN 'wrong_asset' WHEN v_ok >= v_over THEN 'overpaid' END WHERE id = o.id;
      INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'paid', jsonb_build_object('grant_id', v_grant, 'ends_at', v_end, 'received_units', v_ok::text, 'late', v_last > o.expires_at));
      -- Nagroda za polecenie jest dodatkiem: jej błąd nie może zatrzymać opłaconego Premium.
      IF to_regprocedure('app_private.referral_reward(uuid,text,integer)') IS NOT NULL THEN
        BEGIN
          PERFORM 1 FROM app_private.referral_reward(v_user, 'crypto:' || o.id, o.referral_months);
        EXCEPTION WHEN OTHERS THEN
          INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'referral_reward_failed', jsonb_build_object('error', SQLERRM));
        END;
      END IF;
      RETURN 'paid';
    END IF;
  END IF;

  IF v_reason IS NOT NULL AND v_all = 0 AND NOT v_wrong THEN v_reason := NULL; END IF; -- bez pieniędzy nie ma czego sprawdzać
  v_status := CASE
    WHEN v_reason IS NOT NULL THEN 'manual_review'
    WHEN v_all >= o.min_units THEN 'confirming'
    WHEN v_wrong THEN 'manual_review'
    WHEN v_all > 0 THEN 'partially_paid'
    WHEN o.expires_at <= now() THEN 'expired'
    ELSE 'pending' END;
  v_reason := COALESCE(v_reason, CASE WHEN v_wrong THEN 'wrong_asset' WHEN v_status = 'partially_paid' AND o.expires_at <= now() THEN 'underpaid' END);
  IF (v_status, v_ok) IS DISTINCT FROM (o.status, o.received_units) OR v_reason IS DISTINCT FROM o.review_reason THEN
    UPDATE billing.orders SET status = v_status, received_units = v_ok, review_reason = v_reason WHERE id = o.id;
    INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'status', jsonb_build_object('from', o.status, 'to', v_status, 'received_units', v_ok::text, 'review', v_reason));
  END IF;
  RETURN v_status;
END $$;

-- Dla harmonogramu: przelicza zamówienia po terminie oraz te z transferami, których rozliczenie mogło się urwać.
CREATE OR REPLACE FUNCTION billing.settle_due(p_limit int DEFAULT 200)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN SELECT o.id FROM billing.orders o
    WHERE (o.status = 'pending' AND o.expires_at <= now())
       OR (o.status = 'partially_paid' AND o.expires_at <= now() AND o.review_reason IS NULL)
       OR o.received_units <> (SELECT COALESCE(sum(t.amount_units), 0) FROM billing.transfers t WHERE t.order_id = o.id AND t.status = 'confirmed' AND t.kind = 'match')
    ORDER BY o.created_at LIMIT least(greatest(p_limit, 1), 1000)
  LOOP
    PERFORM billing.settle_order(r.id); n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Użytkownik widzi tylko swoje zamówienia.
CREATE OR REPLACE FUNCTION billing.user_orders(p_user uuid, p_order uuid DEFAULT NULL)
RETURNS TABLE(id uuid, plan text, asset text, symbol text, network text, chain_id bigint, contract text, decimals int, amount_units text, received_units text,
  address text, address_index bigint, status text, review_reason text, created_at timestamptz, expires_at timestamptz, paid_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
  SELECT o.id, o.plan_code, o.asset_id, a.symbol, a.network, a.chain_id, a.contract, a.decimals, o.amount_units::text, o.received_units::text,
         o.address, o.address_index, CASE WHEN o.status = 'pending' AND o.expires_at <= now() THEN 'expired' ELSE o.status END, o.review_reason, o.created_at, o.expires_at, o.paid_at
  FROM billing.orders o JOIN billing.assets a ON a.id = o.asset_id
  WHERE o.auth_user_id = p_user AND (p_order IS NULL OR o.id = p_order) ORDER BY o.created_at DESC LIMIT 20
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA billing FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA billing FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA billing FROM PUBLIC;
GRANT USAGE ON SCHEMA billing TO predyktor_user_api, predyktor_admin_api, predyktor_billing_monitor, predyktor_billing_settler;
-- User API: cennik i własne zamówienia. Bez zapisu transferów i bez rozliczania.
GRANT SELECT ON billing.plans, billing.assets TO predyktor_user_api;
GRANT EXECUTE ON FUNCTION billing.prepare_order(uuid, text, text), billing.create_order(uuid, text, text, bigint, text), billing.user_orders(uuid, uuid) TO predyktor_user_api;
-- Panel: podgląd wszystkiego.
GRANT SELECT ON ALL TABLES IN SCHEMA billing TO predyktor_admin_api;
-- Monitor sieci: zapisuje transfery, nie nadaje Premium.
GRANT SELECT ON billing.assets, billing.orders, billing.transfers TO predyktor_billing_monitor;
GRANT EXECUTE ON FUNCTION billing.record_transfer(bigint, text, int, text, text, text, numeric, bigint, timestamptz, boolean), billing.mark_reorged(bigint, text, int) TO predyktor_billing_monitor;
-- Rozliczenie: zamienia zapisane transfery w Premium, ale samo transferów nie dopisze.
GRANT EXECUTE ON FUNCTION billing.settle_order(uuid), billing.settle_due(int) TO predyktor_billing_settler;
COMMIT;
