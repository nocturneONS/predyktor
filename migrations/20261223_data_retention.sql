-- 23.12.2026, 10:52 (zgoda właściciela): przenoszenie starszych danych z Neon do prywatnego R2.
--  * nieużywane rynki tenisowe: 14 pełnych dni po dniu meczu (archive/unused-markets/),
--  * pośrednie zmiany kursów piłkarskich: 90 dni po meczu (archive/football-odds-history/); kurs otwarcia i ostatni zostają w football_odds,
--  * logi techniczne (settlement_checks, zakończone prediction_runs): 90 dni, bez archiwum.
-- Usuwanie wymaga podania liczby wierszy odczytanych z zapisanego pliku; niezgodność = błąd i nic nie znika.
-- Używane rynki to te same cztery, które czyta katalog kursów. Mecze, wyniki, prognozy, typy i konta nie są ruszane.

CREATE TABLE IF NOT EXISTS app_private.retention_log (
  id bigserial PRIMARY KEY, dataset text NOT NULL, day date, archived_rows bigint, deleted_rows bigint NOT NULL, pruned_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION app_private.is_used_tennis_market(p_approved text, p_kind text)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'pg_catalog'
AS $$ SELECT COALESCE(COALESCE(p_approved, p_kind) IN ('match_winner','total_games','total_sets','correct_score'), false) $$;

-- Najstarsze dni, które czekają na przeniesienie.
CREATE OR REPLACE FUNCTION app_private.retention_days(p_dataset text, p_limit int DEFAULT 5)
 RETURNS TABLE(day date) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF p_dataset = 'unused_markets' THEN
    RETURN QUERY SELECT DISTINCT (e.scheduled_at AT TIME ZONE 'UTC')::date AS d FROM tennis_events e
      JOIN tennis_event_provider_ids p ON p.event_id = e.id JOIN tennis_event_markets m ON m.event_provider_id = p.id
      WHERE (e.scheduled_at AT TIME ZONE 'UTC')::date < (now() AT TIME ZONE 'UTC')::date - 14
        AND NOT app_private.is_used_tennis_market(m.approved_market_kind, m.market_kind) ORDER BY d LIMIT p_limit;
  ELSIF p_dataset = 'football_history' THEN
    RETURN QUERY SELECT DISTINCT (f.start_at AT TIME ZONE 'UTC')::date AS d FROM football_matches f
      WHERE (f.start_at AT TIME ZONE 'UTC')::date < (now() AT TIME ZONE 'UTC')::date - 90
        AND EXISTS (SELECT 1 FROM football_odds_history h WHERE h.provider = f.provider AND h.provider_match_id = f.provider_match_id) ORDER BY d LIMIT p_limit;
  ELSE RAISE EXCEPTION 'retention_unknown_dataset: %', p_dataset;
  END IF;
END $$;

-- Pełna treść do archiwum: jeden wiersz na rynek (z kursami, kursem otwarcia i historią) albo na mecz piłkarski.
CREATE OR REPLACE FUNCTION app_private.retention_rows(p_dataset text, p_day date)
 RETURNS TABLE(payload jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF p_dataset = 'unused_markets' THEN
    RETURN QUERY SELECT to_jsonb(m) || jsonb_build_object('provider', p.provider, 'provider_event_id', p.provider_event_id, 'event_id', e.id, 'scheduled_at', e.scheduled_at,
        'outcomes', (SELECT COALESCE(jsonb_agg(to_jsonb(o) - 'market_id' || jsonb_build_object('first_update', to_jsonb(f) - 'outcome_id',
            'history', (SELECT COALESCE(jsonb_agg(jsonb_build_array(h.observed_at, h.odds) ORDER BY h.observed_at, h.id), '[]') FROM tennis_event_odds_history h WHERE h.outcome_id = o.id)) ORDER BY o.id), '[]')
          FROM tennis_event_outcomes o LEFT JOIN tennis_event_odds_first_update f ON f.outcome_id = o.id WHERE o.market_id = m.id))
      FROM tennis_events e JOIN tennis_event_provider_ids p ON p.event_id = e.id JOIN tennis_event_markets m ON m.event_provider_id = p.id
      WHERE (e.scheduled_at AT TIME ZONE 'UTC')::date = p_day AND NOT app_private.is_used_tennis_market(m.approved_market_kind, m.market_kind) ORDER BY m.id;
  ELSIF p_dataset = 'football_history' THEN
    RETURN QUERY SELECT to_jsonb(f) || jsonb_build_object('history', (SELECT jsonb_agg(jsonb_build_array(h.pick, h.observed_at, h.price) ORDER BY h.pick, h.observed_at)
        FROM football_odds_history h WHERE h.provider = f.provider AND h.provider_match_id = f.provider_match_id))
      FROM football_matches f WHERE (f.start_at AT TIME ZONE 'UTC')::date = p_day
        AND EXISTS (SELECT 1 FROM football_odds_history h WHERE h.provider = f.provider AND h.provider_match_id = f.provider_match_id) ORDER BY f.provider, f.provider_match_id;
  ELSE RAISE EXCEPTION 'retention_unknown_dataset: %', p_dataset;
  END IF;
END $$;

-- p_rows: rynki albo mecze w pliku; p_items: kursy albo zmiany kursów w pliku.
CREATE OR REPLACE FUNCTION app_private.retention_prune(p_dataset text, p_day date, p_rows bigint, p_items bigint)
 RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE v_age int; v_ids bigint[]; v_rows bigint; v_items bigint;
BEGIN
  v_age := CASE p_dataset WHEN 'unused_markets' THEN 14 WHEN 'football_history' THEN 90 END;
  IF v_age IS NULL THEN RAISE EXCEPTION 'retention_unknown_dataset: %', p_dataset; END IF;
  IF p_day IS NULL OR p_day >= (now() AT TIME ZONE 'UTC')::date - v_age THEN RAISE EXCEPTION 'retention_day_too_recent: %', p_day; END IF;
  IF p_dataset = 'unused_markets' THEN
    SELECT array_agg(m.id) INTO v_ids FROM tennis_events e JOIN tennis_event_provider_ids p ON p.event_id = e.id JOIN tennis_event_markets m ON m.event_provider_id = p.id
      WHERE (e.scheduled_at AT TIME ZONE 'UTC')::date = p_day AND NOT app_private.is_used_tennis_market(m.approved_market_kind, m.market_kind);
    v_rows := COALESCE(cardinality(v_ids), 0);
    SELECT count(*) INTO v_items FROM tennis_event_outcomes WHERE market_id = ANY(v_ids);
  ELSE
    SELECT count(DISTINCT (h.provider, h.provider_match_id)), count(*) INTO v_rows, v_items FROM football_odds_history h
      JOIN football_matches f USING (provider, provider_match_id) WHERE (f.start_at AT TIME ZONE 'UTC')::date = p_day;
  END IF;
  IF p_rows IS DISTINCT FROM v_rows OR p_items IS DISTINCT FROM v_items THEN
    RAISE EXCEPTION 'retention_archive_mismatch: % %: archive %/%, database %/%', p_dataset, p_day, p_rows, p_items, v_rows, v_items;
  END IF;
  IF p_dataset = 'unused_markets' THEN
    DELETE FROM tennis_event_markets WHERE id = ANY(v_ids);  -- kursy, kurs otwarcia i historia znikają kaskadowo
  ELSE
    DELETE FROM football_odds_history h USING football_matches f
      WHERE f.provider = h.provider AND f.provider_match_id = h.provider_match_id AND (f.start_at AT TIME ZONE 'UTC')::date = p_day;
  END IF;
  INSERT INTO app_private.retention_log(dataset, day, archived_rows, deleted_rows) VALUES (p_dataset, p_day, p_rows, v_items);
  RETURN v_items;
END $$;

CREATE OR REPLACE FUNCTION app_private.retention_prune_logs()
 RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE a bigint; b bigint;
BEGIN
  DELETE FROM settlement_checks WHERE checked_at < now() - interval '90 days'; GET DIAGNOSTICS a = ROW_COUNT;
  DELETE FROM prediction_runs WHERE finished_at < now() - interval '90 days'; GET DIAGNOSTICS b = ROW_COUNT;
  IF a + b > 0 THEN INSERT INTO app_private.retention_log(dataset, deleted_rows) VALUES ('technical_logs', a + b); END IF;
  RETURN a + b;
END $$;

REVOKE ALL ON app_private.retention_log FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.is_used_tennis_market(text, text), app_private.retention_days(text, int), app_private.retention_rows(text, date),
  app_private.retention_prune(text, date, bigint, bigint), app_private.retention_prune_logs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.retention_days(text, int), app_private.retention_rows(text, date),
  app_private.retention_prune(text, date, bigint, bigint), app_private.retention_prune_logs() TO predyktor_snapshot_publisher;
