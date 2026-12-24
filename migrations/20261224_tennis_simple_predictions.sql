-- 24.12.2026, 17:54 (zgoda właściciela na przygotowanie): prosty model tenisa liczony obok obecnych. Tryb próbny: czyta tylko panel admina.
-- Osobna tabela, bo ml_v2_predictions zasila też prognozę widoczną przy typach. Kolejność A/B jak w public.predictions.
CREATE TABLE IF NOT EXISTS public.tennis_simple_predictions (
  prediction_id bigint NOT NULL REFERENCES public.predictions(id) ON DELETE CASCADE,
  model text NOT NULL, p_a real NOT NULL CHECK (p_a > 0 AND p_a < 1), surface text,
  first_predicted_at timestamptz NOT NULL DEFAULT now(), predicted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (prediction_id, model)
);
ALTER TABLE public.tennis_simple_predictions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tennis_simple_predictions FROM PUBLIC;
GRANT SELECT ON public.tennis_simple_predictions TO predyktor_pipeline, predyktor_admin_api;
GRANT INSERT, UPDATE ON public.tennis_simple_predictions TO predyktor_pipeline;
DROP POLICY IF EXISTS readers ON public.tennis_simple_predictions;
CREATE POLICY readers ON public.tennis_simple_predictions FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true);
DROP POLICY IF EXISTS pipeline_insert ON public.tennis_simple_predictions;
CREATE POLICY pipeline_insert ON public.tennis_simple_predictions FOR INSERT TO predyktor_pipeline WITH CHECK (true);
DROP POLICY IF EXISTS pipeline_update ON public.tennis_simple_predictions;
CREATE POLICY pipeline_update ON public.tennis_simple_predictions FOR UPDATE TO predyktor_pipeline USING (true) WITH CHECK (true);
