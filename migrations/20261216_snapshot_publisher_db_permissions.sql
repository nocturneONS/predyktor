-- Read-only database access for the Cloudflare odds snapshot publisher.
-- Preconditions: pipeline roles and provider RLS migration are installed.

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM predyktor_snapshot_publisher;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM predyktor_snapshot_publisher;
GRANT USAGE ON SCHEMA public TO predyktor_snapshot_publisher;

GRANT SELECT ON
  public.tennis_events,
  public.tennis_players,
  public.tennis_event_provider_ids,
  public.tennis_event_markets,
  public.tennis_event_outcomes,
  public.tennis_event_odds_first_update,
  public.tennis_event_odds_history
TO predyktor_snapshot_publisher;

-- RLS must allow the snapshot role to assemble a complete cross-provider
-- catalogue. The role remains strictly read-only at the table privilege layer.
DROP POLICY IF EXISTS snapshot_publisher_event_mapping_read ON public.tennis_event_provider_ids;
CREATE POLICY snapshot_publisher_event_mapping_read ON public.tennis_event_provider_ids
  FOR SELECT TO predyktor_snapshot_publisher USING (true);

DROP POLICY IF EXISTS snapshot_publisher_markets_read ON public.tennis_event_markets;
CREATE POLICY snapshot_publisher_markets_read ON public.tennis_event_markets
  FOR SELECT TO predyktor_snapshot_publisher USING (true);

DROP POLICY IF EXISTS snapshot_publisher_outcomes_read ON public.tennis_event_outcomes;
CREATE POLICY snapshot_publisher_outcomes_read ON public.tennis_event_outcomes
  FOR SELECT TO predyktor_snapshot_publisher USING (true);

DROP POLICY IF EXISTS snapshot_publisher_first_odds_read ON public.tennis_event_odds_first_update;
CREATE POLICY snapshot_publisher_first_odds_read ON public.tennis_event_odds_first_update
  FOR SELECT TO predyktor_snapshot_publisher USING (true);

DROP POLICY IF EXISTS snapshot_publisher_odds_history_read ON public.tennis_event_odds_history;
CREATE POLICY snapshot_publisher_odds_history_read ON public.tennis_event_odds_history
  FOR SELECT TO predyktor_snapshot_publisher USING (true);
