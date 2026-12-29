-- Least-privilege access for the current main prediction/results pipeline.
-- Preconditions: predyktor_results_pipeline exists (pipeline_role_principals.sql).
-- This role does not receive table-wide DELETE. Expired predictions are removed
-- only through the guarded cleanup function below.

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM predyktor_results_pipeline;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM predyktor_results_pipeline;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM predyktor_results_pipeline;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM predyktor_results_pipeline;

GRANT USAGE ON SCHEMA public, app_private TO predyktor_results_pipeline;

-- Read-only canonical event, player, provider and odds data used by generation,
-- identity resolution, strategy processing and match-intelligence export.
GRANT SELECT ON
  public.tennis_events,
  public.tennis_players,
  public.tennis_event_provider_ids,
  public.tennis_player_provider_ids,
  public.tennis_player_aliases,
  public.tennis_event_markets,
  public.tennis_event_outcomes,
  public.tennis_event_odds_first_update,
  public.tennis_event_odds_history,
  public.predictions
TO predyktor_results_pipeline;

-- Prediction creation: only the source/model columns written by neon_events.py.
GRANT INSERT (
  provider, provider_match_id, tour, competition_level, league, tourney_name,
  kickoff_utc, player_a, player_b, player_a_id, player_b_id, surface, round,
  best_of, odds_a, odds_b, model_probability_a, model_probability_b,
  market_probability_a, market_probability_b, edge_a, edge_b,
  model_favorite_side, market_favorite_side, market_analysis, features, source_payload
) ON public.predictions TO predyktor_results_pipeline;

-- Settlement may change result/settlement fields only, never model probabilities
-- or the original fixture identity.
GRANT UPDATE (
  status, match_date, winner_name, winner_side, score_raw, set_score_a, set_score_b,
  result_type, model_correct, market_correct, model_market_relation,
  settlement_attempts, settlement_reason, last_checked_at, settled_at,
  source_payload, updated_at
) ON public.predictions TO predyktor_results_pipeline;

GRANT SELECT (canonical_event_id) ON public.prediction_event_locks TO predyktor_results_pipeline;
GRANT INSERT (
  canonical_event_id, odds_bookmaker, first_odds_market_id, outcome_id_a, outcome_id_b,
  first_odds_a, first_odds_b, first_odds_observed_at
) ON public.prediction_event_locks TO predyktor_results_pipeline;
GRANT UPDATE (prediction_id) ON public.prediction_event_locks TO predyktor_results_pipeline;

GRANT SELECT (id) ON public.prediction_runs TO predyktor_results_pipeline;
GRANT INSERT (status) ON public.prediction_runs TO predyktor_results_pipeline;
GRANT UPDATE (status, finished_at, metrics, error) ON public.prediction_runs TO predyktor_results_pipeline;

GRANT SELECT ON public.prediction_archive_identity_reviews TO predyktor_results_pipeline;
GRANT INSERT (
  event_id, player_id, tour, observed_name, candidate_archive_ids, source_context
) ON public.prediction_archive_identity_reviews TO predyktor_results_pipeline;
GRANT UPDATE (
  tour, observed_name, candidate_archive_ids, source_context, updated_at
) ON public.prediction_archive_identity_reviews TO predyktor_results_pipeline;

GRANT INSERT (prediction_id, reason, candidate_count, candidate_summary)
ON public.settlement_checks TO predyktor_results_pipeline;

GRANT SELECT (prediction_id, status) ON public.zeus_strategy_decisions TO predyktor_results_pipeline;
GRANT INSERT (prediction_id, status) ON public.zeus_strategy_decisions TO predyktor_results_pipeline;
GRANT UPDATE (
  status, selected_side, decision_reason, underdog_drop_count, available_bookmakers,
  ready_bookmakers, decision_payload, published_at, updated_at
) ON public.zeus_strategy_decisions TO predyktor_results_pipeline;

GRANT SELECT (
  prediction_id, pick_type, selection_side, selection, odds, bookmaker, price_observed_at
) ON public.zeus_strategy_picks TO predyktor_results_pipeline;
GRANT INSERT (
  prediction_id, pick_type, selection_side, selection, odds, bookmaker,
  market_id, outcome_id, price_observed_at, player_a, player_b, tour,
  tourney_name, kickoff_utc, decision_reason, underdog_drop_count, available_bookmakers
) ON public.zeus_strategy_picks TO predyktor_results_pipeline;

-- Official archive enrichment only touches event status/result metadata.
GRANT UPDATE (status, metadata, updated_at)
ON public.tennis_events TO predyktor_results_pipeline;

