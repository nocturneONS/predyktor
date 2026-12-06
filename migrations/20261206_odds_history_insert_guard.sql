-- Guard the one-opening-snapshot rule for older provider Workers that may
-- still issue plain INSERT statements. Current prices are stored separately.
CREATE OR REPLACE FUNCTION public.keep_first_odds_history_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  already_recorded boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME || ':' || NEW.outcome_id::text, 0)
  );
  EXECUTE format(
    'SELECT EXISTS (SELECT 1 FROM %I.%I WHERE outcome_id = $1)',
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO already_recorded USING NEW.outcome_id;
  IF already_recorded THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tennis_event_odds_history_keep_first ON public.tennis_event_odds_history;
CREATE TRIGGER tennis_event_odds_history_keep_first
  BEFORE INSERT ON public.tennis_event_odds_history
  FOR EACH ROW EXECUTE FUNCTION public.keep_first_odds_history_snapshot();

DROP TRIGGER IF EXISTS betfan_catalog_odds_history_keep_first ON public.betfan_catalog_odds_history;
CREATE TRIGGER betfan_catalog_odds_history_keep_first
  BEFORE INSERT ON public.betfan_catalog_odds_history
  FOR EACH ROW EXECUTE FUNCTION public.keep_first_odds_history_snapshot();
