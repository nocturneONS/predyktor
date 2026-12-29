-- P0-C prerequisite: keep the User API's current access when provider RLS is enabled.
-- Rehearsal on a production restore (2026-12-17) showed that after
-- 20261216_provider_ingestion_rls.sql predyktor_user_api sees 0 rows in 8 tables,
-- because RLS was enabled without a policy for that role.
-- These policies only mirror privileges predyktor_user_api already holds in production
-- (SELECT on all 8; INSERT/UPDATE on tennis_player_aliases and tennis_player_provider_ids).
-- They grant nothing new. Narrowing User API access is a separate task (P0-D).
-- Apply in the same window as, and immediately after, the provider RLS migration.

DROP POLICY IF EXISTS user_api_read_all ON public.tennis_event_provider_ids;
CREATE POLICY user_api_read_all ON public.tennis_event_provider_ids FOR SELECT TO predyktor_user_api USING (true);
DROP POLICY IF EXISTS user_api_read_all ON public.tennis_event_markets;
CREATE POLICY user_api_read_all ON public.tennis_event_markets FOR SELECT TO predyktor_user_api USING (true);
DROP POLICY IF EXISTS user_api_read_all ON public.tennis_event_outcomes;
CREATE POLICY user_api_read_all ON public.tennis_event_outcomes FOR SELECT TO predyktor_user_api USING (true);
DROP POLICY IF EXISTS user_api_read_all ON public.tennis_event_odds_first_update;
CREATE POLICY user_api_read_all ON public.tennis_event_odds_first_update FOR SELECT TO predyktor_user_api USING (true);
DROP POLICY IF EXISTS user_api_read_all ON public.tennis_event_odds_history;
CREATE POLICY user_api_read_all ON public.tennis_event_odds_history FOR SELECT TO predyktor_user_api USING (true);
DROP POLICY IF EXISTS user_api_read_all ON public.tennis_player_aliases;
CREATE POLICY user_api_read_all ON public.tennis_player_aliases FOR SELECT TO predyktor_user_api USING (true);
DROP POLICY IF EXISTS user_api_read_all ON public.tennis_player_provider_ids;
CREATE POLICY user_api_read_all ON public.tennis_player_provider_ids FOR SELECT TO predyktor_user_api USING (true);
DROP POLICY IF EXISTS user_api_read_all ON public.tennis_player_identity_review;
CREATE POLICY user_api_read_all ON public.tennis_player_identity_review FOR SELECT TO predyktor_user_api USING (true);

DROP POLICY IF EXISTS user_api_insert ON public.tennis_player_aliases;
CREATE POLICY user_api_insert ON public.tennis_player_aliases FOR INSERT TO predyktor_user_api WITH CHECK (true);
DROP POLICY IF EXISTS user_api_update ON public.tennis_player_aliases;
CREATE POLICY user_api_update ON public.tennis_player_aliases FOR UPDATE TO predyktor_user_api USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS user_api_insert ON public.tennis_player_provider_ids;
CREATE POLICY user_api_insert ON public.tennis_player_provider_ids FOR INSERT TO predyktor_user_api WITH CHECK (true);
DROP POLICY IF EXISTS user_api_update ON public.tennis_player_provider_ids;
CREATE POLICY user_api_update ON public.tennis_player_provider_ids FOR UPDATE TO predyktor_user_api USING (true) WITH CHECK (true);
