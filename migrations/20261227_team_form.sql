-- Statystyki drużyn piłkarskich i hokejowych do szczegółów typu (właściciel, 27.12.2026).
-- Liczy je standings/team_form.py ze źródeł, które wolno pokazywać: football-data.co.uk i MoneyPuck (za zgodą). Typ zamraża je przy publikacji.
CREATE TABLE IF NOT EXISTS public.team_form (
  sport text NOT NULL CHECK (sport IN ('football','nhl')), key text NOT NULL CHECK (length(key) BETWEEN 1 AND 80), name text NOT NULL,
  last_game date NOT NULL, stats jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (sport, key)
);
ALTER TABLE public.team_form ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.team_form FROM PUBLIC;
GRANT SELECT ON public.team_form TO predyktor_pipeline, predyktor_admin_api;
GRANT INSERT, UPDATE ON public.team_form TO predyktor_pipeline;
DROP POLICY IF EXISTS readers ON public.team_form;
CREATE POLICY readers ON public.team_form FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true);
DROP POLICY IF EXISTS pipeline_write ON public.team_form;
CREATE POLICY pipeline_write ON public.team_form FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true);
