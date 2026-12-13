-- Allow the authenticated admin API role to read the immutable published-picks history.
-- The /admin/strategy-picks route is admin-gated in the Worker; the DB grant is read-only.
GRANT SELECT ON public.zeus_strategy_picks TO predyktor_user_api;
