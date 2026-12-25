-- 25.12.2026: zgody przy zakupie Premium i ręczne sprawdzanie zamówień (decyzja właściciela 25.12, 12:04).
--  * Zamówienia nie da się utworzyć bez zgody na rozpoczęcie dostarczania przed upływem 14 dni i bez wersji regulaminu.
--  * Zapis: zamówienie, konto, data, wersja, język; treść oświadczenia jest w billing.statements i nie da się jej zmienić.
--  * Nowa treść = nowa wersja (INSERT) i active = false dla starej. Nigdy UPDATE treści.
-- Tłumaczenia oświadczenia przygotowało AI; przed sprzedażą musi je sprawdzić prawnik.
-- Regulamin jest wersją roboczą: brakuje danych sprzedawcy i adresu do reklamacji.
BEGIN;
CREATE TABLE IF NOT EXISTS billing.statements (
  kind text NOT NULL CHECK (kind IN ('immediate_delivery', 'terms')),
  version text NOT NULL CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[a-z0-9-]*$'),
  lang text NOT NULL CHECK (lang ~ '^[a-z]{2}$'),
  body text NOT NULL CHECK (length(btrim(body)) > 20),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, version, lang)
);
CREATE UNIQUE INDEX IF NOT EXISTS statements_one_active ON billing.statements (kind, lang) WHERE active;
CREATE TABLE IF NOT EXISTS billing.consents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES billing.orders(id),
  auth_user_id uuid NOT NULL,
  kind text NOT NULL,
  version text NOT NULL,
  lang text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (kind, version, lang) REFERENCES billing.statements (kind, version, lang),
  UNIQUE (order_id, kind, version, lang)
);

