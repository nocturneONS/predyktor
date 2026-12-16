-- Final least-privilege boundary for the ordinary authenticated User API.
-- Apply only after the Worker version that retires legacy user routes is deployed
-- and the dedicated Admin API connection is active and verified.
--
-- This migration is intentionally idempotent and keeps only profile/settings,
-- entitlement, published-tip, event/player display and Like/Unlike permissions.

GRANT USAGE ON SCHEMA public, app_private TO predyktor_user_api;

-- User profile and self-service settings.
GRANT SELECT ON app_private.user_profiles TO predyktor_user_api;
REVOKE INSERT, UPDATE ON app_private.user_profiles FROM predyktor_user_api;
GRANT INSERT (auth_user_id, email, display_name)
  ON app_private.user_profiles TO predyktor_user_api;
GRANT UPDATE (email, display_name, updated_at)
  ON app_private.user_profiles TO predyktor_user_api;

GRANT SELECT ON app_private.user_settings TO predyktor_user_api;
REVOKE INSERT, UPDATE ON app_private.user_settings FROM predyktor_user_api;
GRANT INSERT (auth_user_id) ON app_private.user_settings TO predyktor_user_api;
GRANT UPDATE (locale, timezone, email_notifications, updated_at)
  ON app_private.user_settings TO predyktor_user_api;
GRANT SELECT ON app_private.user_entitlements TO predyktor_user_api;

-- Read-only published product data and its canonical event/player labels.
GRANT SELECT ON public.published_tips, public.tennis_events, public.tennis_players
TO predyktor_user_api;

-- The only user interaction retained by product scope: Like / Unlike.
GRANT SELECT, DELETE ON app_private.published_tip_reactions TO predyktor_user_api;
REVOKE INSERT ON app_private.published_tip_reactions FROM predyktor_user_api;
GRANT INSERT (tip_id, auth_user_id, reaction)
  ON app_private.published_tip_reactions TO predyktor_user_api;

-- Remove retired user modules and coupon functionality.
REVOKE ALL ON
  app_private.user_favorites,
  app_private.user_saved_predictions,
  app_private.user_coupons,
  app_private.user_coupon_legs
FROM predyktor_user_api;

-- Remove legacy admin and review data access. These routes now use
-- NEON_ADMIN_DATABASE_URL and the separate predyktor_admin_api role.
REVOKE ALL ON
  public.admin_action_audit,
  public.admin_event_match_reviews,
  public.admin_event_match_review_history,
  public.betfan_alias_review,
  public.prediction_archive_identity_reviews,
  public.predictions,
  public.tennis_event_markets,
  public.tennis_event_odds_first_update,
  public.tennis_event_odds_history,
  public.tennis_event_outcomes,
  public.tennis_event_provider_id_history,
  public.tennis_event_provider_ids,
  public.tennis_player_aliases,
  public.tennis_player_identity_review,
  public.tennis_player_provider_ids,
  public.tennis_ranking_identity_review,
  public.v_ml_v2_daily_comparison,
  public.zeus_strategy_picks
FROM predyktor_user_api;

-- Canonical player rows are display-only for User API.
REVOKE INSERT, UPDATE, DELETE ON public.tennis_players FROM predyktor_user_api;

-- These helpers are used by Admin API routes only.
REVOKE EXECUTE ON FUNCTION public.tennis_player_has_archive_identity(uuid)
FROM predyktor_user_api;
REVOKE EXECUTE ON FUNCTION public.tennis_player_surname_key(text)
FROM PUBLIC, predyktor_user_api;
GRANT EXECUTE ON FUNCTION public.tennis_player_surname_key(text)
TO predyktor_admin_api;
