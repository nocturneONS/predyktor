-- Provider ingestion least-privilege grants and RLS policies.
-- Preconditions: the six dedicated provider roles exist; the guarded functions
-- from 20261216_provider_event_create_guard.sql,
-- 20261216_provider_event_metadata_guard.sql,
-- 20261216_provider_event_mapping_guard.sql and
-- 20261216_provider_player_merge_guard.sql have already been created.
-- Apply before provisioning any provider Hyperdrive credentials or switching Workers.

-- Apply only after the six dedicated provider roles exist and before any provider
-- Hyperdrive credential is switched. This migration removes all inherited/direct
-- table and sequence grants from these roles, then grants the exact audited surface.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
REVOKE EXECUTE ON FUNCTION public.tennis_player_matches_observed_abbreviation(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tennis_player_matches_observed_abbreviation(uuid,text) TO neondb_owner;
GRANT USAGE ON SCHEMA public TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;

GRANT SELECT ON public.tennis_events, public.tennis_players, public.tennis_event_provider_ids, public.tennis_player_aliases, public.tennis_player_provider_ids TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;

GRANT SELECT, INSERT, UPDATE ON public.tennis_event_markets, public.tennis_event_outcomes, public.tennis_event_odds_first_update, public.admin_event_match_reviews TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;

GRANT SELECT, INSERT ON public.tennis_event_odds_history TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
GRANT INSERT ON public.admin_event_match_review_history TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;

GRANT SELECT, INSERT, DELETE ON public.tennis_player_aliases TO predyktor_sts_ingest, predyktor_efortuna_ingest;

GRANT SELECT, INSERT, UPDATE ON public.tennis_player_provider_ids, public.tennis_player_identity_review TO predyktor_sts_ingest, predyktor_efortuna_ingest;


GRANT USAGE ON SEQUENCE public.tennis_event_markets_id_seq, public.tennis_event_outcomes_id_seq, public.tennis_event_odds_history_id_seq, public.admin_event_match_reviews_id_seq, public.admin_event_match_review_history_id_seq TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;

GRANT USAGE ON SEQUENCE public.tennis_player_aliases_id_seq, public.tennis_player_provider_ids_id_seq, public.tennis_player_identity_review_id_seq TO predyktor_sts_ingest, predyktor_efortuna_ingest;

GRANT EXECUTE ON FUNCTION public.upsert_provider_event_mapping(uuid,text,uuid[],timestamptz,jsonb), public.update_provider_event_metadata(uuid,timestamptz,text,text) TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;

GRANT EXECUTE ON FUNCTION public.create_provider_canonical_event(uuid,uuid,timestamptz,text,text,text,jsonb) TO predyktor_sts_ingest;

GRANT EXECUTE ON FUNCTION public.merge_exact_name_player_duplicates_for_provider(uuid[],text), public.tennis_player_has_archive_identity(uuid) TO predyktor_sts_ingest, predyktor_efortuna_ingest;

ALTER TABLE public.tennis_event_provider_ids ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tennis_event_markets ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tennis_event_outcomes ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tennis_event_odds_first_update ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tennis_event_odds_history ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tennis_player_aliases ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tennis_player_provider_ids ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tennis_player_identity_review ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.admin_event_match_reviews ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.admin_event_match_review_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS provider_event_map_read_all ON public.tennis_event_provider_ids;
DROP POLICY IF EXISTS provider_event_map_write_own ON public.tennis_event_provider_ids;
CREATE POLICY provider_event_map_read_all ON public.tennis_event_provider_ids FOR SELECT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (true) ;

DROP POLICY IF EXISTS provider_markets_read_own ON public.tennis_event_markets;
DROP POLICY IF EXISTS provider_markets_insert_own ON public.tennis_event_markets;
DROP POLICY IF EXISTS provider_markets_update_own ON public.tennis_event_markets;
CREATE POLICY provider_markets_read_own ON public.tennis_event_markets FOR SELECT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (EXISTS (SELECT 1 FROM public.tennis_event_provider_ids ep WHERE ep.id=event_provider_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END)) ;
CREATE POLICY provider_markets_insert_own ON public.tennis_event_markets FOR INSERT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest  WITH CHECK (EXISTS (SELECT 1 FROM public.tennis_event_provider_ids ep WHERE ep.id=event_provider_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END));
CREATE POLICY provider_markets_update_own ON public.tennis_event_markets FOR UPDATE TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (EXISTS (SELECT 1 FROM public.tennis_event_provider_ids ep WHERE ep.id=event_provider_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END)) WITH CHECK (EXISTS (SELECT 1 FROM public.tennis_event_provider_ids ep WHERE ep.id=event_provider_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END));

DROP POLICY IF EXISTS provider_outcomes_read_own ON public.tennis_event_outcomes;
DROP POLICY IF EXISTS provider_outcomes_insert_own ON public.tennis_event_outcomes;
DROP POLICY IF EXISTS provider_outcomes_update_own ON public.tennis_event_outcomes;
CREATE POLICY provider_outcomes_read_own ON public.tennis_event_outcomes FOR SELECT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (EXISTS (SELECT 1 FROM public.tennis_event_markets m JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE m.id=market_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END)) ;
CREATE POLICY provider_outcomes_insert_own ON public.tennis_event_outcomes FOR INSERT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest  WITH CHECK (EXISTS (SELECT 1 FROM public.tennis_event_markets m JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE m.id=market_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END));
CREATE POLICY provider_outcomes_update_own ON public.tennis_event_outcomes FOR UPDATE TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (EXISTS (SELECT 1 FROM public.tennis_event_markets m JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE m.id=market_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END)) WITH CHECK (EXISTS (SELECT 1 FROM public.tennis_event_markets m JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE m.id=market_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END));

DROP POLICY IF EXISTS provider_first_odds_read_own ON public.tennis_event_odds_first_update;
DROP POLICY IF EXISTS provider_first_odds_insert_own ON public.tennis_event_odds_first_update;
DROP POLICY IF EXISTS provider_first_odds_update_own ON public.tennis_event_odds_first_update;
DROP POLICY IF EXISTS provider_first_odds_write_own ON public.tennis_event_odds_first_update;
CREATE POLICY provider_first_odds_read_own ON public.tennis_event_odds_first_update FOR SELECT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (EXISTS (SELECT 1 FROM public.tennis_event_outcomes o JOIN public.tennis_event_markets m ON m.id=o.market_id JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE o.id=outcome_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END)) ;
CREATE POLICY provider_first_odds_insert_own ON public.tennis_event_odds_first_update FOR INSERT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest  WITH CHECK (EXISTS (SELECT 1 FROM public.tennis_event_outcomes o JOIN public.tennis_event_markets m ON m.id=o.market_id JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE o.id=outcome_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END));
CREATE POLICY provider_first_odds_update_own ON public.tennis_event_odds_first_update FOR UPDATE TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (EXISTS (SELECT 1 FROM public.tennis_event_outcomes o JOIN public.tennis_event_markets m ON m.id=o.market_id JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE o.id=outcome_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END)) WITH CHECK (EXISTS (SELECT 1 FROM public.tennis_event_outcomes o JOIN public.tennis_event_markets m ON m.id=o.market_id JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE o.id=outcome_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END));

DROP POLICY IF EXISTS provider_odds_history_insert_own ON public.tennis_event_odds_history;
DROP POLICY IF EXISTS provider_odds_history_read_own ON public.tennis_event_odds_history;
DROP POLICY IF EXISTS provider_odds_history_read_own ON public.tennis_event_odds_history;
CREATE POLICY provider_odds_history_read_own ON public.tennis_event_odds_history FOR SELECT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest  USING (EXISTS (SELECT 1 FROM public.tennis_event_outcomes o JOIN public.tennis_event_markets m ON m.id=o.market_id JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE o.id=outcome_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END));
CREATE POLICY provider_odds_history_insert_own ON public.tennis_event_odds_history FOR INSERT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest  WITH CHECK (EXISTS (SELECT 1 FROM public.tennis_event_outcomes o JOIN public.tennis_event_markets m ON m.id=o.market_id JOIN public.tennis_event_provider_ids ep ON ep.id=m.event_provider_id WHERE o.id=outcome_id AND ep.provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END));

DROP POLICY IF EXISTS provider_reviews_read_own ON public.admin_event_match_reviews;
DROP POLICY IF EXISTS provider_reviews_insert_own ON public.admin_event_match_reviews;
DROP POLICY IF EXISTS provider_reviews_update_own ON public.admin_event_match_reviews;
DROP POLICY IF EXISTS provider_reviews_write_own ON public.admin_event_match_reviews;
CREATE POLICY provider_reviews_read_own ON public.admin_event_match_reviews FOR SELECT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END) ;
CREATE POLICY provider_reviews_insert_own ON public.admin_event_match_reviews FOR INSERT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest  WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END);
CREATE POLICY provider_reviews_update_own ON public.admin_event_match_reviews FOR UPDATE TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END) WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END);
-- Temporary compatibility: the current User API still performs authenticated
-- admin review SELECTs with predyktor_user_api. Keep its existing read surface
-- unchanged until the separate Admin API role/Worker is deployed. The admin
-- write functions are SECURITY DEFINER and continue to execute as owner.
DROP POLICY IF EXISTS user_api_admin_review_read ON public.admin_event_match_reviews;
CREATE POLICY user_api_admin_review_read ON public.admin_event_match_reviews
  FOR SELECT TO predyktor_user_api USING (true);