CREATE OR REPLACE FUNCTION billing.guard_consents() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $$
BEGIN
  IF TG_OP <> 'UPDATE' OR TG_TABLE_NAME = 'consents' THEN RAISE EXCEPTION 'billing.% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation'; END IF;
  IF (OLD.kind, OLD.version, OLD.lang, OLD.body, OLD.created_at) IS DISTINCT FROM (NEW.kind, NEW.version, NEW.lang, NEW.body, NEW.created_at) THEN
    RAISE EXCEPTION 'statement text is frozen: add a new version' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['statements', 'consents'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS guard_rows ON billing.%I', t);
    EXECUTE format('CREATE TRIGGER guard_rows BEFORE UPDATE OR DELETE ON billing.%I FOR EACH ROW EXECUTE FUNCTION billing.guard_consents()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS guard_truncate ON billing.%I', t);
    EXECUTE format('CREATE TRIGGER guard_truncate BEFORE TRUNCATE ON billing.%I FOR EACH STATEMENT EXECUTE FUNCTION billing.guard_consents()', t);
  END LOOP;
END $$;

INSERT INTO billing.statements (kind, version, lang, body) VALUES
  ('immediate_delivery', '2026-12-25', 'pl', $t$Wyrażam zgodę na rozpoczęcie dostarczania zakupionej treści cyfrowej przed upływem 14 dni i przyjmuję do wiadomości, że z chwilą rozpoczęcia jej dostarczania utracę prawo odstąpienia od umowy.$t$),
  ('immediate_delivery', '2026-12-25', 'en', $t$I agree that delivery of the purchased digital content may begin before the 14 days have passed, and I acknowledge that I will lose my right of withdrawal once delivery begins.$t$),
  ('immediate_delivery', '2026-12-25', 'de', $t$Ich stimme zu, dass mit der Bereitstellung der gekauften digitalen Inhalte vor Ablauf von 14 Tagen begonnen wird, und nehme zur Kenntnis, dass ich mit Beginn der Bereitstellung mein Widerrufsrecht verliere.$t$),
  ('immediate_delivery', '2026-12-25', 'es', $t$Acepto que el suministro del contenido digital comprado comience antes de que pasen 14 días y reconozco que, en cuanto comience, perderé mi derecho de desistimiento.$t$),
  ('immediate_delivery', '2026-12-25', 'fr', $t$J'accepte que la fourniture du contenu numérique acheté commence avant la fin du délai de 14 jours et je reconnais que je perdrai mon droit de rétractation dès le début de cette fourniture.$t$),
  ('immediate_delivery', '2026-12-25', 'it', $t$Accetto che la fornitura del contenuto digitale acquistato inizi prima della scadenza dei 14 giorni e prendo atto che, dal momento in cui inizia, perderò il diritto di recesso.$t$),
  ('immediate_delivery', '2026-12-25', 'pt', $t$Aceito que o fornecimento do conteúdo digital comprado comece antes de decorridos 14 dias e reconheço que, a partir desse momento, perco o direito de livre resolução.$t$),
  ('immediate_delivery', '2026-12-25', 'uk', $t$Я погоджуюся, щоб надання придбаного цифрового контенту почалося до закінчення 14 днів, і беру до відома, що з моменту початку надання втрачу право на відмову від договору.$t$),
  ('terms', '2026-12-25', 'pl', $t$REGULAMIN SERWISU OWLTIPS
Data obowiązywania: do odwołania.
§1. Postanowienia ogólne
    1. Sprzedawcą produktów i usług dostępnych w serwisie jest Owltips (dalej: „Owltips” lub „Sprzedawca”).
    2. Serwis dostępny jest pod adresem: owltips.app
    3. Korzystanie z płatnych usług oznacza akceptację niniejszego regulaminu.
    4. Usługi związane z analizami sportowymi i zakładami sportowymi przeznaczone są wyłącznie dla osób pełnoletnich.
§2. Zakres usług
    1. Owltips oferuje odpłatne treści cyfrowe, w szczególności:
        ◦ Analizy wydarzeń sportowych.
        ◦ Predykcje i typy sportowe.
        ◦ Statystyki i zestawienia sportowe.
        ◦ Modele analityczne i materiały premium.
    2. Szczegółowy zakres zakupionego produktu określany jest w ofercie dostępnej w momencie zakupu.
    3. Owltips nie gwarantuje skuteczności predykcji, osiągnięcia zysku ani wygranej u bukmachera.
    4. Owltips nie jest bukmacherem, nie przyjmuje stawek na zakłady i nie wypłaca wygranych.
    5. Użytkownik samodzielnie podejmuje decyzje dotyczące zawierania zakładów i ponosi odpowiedzialność za swoje działania.
§3. Konto użytkownika
    1. Korzystanie z usług wymagających logowania wymaga utworzenia konta.
    2. Użytkownik zobowiązany jest do ochrony swoich danych logowania.
    3. Zabronione jest udostępnianie konta osobom trzecim, odsprzedaż dostępu oraz kopiowanie lub dalsze rozpowszechnianie płatnych treści.
    4. Owltips może ograniczyć lub zablokować konto w przypadku naruszenia regulaminu lub działania na szkodę serwisu.
§4. Ceny i płatności
    1. Wszystkie produkty oferowane przez Owltips kupowane są jednorazowo.
    2. Zakup nie stanowi subskrypcji i nie wiąże się z automatycznym odnawianiem płatności.
    3. Płatności realizowane są za pomocą kryptowalut USDT i USDC w sieciach blockchain udostępnionych w systemie płatności.
    4. Przed dokonaniem płatności użytkownik otrzymuje informację o wymaganej kwocie, kryptowalucie i właściwej sieci.
    5. Użytkownik zobowiązany jest do przesłania prawidłowej kwoty na wskazany adres.
    6. Dostęp do zakupionego produktu aktywowany jest po otrzymaniu i potwierdzeniu płatności.
    7. Opłaty transakcyjne sieci blockchain ponosi użytkownik.
    8. Transakcje blockchain są co do zasady nieodwracalne. Owltips nie odpowiada za środki przesłane przez użytkownika na niewłaściwy adres lub w niewłaściwej sieci, z zastrzeżeniem obowiązujących przepisów prawa.
§5. Zwroty i odstąpienie od umowy
    1. Zakup produktów Owltips ma charakter jednorazowy.
    2. Produkty stanowią treści cyfrowe dostarczane drogą elektroniczną.
    3. Użytkownik wyraża zgodę na rozpoczęcie dostarczania zakupionej treści cyfrowej przed upływem ustawowego terminu na odstąpienie od umowy oraz przyjmuje do wiadomości, że z chwilą rozpoczęcia dostarczania treści utraci prawo odstąpienia od umowy.
    4. Zgoda, o której mowa powyżej, udzielana jest podczas składania zamówienia za pomocą odrębnego pola wyboru.
    5. Po rozpoczęciu dostarczania treści cyfrowej zgodnie z powyższymi zasadami Owltips nie przyjmuje dobrowolnych zwrotów z powodu zmiany decyzji zakupowej, niezadowolenia z wyników predykcji lub nietrafionych typów sportowych.
    6. Postanowienia dotyczące braku zwrotów nie ograniczają ustawowych praw użytkownika w przypadku niedostarczenia produktu lub jego niezgodności z umową.
    7. Reklamacje można składać pod adresem: [ADRES E-MAIL].
    8. Reklamacja powinna zawierać adres e-mail użytkownika, identyfikator zamówienia oraz opis problemu.
    9. Owltips udziela odpowiedzi na reklamację konsumenta w terminie 14 dni.
§6. Odpowiedzialność
    1. Owltips dokłada starań, aby publikowane analizy, statystyki i predykcje były możliwie aktualne i prawidłowe.
    2. Owltips nie gwarantuje poprawności prognoz sportowych ani osiągnięcia określonych wyników finansowych.
    3. Użytkownik ponosi odpowiedzialność za własne decyzje dotyczące zakładów sportowych.
    4. Owltips nie ponosi odpowiedzialności za straty wynikające z decyzji użytkownika dotyczących zakładów, z zastrzeżeniem odpowiedzialności, której nie można wyłączyć na podstawie obowiązującego prawa.
§7. Dane osobowe
    1. Dane osobowe użytkowników przetwarzane są zgodnie z obowiązującymi przepisami.
    2. Szczegółowe informacje dotyczące przetwarzania danych osobowych i plików cookies znajdują się w Polityce Prywatności Owltips.
§8. Postanowienia końcowe
    1. W sprawach nieuregulowanych niniejszym regulaminem zastosowanie mają właściwe przepisy prawa.
    2. Owltips zastrzega sobie prawo do aktualizacji regulaminu z uzasadnionych przyczyn prawnych, technicznych lub organizacyjnych.
    3. Aktualna wersja regulaminu dostępna jest na stronie Owltips.$t$)
ON CONFLICT DO NOTHING;

-- Zapis zgód dla zamówienia użytkownika. Pierwsza data zostaje; powtórne kliknięcie jej nie zmienia.
CREATE OR REPLACE FUNCTION billing.accept_statements(p_user uuid, p_order uuid, p_consent text, p_terms text, p_lang text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE v_terms_lang text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM billing.orders WHERE id = p_order AND auth_user_id = p_user) THEN RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001'; END IF;
  -- Zgoda musi dotyczyć obowiązującej treści, w języku, który klient widział.
  IF NOT EXISTS (SELECT 1 FROM billing.statements WHERE kind = 'immediate_delivery' AND version = p_consent AND lang = p_lang AND active) THEN RAISE EXCEPTION 'statement_outdated' USING ERRCODE = 'P0001'; END IF;
  SELECT lang INTO v_terms_lang FROM billing.statements WHERE kind = 'terms' AND version = p_terms AND active AND lang IN (p_lang, 'pl') ORDER BY (lang = p_lang) DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'statement_outdated' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO billing.consents (order_id, auth_user_id, kind, version, lang) VALUES
    (p_order, p_user, 'immediate_delivery', p_consent, p_lang), (p_order, p_user, 'terms', p_terms, v_terms_lang) ON CONFLICT DO NOTHING;
END $$;

-- Zamówienie i zgody powstają razem albo wcale. Dawna funkcja bez zgód znika z zasięgu User API.
CREATE OR REPLACE FUNCTION billing.create_order(p_user uuid, p_plan text, p_asset text, p_index bigint, p_address text, p_consent text, p_terms text, p_lang text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE v_id uuid;
BEGIN
  v_id := billing.create_order(p_user, p_plan, p_asset, p_index, p_address);
  PERFORM billing.accept_statements(p_user, v_id, p_consent, p_terms, p_lang);
  RETURN v_id;
END $$;

-- Ręczne sprawdzanie ------------------------------------------------------------------------------------------------
ALTER TABLE billing.orders ADD COLUMN IF NOT EXISTS reviewed_at timestamptz, ADD COLUMN IF NOT EXISTS reviewed_by uuid, ADD COLUMN IF NOT EXISTS review_note text,
  ADD COLUMN IF NOT EXISTS manual_grant boolean NOT NULL DEFAULT false;
-- Nowy powód sprawdzenia otwiera sprawę od nowa.
CREATE OR REPLACE FUNCTION billing.reopen_review() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $$
BEGIN
  IF NEW.review_reason IS DISTINCT FROM OLD.review_reason AND NEW.review_reason IS NOT NULL THEN NEW.reviewed_at := NULL; NEW.reviewed_by := NULL; NEW.review_note := NULL; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS reopen_review ON billing.orders;
CREATE TRIGGER reopen_review BEFORE UPDATE ON billing.orders FOR EACH ROW EXECUTE FUNCTION billing.reopen_review();

-- Jak w 20261225_billing_core.sql, z jedną zmianą: zamówienie zatwierdzone ręcznie mimo niepełnej kwoty nie jest „zniknięciem wpłaty”.
CREATE OR REPLACE FUNCTION billing.settle_order(p_order uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE o billing.orders%ROWTYPE; v_user uuid; v_ok numeric; v_all numeric; v_last timestamptz; v_wrong boolean; v_status text; v_reason text;
  v_lifetime boolean; v_until timestamptz; v_end timestamptz; v_grant bigint;
BEGIN
  -- Kolejność blokad: konto, potem zamówienie. Dwa zamówienia jednej osoby rozliczają się po kolei i nie nadpisują końca Premium.
  SELECT auth_user_id INTO v_user FROM billing.orders WHERE id = p_order;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found' USING ERRCODE = 'no_data_found'; END IF;
  PERFORM 1 FROM app_private.user_profiles WHERE auth_user_id = v_user FOR UPDATE;
  IF NOT FOUND THEN v_reason := 'account_deleted'; END IF;
  SELECT * INTO o FROM billing.orders WHERE id = p_order FOR UPDATE;

  SELECT COALESCE(sum(amount_units) FILTER (WHERE status = 'confirmed' AND kind = 'match'), 0),
         COALESCE(sum(amount_units) FILTER (WHERE status <> 'reorged' AND kind = 'match'), 0),
         max(block_time) FILTER (WHERE status = 'confirmed' AND kind = 'match'),
         COALESCE(bool_or(kind = 'wrong_asset' AND status <> 'reorged'), false)
    INTO v_ok, v_all, v_last, v_wrong FROM billing.transfers WHERE order_id = o.id;

  IF o.status = 'paid' THEN
    -- Premium nie cofa się samo: sprawdza człowiek.
    v_reason := CASE WHEN v_ok < o.min_units AND NOT o.manual_grant THEN 'reorg_after_paid' WHEN v_wrong THEN 'wrong_asset' WHEN v_ok > o.amount_units THEN 'overpaid' END;
    IF v_ok <> o.received_units OR v_reason IS DISTINCT FROM o.review_reason THEN
      UPDATE billing.orders SET received_units = v_ok, review_reason = v_reason WHERE id = o.id;
      INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'paid_order_changed', jsonb_build_object('received_units', v_ok::text, 'review', v_reason));
    END IF;
    RETURN 'paid';
  END IF;

  IF v_ok >= o.min_units AND v_reason IS NULL THEN
    SELECT COALESCE(bool_or(g.ends_at IS NULL), false), max(g.ends_at) INTO v_lifetime, v_until FROM app_private.entitlement_grants g
      WHERE g.auth_user_id = v_user AND g.revoked_at IS NULL AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now());
    IF v_lifetime THEN v_reason := 'already_lifetime';
    ELSE
      v_end := CASE WHEN o.period_days IS NULL THEN NULL ELSE greatest(now(), COALESCE(v_until, now())) + make_interval(days => o.period_days) END;
      INSERT INTO app_private.entitlement_grants (auth_user_id, source, source_ref, starts_at, ends_at, reason)
        VALUES (v_user, 'order', 'crypto:' || o.id, now(), v_end, 'Zakup Premium: ' || o.plan_code) RETURNING id INTO v_grant;
      INSERT INTO app_private.entitlement_audit (auth_user_id, action, grant_id, after_state, reason)
        VALUES (v_user, 'granted', v_grant, jsonb_build_object('ends_at', v_end, 'order_id', o.id), 'crypto order');
      PERFORM 1 FROM app_private.recompute_entitlement(v_user);
      UPDATE billing.orders SET status = 'paid', paid_at = now(), grant_id = v_grant, received_units = v_ok, late = (v_last > o.expires_at),
        review_reason = CASE WHEN v_wrong THEN 'wrong_asset' WHEN v_ok > o.amount_units THEN 'overpaid' END WHERE id = o.id;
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

-- grant = nadaj Premium mimo problemu (tylko gdy jakieś pieniądze dotarły); close = sprawdzone, bez zmiany dostępu.
CREATE OR REPLACE FUNCTION billing.admin_resolve(p_order uuid, p_action text, p_note text, p_actor uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $$
DECLARE o billing.orders%ROWTYPE; v_user uuid; v_lifetime boolean; v_until timestamptz; v_end timestamptz; v_grant bigint;
BEGIN
  IF p_note IS NULL OR length(btrim(p_note)) = 0 THEN RAISE EXCEPTION 'note_required' USING ERRCODE = 'P0001'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('grant', 'close') THEN RAISE EXCEPTION 'action_invalid' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM app_private.user_profiles WHERE auth_user_id = p_actor AND role = 'admin') THEN RAISE EXCEPTION 'admin_required' USING ERRCODE = 'P0001'; END IF;
  SELECT auth_user_id INTO v_user FROM billing.orders WHERE id = p_order;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001'; END IF;
  PERFORM 1 FROM app_private.user_profiles WHERE auth_user_id = v_user FOR UPDATE; -- ta sama kolejność blokad co w settle_order
  IF NOT FOUND AND p_action = 'grant' THEN RAISE EXCEPTION 'user_not_found' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO o FROM billing.orders WHERE id = p_order FOR UPDATE;
  IF p_action = 'grant' THEN
    IF o.status = 'paid' THEN RAISE EXCEPTION 'already_paid' USING ERRCODE = 'P0001'; END IF;
    IF NOT EXISTS (SELECT 1 FROM billing.transfers WHERE order_id = o.id AND status = 'confirmed') THEN RAISE EXCEPTION 'no_confirmed_payment' USING ERRCODE = 'P0001'; END IF;
    SELECT COALESCE(bool_or(g.ends_at IS NULL), false), max(g.ends_at) INTO v_lifetime, v_until FROM app_private.entitlement_grants g
      WHERE g.auth_user_id = v_user AND g.revoked_at IS NULL AND g.starts_at <= now() AND (g.ends_at IS NULL OR g.ends_at > now());
    IF v_lifetime THEN RAISE EXCEPTION 'already_lifetime' USING ERRCODE = 'P0001'; END IF;
    v_end := CASE WHEN o.period_days IS NULL THEN NULL ELSE greatest(now(), COALESCE(v_until, now())) + make_interval(days => o.period_days) END;
    INSERT INTO app_private.entitlement_grants (auth_user_id, source, source_ref, starts_at, ends_at, reason, created_by)
      VALUES (v_user, 'order', 'crypto:' || o.id, now(), v_end, 'Zakup Premium (ręcznie): ' || o.plan_code, p_actor) RETURNING id INTO v_grant;
    INSERT INTO app_private.entitlement_audit (auth_user_id, action, grant_id, after_state, reason, actor_user_id)
      VALUES (v_user, 'granted', v_grant, jsonb_build_object('ends_at', v_end, 'order_id', o.id), left(btrim(p_note), 500), p_actor);
    PERFORM 1 FROM app_private.recompute_entitlement(v_user);
    UPDATE billing.orders SET status = 'paid', paid_at = now(), grant_id = v_grant, manual_grant = true WHERE id = o.id;
  END IF;
  UPDATE billing.orders SET reviewed_at = now(), reviewed_by = p_actor, review_note = left(btrim(p_note), 500) WHERE id = o.id;
  INSERT INTO billing.events (order_id, type, data) VALUES (o.id, 'admin_' || p_action, jsonb_build_object('actor', p_actor, 'note', left(btrim(p_note), 500), 'grant_id', v_grant));
  RETURN CASE WHEN p_action = 'grant' THEN 'paid' ELSE o.status END;
END $$;

REVOKE ALL ON billing.statements, billing.consents FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA billing FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  -- Role *_test istnieją tylko na stagingu.
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('predyktor_user_api', 'predyktor_user_api_test') LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION billing.create_order(uuid, text, text, bigint, text) FROM %I', r);
    EXECUTE format('GRANT SELECT ON billing.statements TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION billing.create_order(uuid, text, text, bigint, text, text, text, text), billing.accept_statements(uuid, uuid, text, text, text) TO %I', r);
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('predyktor_admin_api', 'predyktor_admin_test') LOOP
    EXECUTE format('GRANT SELECT ON billing.statements, billing.consents TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION billing.admin_resolve(uuid, text, text, uuid) TO %I', r);
  END LOOP;
END $$;
COMMIT;
