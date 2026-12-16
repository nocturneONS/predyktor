-- Dedicated Admin API DB permissions. Apply after the provider RLS migration
-- and after the admin role exists. Do not deploy the Admin API Worker until its
-- NEON_ADMIN_DATABASE_URL points to this role and end-to-end admin tests pass.

GRANT USAGE ON SCHEMA public, app_private TO predyktor_admin_api;

-- Read-only intelligence and source data used by admin review screens.
GRANT SELECT ON
  public.predictions,
  public.prediction_event_locks,
  public.ml_v2_predictions,
  public.ml_v2_prediction_settlements,
  public.tennis_event_provider_ids,
  public.tennis_event_markets,
  public.tennis_event_outcomes,
  public.tennis_event_odds_first_update,
  public.tennis_event_odds_history,
  public.admin_event_match_reviews,
  public.betfan_alias_review,
  public.v_ml_v2_daily_comparison,
  public.zeus_strategy_picks
TO predyktor_admin_api;

-- Canonical entities: admin review routes can update event results and player
-- ranking/identity metadata. Merge operations remain behind guarded functions.
GRANT SELECT, UPDATE ON public.tennis_events, public.tennis_players TO predyktor_admin_api;
GRANT SELECT, UPDATE ON
  public.prediction_archive_identity_reviews,
  public.tennis_player_identity_review,
  public.tennis_ranking_identity_review
TO predyktor_admin_api;

-- Admin player identity resolution can maintain canonical aliases and provider IDs.
GRANT SELECT, INSERT, UPDATE ON
  public.tennis_player_aliases,
  public.tennis_player_provider_ids
TO predyktor_admin_api;

-- Published tips and their append-only audit/settlement records.
GRANT SELECT, INSERT, UPDATE ON public.published_tips TO predyktor_admin_api;
GRANT INSERT ON public.published_tip_audit, public.admin_action_audit TO predyktor_admin_api;
GRANT SELECT, INSERT ON public.published_tip_settlements TO predyktor_admin_api;

-- Admin user management page. The actor's own admin authorization is checked
-- first through User API; this role only backs the admin users route.
GRANT SELECT, UPDATE ON app_private.user_profiles TO predyktor_admin_api;

GRANT USAGE ON SEQUENCE
  public.admin_action_audit_id_seq,
  public.published_tip_audit_id_seq,
  public.tennis_player_aliases_id_seq,
  public.tennis_player_provider_ids_id_seq
TO predyktor_admin_api;

GRANT EXECUTE ON FUNCTION
  public.admin_merge_player_archive_scope_collision(text, uuid),
  public.admin_merge_player_into_archive_owner(uuid, text, uuid),
  public.admin_merge_tennis_events(uuid, uuid, uuid),
  public.admin_merge_tennis_events_by_identity(uuid, uuid, uuid),
  public.admin_resolve_event_match_review(bigint, uuid, uuid, text, text, uuid, text),
  public.admin_update_event_match_review(bigint, text, text, text, uuid, text),
  public.tennis_player_has_archive_identity(uuid),
  public.tennis_player_surname_key(text)
TO predyktor_admin_api;

-- Admin policies for provider-owned tables protected by the provider RLS migration.
-- Table grants above still constrain which operations this role can perform.
DROP POLICY IF EXISTS admin_api_provider_mapping_read ON public.tennis_event_provider_ids;
CREATE POLICY admin_api_provider_mapping_read ON public.tennis_event_provider_ids
  FOR SELECT TO predyktor_admin_api USING (true);

DROP POLICY IF EXISTS admin_api_markets_read ON public.tennis_event_markets;
CREATE POLICY admin_api_markets_read ON public.tennis_event_markets
  FOR SELECT TO predyktor_admin_api USING (true);

DROP POLICY IF EXISTS admin_api_outcomes_read ON public.tennis_event_outcomes;
CREATE POLICY admin_api_outcomes_read ON public.tennis_event_outcomes
  FOR SELECT TO predyktor_admin_api USING (true);

DROP POLICY IF EXISTS admin_api_first_odds_read ON public.tennis_event_odds_first_update;
CREATE POLICY admin_api_first_odds_read ON public.tennis_event_odds_first_update
  FOR SELECT TO predyktor_admin_api USING (true);

DROP POLICY IF EXISTS admin_api_odds_history_read ON public.tennis_event_odds_history;
CREATE POLICY admin_api_odds_history_read ON public.tennis_event_odds_history
  FOR SELECT TO predyktor_admin_api USING (true);

DROP POLICY IF EXISTS admin_api_player_aliases_read ON public.tennis_player_aliases;
DROP POLICY IF EXISTS admin_api_player_aliases_insert ON public.tennis_player_aliases;
DROP POLICY IF EXISTS admin_api_player_aliases_update ON public.tennis_player_aliases;
CREATE POLICY admin_api_player_aliases_read ON public.tennis_player_aliases
  FOR SELECT TO predyktor_admin_api USING (true);
CREATE POLICY admin_api_player_aliases_insert ON public.tennis_player_aliases
  FOR INSERT TO predyktor_admin_api WITH CHECK (true);
CREATE POLICY admin_api_player_aliases_update ON public.tennis_player_aliases
  FOR UPDATE TO predyktor_admin_api USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS admin_api_player_ids_read ON public.tennis_player_provider_ids;
DROP POLICY IF EXISTS admin_api_player_ids_insert ON public.tennis_player_provider_ids;
DROP POLICY IF EXISTS admin_api_player_ids_update ON public.tennis_player_provider_ids;
CREATE POLICY admin_api_player_ids_read ON public.tennis_player_provider_ids
  FOR SELECT TO predyktor_admin_api USING (true);
CREATE POLICY admin_api_player_ids_insert ON public.tennis_player_provider_ids
  FOR INSERT TO predyktor_admin_api WITH CHECK (true);
CREATE POLICY admin_api_player_ids_update ON public.tennis_player_provider_ids
  FOR UPDATE TO predyktor_admin_api USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS admin_api_player_identity_read ON public.tennis_player_identity_review;
DROP POLICY IF EXISTS admin_api_player_identity_update ON public.tennis_player_identity_review;
CREATE POLICY admin_api_player_identity_read ON public.tennis_player_identity_review
  FOR SELECT TO predyktor_admin_api USING (true);
CREATE POLICY admin_api_player_identity_update ON public.tennis_player_identity_review
  FOR UPDATE TO predyktor_admin_api USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS admin_api_event_match_reviews_read ON public.admin_event_match_reviews;
CREATE POLICY admin_api_event_match_reviews_read ON public.admin_event_match_reviews
  FOR SELECT TO predyktor_admin_api USING (true);
