-- Minimum privileges required by predyktor_user_api for immutable coupon placement and read models.
GRANT USAGE ON SCHEMA app_private TO predyktor_user_api;
GRANT SELECT ON app_private.user_coupons, app_private.user_coupon_legs TO predyktor_user_api;
GRANT INSERT (auth_user_id,request_key,coupon_type,stake,total_odds)
  ON app_private.user_coupons TO predyktor_user_api;
GRANT INSERT (coupon_id,event_id,player_a,player_b,tournament_name,scheduled_at,
              market_kind,selection_side,selection,odds,bookmaker)
  ON app_private.user_coupon_legs TO predyktor_user_api;
GRANT SELECT ON public.tennis_events,public.tennis_players TO predyktor_user_api;
GRANT SELECT ON public.tennis_event_markets, public.tennis_event_outcomes TO predyktor_user_api;
