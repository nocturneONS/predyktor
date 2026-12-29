-- 23.12.2026, 11:04 (zgoda właściciela): prognozy modelu piłkarskiego i sygnały kursowe. Tryb próbny: czyta tylko panel admina.
CREATE TABLE IF NOT EXISTS public.football_predictions (
  provider text NOT NULL, provider_match_id text NOT NULL, model text NOT NULL,
  home_team text NOT NULL, away_team text NOT NULL,
  p_home real NOT NULL, p_away real NOT NULL, p_over25 real NOT NULL, p_under25 real NOT NULL, p_btts_yes real NOT NULL, p_btts_no real NOT NULL,
  first_predicted_at timestamptz NOT NULL DEFAULT now(), predicted_at timestamptz NOT NULL DEFAULT now(),
  hg smallint, ag smallint, settled_at timestamptz,
  PRIMARY KEY (provider, provider_match_id, model),
  FOREIGN KEY (provider, provider_match_id) REFERENCES public.football_matches ON DELETE CASCADE,
  CHECK ((hg IS NULL) = (ag IS NULL))
);
-- Sygnał zapamiętujemy z kursem z chwili wykrycia; remis nigdy nie jest sygnałem (decyzja właściciela).
CREATE TABLE IF NOT EXISTS public.football_signals (
  provider text NOT NULL, provider_match_id text NOT NULL, model text NOT NULL,
  type text NOT NULL CHECK (type IN ('market_against_model','odds_drop')),
  pick text NOT NULL CHECK (pick IN ('home','away','over25','under25','btts_yes','btts_no')),
  price numeric(8,3) NOT NULL CHECK (price > 1), detail jsonb NOT NULL DEFAULT '{}', first_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_match_id, model, type, pick),
  FOREIGN KEY (provider, provider_match_id, model) REFERENCES public.football_predictions ON DELETE CASCADE
);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['football_predictions','football_signals'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', t);
    EXECUTE format('GRANT INSERT ON public.%I TO predyktor_pipeline', t);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', t);
    EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', t);
    EXECUTE format('DROP POLICY IF EXISTS pipeline_insert ON public.%I', t);
    EXECUTE format('CREATE POLICY pipeline_insert ON public.%I FOR INSERT TO predyktor_pipeline WITH CHECK (true)', t);
  END LOOP;
END $$;
GRANT UPDATE ON public.football_predictions TO predyktor_pipeline;
DROP POLICY IF EXISTS pipeline_update ON public.football_predictions;
CREATE POLICY pipeline_update ON public.football_predictions FOR UPDATE TO predyktor_pipeline USING (true) WITH CHECK (true);