DROP POLICY IF EXISTS user_api_admin_review_history_read ON public.admin_event_match_review_history;
CREATE POLICY user_api_admin_review_history_read ON public.admin_event_match_review_history
  FOR SELECT TO predyktor_user_api USING (true);


DROP POLICY IF EXISTS provider_review_history_insert_own ON public.admin_event_match_review_history;
DROP POLICY IF EXISTS provider_review_history_read_own ON public.admin_event_match_review_history;
CREATE POLICY provider_review_history_insert_own ON public.admin_event_match_review_history FOR INSERT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest  WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END);

DROP POLICY IF EXISTS provider_alias_read_all ON public.tennis_player_aliases;
DROP POLICY IF EXISTS provider_alias_insert_own ON public.tennis_player_aliases;
DROP POLICY IF EXISTS provider_alias_delete_own ON public.tennis_player_aliases;
CREATE POLICY provider_alias_read_all ON public.tennis_player_aliases FOR SELECT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (true) ;
CREATE POLICY provider_alias_insert_own ON public.tennis_player_aliases FOR INSERT TO predyktor_sts_ingest, predyktor_efortuna_ingest  WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END);
CREATE POLICY provider_alias_delete_own ON public.tennis_player_aliases FOR DELETE TO predyktor_sts_ingest, predyktor_efortuna_ingest USING (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END) ;

