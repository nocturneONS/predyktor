-- Permissions required by the admin player identity resolution workflow.
-- This migration is additive and does not alter application data.

GRANT USAGE ON SCHEMA public TO predyktor_user_api;

-- Creating a canonical player from an unresolved bookmaker identity.
GRANT SELECT ON public.tennis_players TO predyktor_user_api;
GRANT INSERT (display_name, normalized_name, country_code, is_verified, metadata)
  ON public.tennis_players TO predyktor_user_api;

-- The identity decision writes an alias and a provider ID atomically.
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

GRANT SELECT ON public.tennis_player_identity_review TO predyktor_user_api;
GRANT UPDATE (status, updated_at)
  ON public.tennis_player_identity_review TO predyktor_user_api;

GRANT INSERT (actor_user_id, action, entity_type, entity_id, before_state, after_state, note)
  ON public.admin_action_audit TO predyktor_user_api;
GRANT SELECT (id) ON public.admin_action_audit TO predyktor_user_api;
GRANT USAGE, SELECT ON SEQUENCE public.admin_action_audit_id_seq TO predyktor_user_api;
