-- Suche predykcje NBA i NHL (właściciel, 27.12.2026, 14:29): bez wiedzy o kontuzjach i bramkarzach. Liczy us/daily.py (gałąź main).
-- first: pierwsza predykcja meczu; pozostałe pola: ostatnia przed rozpoczęciem. margin: przewaga gospodarza (NHL: w 60 minutach), total: suma z dogrywką.
CREATE TABLE IF NOT EXISTS public.us_predictions (
  sport text NOT NULL CHECK (sport IN ('nba','nhl')), model text NOT NULL, home text NOT NULL CHECK (home ~ '^[A-Z]{3}$'), away text NOT NULL CHECK (away ~ '^[A-Z]{3}$' AND away <> home),
  game_day date NOT NULL, start_at timestamptz NOT NULL, p_home real NOT NULL CHECK (p_home > 0 AND p_home < 1), p_home60 real, p_draw60 real, margin real NOT NULL, total real NOT NULL CHECK (total > 0),
  first jsonb NOT NULL, first_predicted_at timestamptz NOT NULL DEFAULT now(), predicted_at timestamptz NOT NULL DEFAULT now(), home_score smallint, away_score smallint,
  PRIMARY KEY (sport, model, home, away, game_day)
);
ALTER TABLE public.us_predictions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.us_predictions FROM PUBLIC;
GRANT SELECT ON public.us_predictions TO predyktor_pipeline, predyktor_admin_api;
GRANT INSERT, UPDATE ON public.us_predictions TO predyktor_pipeline;
DROP POLICY IF EXISTS readers ON public.us_predictions;
CREATE POLICY readers ON public.us_predictions FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true);
DROP POLICY IF EXISTS pipeline_write ON public.us_predictions;
CREATE POLICY pipeline_write ON public.us_predictions FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true);