DROP POLICY IF EXISTS provider_player_ids_read_all ON public.tennis_player_provider_ids;
DROP POLICY IF EXISTS provider_player_ids_insert_own ON public.tennis_player_provider_ids;
DROP POLICY IF EXISTS provider_player_ids_update_own ON public.tennis_player_provider_ids;
CREATE POLICY provider_player_ids_read_all ON public.tennis_player_provider_ids FOR SELECT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest USING (true) ;
CREATE POLICY provider_player_ids_insert_own ON public.tennis_player_provider_ids FOR INSERT TO predyktor_sts_ingest, predyktor_efortuna_ingest  WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END);
CREATE POLICY provider_player_ids_update_own ON public.tennis_player_provider_ids FOR UPDATE TO predyktor_sts_ingest, predyktor_efortuna_ingest USING (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END) WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END);

DROP POLICY IF EXISTS provider_identity_review_read_own ON public.tennis_player_identity_review;
DROP POLICY IF EXISTS provider_identity_review_insert_own ON public.tennis_player_identity_review;
DROP POLICY IF EXISTS provider_identity_review_update_own ON public.tennis_player_identity_review;
DROP POLICY IF EXISTS provider_identity_review_write_own ON public.tennis_player_identity_review;
CREATE POLICY provider_identity_review_read_own ON public.tennis_player_identity_review FOR SELECT TO predyktor_sts_ingest, predyktor_efortuna_ingest USING (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END) ;
CREATE POLICY provider_identity_review_insert_own ON public.tennis_player_identity_review FOR INSERT TO predyktor_sts_ingest, predyktor_efortuna_ingest  WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END);
CREATE POLICY provider_identity_review_update_own ON public.tennis_player_identity_review FOR UPDATE TO predyktor_sts_ingest, predyktor_efortuna_ingest USING (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END) WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' ELSE NULL END);

DROP POLICY IF EXISTS provider_review_history_read_own ON public.admin_event_match_review_history;
DROP POLICY IF EXISTS provider_review_history_insert_own ON public.admin_event_match_review_history;
CREATE POLICY provider_review_history_insert_own ON public.admin_event_match_review_history FOR INSERT TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest, predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest  WITH CHECK (provider=CASE current_user WHEN 'predyktor_sts_ingest' THEN 'sts'
    WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts' WHEN 'predyktor_betfan_ingest' THEN 'betfan'
    WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan' WHEN 'predyktor_efortuna_ingest' THEN 'efortuna'
    WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna' WHEN 'predyktor_lvbet_ingest' THEN 'lvbet'
    WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet' WHEN 'predyktor_superbet_ingest' THEN 'superbet'
    WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet' WHEN 'predyktor_betclic_ingest' THEN 'betclic'
    WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic' ELSE NULL END);