-- Legacy coupon settlement remains in the current pipeline. Grant only the
-- columns read and settled by src/user_coupons.py; no coupon creation/deletion.
GRANT SELECT (
  id, coupon_id, event_id, player_a, player_b, tournament_name, scheduled_at,
  selection_side, odds, result_status
) ON app_private.user_coupon_legs TO predyktor_results_pipeline;
GRANT UPDATE (result_status, official_winner, official_score, settled_at)
ON app_private.user_coupon_legs TO predyktor_results_pipeline;
GRANT SELECT (id, stake) ON app_private.user_coupons TO predyktor_results_pipeline;
GRANT UPDATE (status, payout, profit, settled_at)
ON app_private.user_coupons TO predyktor_results_pipeline;

GRANT USAGE ON SEQUENCE
  public.predictions_id_seq,
  public.prediction_runs_id_seq,
  public.prediction_archive_identity_reviews_id_seq,
  public.settlement_checks_id_seq,
  public.zeus_strategy_picks_id_seq
TO predyktor_results_pipeline;

-- Preserve the existing expiry rules while preventing a compromised pipeline
-- credential from deleting arbitrary prediction history.
CREATE OR REPLACE FUNCTION public.cleanup_expired_predictions_for_pipeline()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_actor_role text;
  v_deleted integer;
BEGIN
  v_actor_role := NULLIF(current_setting('role', true), 'none');
  IF v_actor_role IS NULL THEN
    v_actor_role := session_user;
  END IF;

  IF v_actor_role <> 'predyktor_results_pipeline' THEN
    RAISE EXCEPTION 'results_pipeline_role_required' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.predictions p
   WHERE (p.status = 'void' AND p.kickoff_utc < now() - interval '30 days')
      OR (
        p.status <> 'void'
        AND p.kickoff_utc < now() - interval '14 days'
        AND NOT (
          p.status = 'settled'
          AND p.result_type = 'regular'
          AND (
            (p.best_of = 3 AND (
              (p.set_score_a = 2 AND p.set_score_b IN (0,1))
              OR (p.set_score_b = 2 AND p.set_score_a IN (0,1))
            ))
            OR
            (p.best_of = 5 AND (
              (p.set_score_a = 3 AND p.set_score_b IN (0,1,2))
              OR (p.set_score_b = 3 AND p.set_score_a IN (0,1,2))
            ))
          )
        )
      );

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.cleanup_expired_predictions_for_pipeline() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_predictions_for_pipeline()
TO predyktor_results_pipeline;

-- The results pipeline reads all providers' event/market/odds and identity rows.
-- It receives SELECT policies only; provider-specific write policies remain intact.
DROP POLICY IF EXISTS results_pipeline_event_mapping_read ON public.tennis_event_provider_ids;
CREATE POLICY results_pipeline_event_mapping_read ON public.tennis_event_provider_ids
  FOR SELECT TO predyktor_results_pipeline USING (true);

DROP POLICY IF EXISTS results_pipeline_markets_read ON public.tennis_event_markets;
CREATE POLICY results_pipeline_markets_read ON public.tennis_event_markets
  FOR SELECT TO predyktor_results_pipeline USING (true);

DROP POLICY IF EXISTS results_pipeline_outcomes_read ON public.tennis_event_outcomes;
CREATE POLICY results_pipeline_outcomes_read ON public.tennis_event_outcomes
  FOR SELECT TO predyktor_results_pipeline USING (true);

DROP POLICY IF EXISTS results_pipeline_first_odds_read ON public.tennis_event_odds_first_update;
CREATE POLICY results_pipeline_first_odds_read ON public.tennis_event_odds_first_update
  FOR SELECT TO predyktor_results_pipeline USING (true);

DROP POLICY IF EXISTS results_pipeline_odds_history_read ON public.tennis_event_odds_history;
CREATE POLICY results_pipeline_odds_history_read ON public.tennis_event_odds_history
  FOR SELECT TO predyktor_results_pipeline USING (true);

DROP POLICY IF EXISTS results_pipeline_player_aliases_read ON public.tennis_player_aliases;
CREATE POLICY results_pipeline_player_aliases_read ON public.tennis_player_aliases
  FOR SELECT TO predyktor_results_pipeline USING (true);

DROP POLICY IF EXISTS results_pipeline_player_provider_ids_read ON public.tennis_player_provider_ids;
CREATE POLICY results_pipeline_player_provider_ids_read ON public.tennis_player_provider_ids
  FOR SELECT TO predyktor_results_pipeline USING (true);
