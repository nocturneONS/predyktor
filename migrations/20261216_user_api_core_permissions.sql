-- Minimal grants required by the ordinary authenticated User API.
-- Admin routes, coupon/favorites/leaderboard modules and canonical data writes
-- are intentionally excluded; they require separate review/roles.
GRANT INSERT, UPDATE ON TABLE app_private.user_profiles TO predyktor_user_api;
GRANT INSERT, UPDATE ON TABLE app_private.user_settings TO predyktor_user_api;
GRANT SELECT ON TABLE app_private.user_entitlements TO predyktor_user_api;
GRANT SELECT ON TABLE public.published_tips TO predyktor_user_api;
GRANT SELECT, INSERT, DELETE ON TABLE app_private.published_tip_reactions TO predyktor_user_api;
