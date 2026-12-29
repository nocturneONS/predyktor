-- ML monitoring pipeline: append-only model/prediction/settlement writes.
-- Preconditions: pipeline roles and provider RLS migration are installed.

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM predyktor_ml_pipeline;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM predyktor_ml_pipeline;
GRANT USAGE ON SCHEMA public TO predyktor_ml_pipeline;

GRANT SELECT ON
  public.predictions,
  public.tennis_events,
  public.tennis_players,
  public.tennis_event_provider_ids,
  public.tennis_player_provider_ids
TO predyktor_ml_pipeline;

-- The insert trigger validates model family/segment against the registry,
-- so SELECT is required in addition to INSERT. No UPDATE is needed.
GRANT SELECT, INSERT ON public.ml_v2_model_registry TO predyktor_ml_pipeline;
GRANT SELECT, INSERT ON public.ml_v2_predictions TO predyktor_ml_pipeline;
GRANT INSERT ON public.ml_v2_prediction_settlements TO predyktor_ml_pipeline;

GRANT USAGE ON SEQUENCE
  public.ml_v2_predictions_id_seq,
  public.ml_v2_prediction_settlements_id_seq
TO predyktor_ml_pipeline;

-- Provider RLS hides these rows unless an explicit pipeline read policy exists.
DROP POLICY IF EXISTS ml_pipeline_event_mapping_read ON public.tennis_event_provider_ids;
CREATE POLICY ml_pipeline_event_mapping_read ON public.tennis_event_provider_ids
  FOR SELECT TO predyktor_ml_pipeline USING (true);

DROP POLICY IF EXISTS ml_pipeline_player_provider_ids_read ON public.tennis_player_provider_ids;
CREATE POLICY ml_pipeline_player_provider_ids_read ON public.tennis_player_provider_ids
  FOR SELECT TO predyktor_ml_pipeline USING (true);
