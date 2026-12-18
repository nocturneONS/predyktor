-- Etap 7 (zgoda właściciela 18.12.2026, 19:45): retencja historii zmian kursów.
-- Zasada: w Neon zostaje 30 dni historii dla meczów zakończonych; starsze wiersze są usuwane
-- tylko dla dni, których archiwum w prywatnym R2 (archive/odds-history/YYYY/YYYY-MM-DD.jsonl.gz)
-- ma co najmniej tyle wierszy, ile jest w bazie. Kurs otwarcia (pierwsza obserwacja) i ostatni
-- kurs (zamknięcia) każdej selekcji zostają zawsze. Nie dotyczy tennis_event_odds_first_update,
-- predykcji, rozliczeń ani migawek opublikowanych typów.
-- Rollback: DROP FUNCTION app_private.prune_odds_history_day(date, bigint, interval);
--           DROP TABLE app_private.odds_history_prune_log; (usuniętych wierszy nie przywraca —
--           źródłem jest archiwum R2).

CREATE SCHEMA IF NOT EXISTS app_private;

CREATE TABLE IF NOT EXISTS app_private.odds_history_prune_log (
  id bigserial PRIMARY KEY,
  day date NOT NULL,
  archived_rows bigint NOT NULL,
  db_rows_before bigint NOT NULL,
  deleted_rows bigint NOT NULL,
  min_event_age interval NOT NULL,
  pruned_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION app_private.prune_odds_history_day(
  p_day date,
  p_archived_rows bigint,
  p_min_event_age interval DEFAULT interval '30 days'
) RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_from timestamptz := (p_day::timestamp AT TIME ZONE 'UTC');
  v_to timestamptz := ((p_day + 1)::timestamp AT TIME ZONE 'UTC');
  v_count bigint;
  v_deleted bigint;
BEGIN
  IF p_min_event_age < interval '30 days' THEN
    RAISE EXCEPTION 'retention_min_age_too_short: %', p_min_event_age;
  END IF;
  IF v_to > now() - p_min_event_age THEN
    RAISE EXCEPTION 'retention_day_too_recent: %', p_day;
  END IF;
  IF p_archived_rows IS NULL OR p_archived_rows < 0 THEN
    RAISE EXCEPTION 'retention_archive_rows_missing';
  END IF;

  SELECT count(*) INTO v_count
    FROM tennis_event_odds_history
   WHERE observed_at >= v_from AND observed_at < v_to;

  IF v_count > p_archived_rows THEN
    RAISE EXCEPTION 'retention_archive_incomplete: day % has % rows in Neon, archive has %', p_day, v_count, p_archived_rows;
  END IF;

  WITH bounds AS (
    SELECT outcome_id,
           (array_agg(id ORDER BY observed_at ASC, id ASC))[1] AS first_id,
           (array_agg(id ORDER BY observed_at DESC, id DESC))[1] AS last_id
      FROM tennis_event_odds_history
     WHERE outcome_id IN (SELECT DISTINCT outcome_id FROM tennis_event_odds_history WHERE observed_at >= v_from AND observed_at < v_to)
     GROUP BY outcome_id
  ), candidates AS (
    SELECT h.id
      FROM tennis_event_odds_history h
      JOIN bounds b ON b.outcome_id = h.outcome_id
      JOIN tennis_event_outcomes o ON o.id = h.outcome_id
      JOIN tennis_event_markets m ON m.id = o.market_id
      JOIN tennis_event_provider_ids p ON p.id = m.event_provider_id
      JOIN tennis_events e ON e.id = p.event_id
     WHERE h.observed_at >= v_from AND h.observed_at < v_to
       AND e.scheduled_at < now() - p_min_event_age
       AND h.id <> b.first_id
       AND h.id <> b.last_id
  )
  DELETE FROM tennis_event_odds_history h USING candidates c WHERE h.id = c.id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  INSERT INTO app_private.odds_history_prune_log(day, archived_rows, db_rows_before, deleted_rows, min_event_age)
  VALUES (p_day, p_archived_rows, v_count, v_deleted, p_min_event_age);
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION app_private.prune_odds_history_day(date, bigint, interval) FROM PUBLIC;
GRANT USAGE ON SCHEMA app_private TO predyktor_snapshot_publisher;
GRANT EXECUTE ON FUNCTION app_private.prune_odds_history_day(date, bigint, interval) TO predyktor_snapshot_publisher;
