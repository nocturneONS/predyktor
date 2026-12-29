-- Silniki predykcji: hokej, NFL, Counter-Strike, Formuła 1 (właściciel, 29.12.2026, 21:45). Liczą us/daily.py, cs2/model.py i f1/model.py (gałąź main).
-- Zasady propozycji: model min. 5 pp powyżej kursów, min. 3 bukmacherów, kurs 1,50-3,50, jeden typ na mecz, publikuje tylko admin.
ALTER TABLE public.us_predictions DROP CONSTRAINT IF EXISTS us_predictions_sport_check, DROP CONSTRAINT IF EXISTS us_predictions_home_check, DROP CONSTRAINT IF EXISTS us_predictions_away_check, DROP CONSTRAINT IF EXISTS us_predictions_check;
ALTER TABLE public.us_predictions ADD CONSTRAINT us_predictions_sport_check CHECK (sport IN ('nba','nhl','nfl')), ADD CONSTRAINT us_predictions_home_check CHECK (home ~ '^[A-Z]{2,3}$'), ADD CONSTRAINT us_predictions_away_check CHECK (away ~ '^[A-Z]{2,3}$' AND away <> home);

CREATE TABLE IF NOT EXISTS public.cs2_predictions (
  match_id bigint NOT NULL REFERENCES public.cs2_matches(id) ON DELETE CASCADE, model text NOT NULL, start_at timestamptz NOT NULL,
  p_home real NOT NULL CHECK (p_home > 0 AND p_home < 1), games_home int NOT NULL, games_away int NOT NULL,
  first jsonb NOT NULL, first_predicted_at timestamptz NOT NULL DEFAULT now(), predicted_at timestamptz NOT NULL DEFAULT now(), home_won boolean, PRIMARY KEY (match_id, model)
);
CREATE TABLE IF NOT EXISTS public.f1_predictions (
  season smallint NOT NULL, race text NOT NULL, model text NOT NULL, market text NOT NULL CHECK (market IN ('podium','top6','top10','duel')),
  runner text NOT NULL CHECK (runner ~ '^[a-z-]{3,40}(>[a-z-]{3,40})?$'), p real NOT NULL CHECK (p > 0 AND p < 1), start_at timestamptz NOT NULL, predicted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season, race, model, market, runner), FOREIGN KEY (season, race) REFERENCES public.f1_races
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['cs2_predictions','f1_predictions'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', t); EXECUTE format('GRANT INSERT, UPDATE ON public.%I TO predyktor_pipeline', t);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', t); EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', t);
    EXECUTE format('DROP POLICY IF EXISTS pipeline_write ON public.%I', t); EXECUTE format('CREATE POLICY pipeline_write ON public.%I FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- Włącznik propozycji dla dyscypliny. Brak wiersza = wyłączone: najpierw właściciel ogląda wynik modelu.
CREATE TABLE IF NOT EXISTS app_private.model_switches (sport text PRIMARY KEY CHECK (sport IN ('nhl','nfl','cs2','f1')), enabled boolean NOT NULL DEFAULT false, changed_by uuid, changed_at timestamptz NOT NULL DEFAULT now());

-- Próba na żywo: pierwszy zakład w meczu, który spełnił zasady, z kursem z tej chwili. Zapisywany także przy wyłączonych propozycjach; nie jest typem i nie wchodzi do statystyk typów.
CREATE TABLE IF NOT EXISTS app_private.model_trials (
  sport text NOT NULL CHECK (sport IN ('nhl','nfl','cs2','f1')), match_key text NOT NULL, league text NOT NULL, home text NOT NULL, away text NOT NULL, home_key text NOT NULL, away_key text NOT NULL, start_at timestamptz NOT NULL,
  market_key text NOT NULL, selection_key text NOT NULL, label text NOT NULL, model text NOT NULL, p_model real NOT NULL CHECK (p_model > 0 AND p_model < 1), p_market real NOT NULL CHECK (p_market > 0 AND p_market < 1),
  odds numeric NOT NULL CHECK (odds > 1), odds_source text NOT NULL, books smallint NOT NULL CHECK (books >= 3), first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_market real NOT NULL, last_seen_at timestamptz NOT NULL DEFAULT now(), result text CHECK (result IN ('won','lost','void')), settled_at timestamptz,
  PRIMARY KEY (sport, match_key)
);
CREATE INDEX IF NOT EXISTS model_trials_open ON app_private.model_trials (start_at) WHERE result IS NULL;
REVOKE ALL ON app_private.model_switches, app_private.model_trials FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON app_private.model_switches, app_private.model_trials TO predyktor_admin_api;

CREATE OR REPLACE FUNCTION app_private.settle_model_trials() RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE n integer;
BEGIN
  WITH r AS (
    SELECT t.sport, t.match_key, CASE t.sport
      WHEN 'cs2' THEN (SELECT CASE WHEN m.status = 'canceled' THEN jsonb_build_object('status', 'cancelled') WHEN m.status <> 'finished' THEN NULL WHEN m.forfeit THEN jsonb_build_object('status', 'walkover')
          -- Kolejność drużyn mogła się od zapisu zmienić.
          WHEN m.home_id::text = t.home_key AND m.away_id::text = t.away_key THEN jsonb_build_object('status', 'final', 'home', m.home_maps, 'away', m.away_maps)
          WHEN m.home_id::text = t.away_key AND m.away_id::text = t.home_key THEN jsonb_build_object('status', 'final', 'home', m.away_maps, 'away', m.home_maps) END
        FROM public.cs2_matches m WHERE m.id::text = t.match_key)
      WHEN 'f1' THEN (SELECT jsonb_build_object('status', 'final') || f.result FROM public.f1_races f WHERE f.season || '|' || f.race = t.match_key AND f.result IS NOT NULL)
      ELSE (SELECT jsonb_build_object('status', 'final', 'home', u.hs, 'away', u."as") FROM public.us_results u WHERE u.league = t.sport AND u.home = t.home_key AND u.away = t.away_key
          AND u.start_at BETWEEN t.start_at - interval '12 hours' AND t.start_at + interval '12 hours' ORDER BY abs(extract(epoch FROM u.start_at - t.start_at)) LIMIT 1) END AS res
    FROM app_private.model_trials t WHERE t.result IS NULL AND t.start_at < now()
  )
  UPDATE app_private.model_trials t SET result = o.result, settled_at = now()
  FROM r CROSS JOIN LATERAL app_private.sport_tip_outcome((SELECT x.market_key FROM app_private.model_trials x WHERE x.sport = r.sport AND x.match_key = r.match_key), (SELECT x.selection_key FROM app_private.model_trials x WHERE x.sport = r.sport AND x.match_key = r.match_key), NULL, r.res) o
  WHERE t.sport = r.sport AND t.match_key = r.match_key AND r.res IS NOT NULL AND o.result IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $function$;
REVOKE ALL ON FUNCTION app_private.settle_model_trials() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.settle_model_trials() TO predyktor_admin_api;
