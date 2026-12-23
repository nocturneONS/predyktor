-- 23.12.2026: wyniki NBA i NHL (API-Sports) do rozliczania i modeli. Nowa tabela, nic istniejącego się nie zmienia.
CREATE TABLE IF NOT EXISTS public.us_results (
  league text NOT NULL CHECK (league IN ('nba','nhl')), source_match_id text NOT NULL, start_at timestamptz NOT NULL,
  home text NOT NULL CHECK (home ~ '^[A-Z]{3}$'), away text NOT NULL CHECK (away ~ '^[A-Z]{3}$' AND away <> home),
  hs smallint NOT NULL CHECK (hs >= 0), "as" smallint NOT NULL CHECK ("as" >= 0 AND "as" <> hs),
  h60 smallint, a60 smallint, finish text NOT NULL CHECK (finish IN ('FT','AOT','AP')), fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league, source_match_id), CHECK ((h60 IS NULL) = (a60 IS NULL))
);
CREATE INDEX IF NOT EXISTS us_results_match ON public.us_results (league, home, away, start_at);
ALTER TABLE public.us_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.us_results FROM PUBLIC;
GRANT SELECT ON public.us_results TO predyktor_pipeline, predyktor_admin_api;
GRANT INSERT, UPDATE ON public.us_results TO predyktor_pipeline;
DROP POLICY IF EXISTS readers ON public.us_results;
CREATE POLICY readers ON public.us_results FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true);
DROP POLICY IF EXISTS pipeline_write ON public.us_results;
CREATE POLICY pipeline_write ON public.us_results FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true);
