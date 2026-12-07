-- Minimum privileges required by predyktor-user-api.
-- This is additive and changes permissions only; it does not modify application rows.
-- Apply after 20261207_prediction_archive_identity_review.sql.

GRANT USAGE ON SCHEMA app_private, public TO predyktor_user_api;

-- User profile bootstrap and admin role management.
GRANT SELECT ON app_private.user_profiles TO predyktor_user_api;
GRANT INSERT (auth_user_id, email, display_name)
  ON app_private.user_profiles TO predyktor_user_api;
GRANT UPDATE (email, display_name, updated_at, role, status)
  ON app_private.user_profiles TO predyktor_user_api;

-- User settings and per-user saved data.
GRANT SELECT ON app_private.user_settings TO predyktor_user_api;
GRANT INSERT (auth_user_id) ON app_private.user_settings TO predyktor_user_api;
GRANT UPDATE (locale, timezone, email_notifications, updated_at)
  ON app_private.user_settings TO predyktor_user_api;

GRANT SELECT, DELETE ON app_private.user_favorites TO predyktor_user_api;
GRANT INSERT (auth_user_id, entity_type, entity_key)
  ON app_private.user_favorites TO predyktor_user_api;

GRANT SELECT, DELETE ON app_private.user_saved_predictions TO predyktor_user_api;
GRANT INSERT (auth_user_id, prediction_key, title, payload)
  ON app_private.user_saved_predictions TO predyktor_user_api;
GRANT UPDATE (title, payload, updated_at)
  ON app_private.user_saved_predictions TO predyktor_user_api;

-- Read-only admin dashboard data.
GRANT SELECT ON
  public.tennis_events,
  public.tennis_players,
  public.tennis_event_provider_ids,
  public.predictions,
  public.tennis_player_identity_review,
  public.betfan_alias_review
TO predyktor_user_api;

-- Existing canonical identity review decisions.
GRANT UPDATE (status, updated_at)
  ON public.tennis_player_identity_review TO predyktor_user_api;

GRANT SELECT ON public.tennis_player_aliases TO predyktor_user_api;
GRANT INSERT (player_id, alias, normalized_alias, provider, alias_type, confidence, status, is_verified)
  ON public.tennis_player_aliases TO predyktor_user_api;
GRANT UPDATE (alias, confidence, status, is_verified)
  ON public.tennis_player_aliases TO predyktor_user_api;
GRANT USAGE, SELECT ON SEQUENCE public.tennis_player_aliases_id_seq TO predyktor_user_api;

GRANT SELECT ON public.tennis_player_provider_ids TO predyktor_user_api;
GRANT INSERT (player_id, provider, provider_player_id, provider_name, metadata)
  ON public.tennis_player_provider_ids TO predyktor_user_api;
GRANT UPDATE (provider_name, metadata, last_seen_at)
  ON public.tennis_player_provider_ids TO predyktor_user_api;
GRANT USAGE, SELECT ON SEQUENCE public.tennis_player_provider_ids_id_seq TO predyktor_user_api;

-- Prediction-time archive identity queue.
GRANT SELECT ON public.prediction_archive_identity_reviews TO predyktor_user_api;
GRANT INSERT (event_id, player_id, tour, observed_name, candidate_archive_ids, source_context)
  ON public.prediction_archive_identity_reviews TO predyktor_user_api;
GRANT UPDATE (observed_name, candidate_archive_ids, source_context, updated_at,
              status, selected_archive_player_id, reviewed_by, reviewed_at)
  ON public.prediction_archive_identity_reviews TO predyktor_user_api;
GRANT USAGE, SELECT ON SEQUENCE public.prediction_archive_identity_reviews_id_seq
  TO predyktor_user_api;

-- The API writes an audit row in the same SQL statement as each admin decision.
GRANT INSERT (actor_user_id, action, entity_type, entity_id, before_state, after_state, note)
  ON public.admin_action_audit TO predyktor_user_api;
GRANT USAGE, SELECT ON SEQUENCE public.admin_action_audit_id_seq TO predyktor_user_api;
