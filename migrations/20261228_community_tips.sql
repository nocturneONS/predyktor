-- Typy społeczności (właściciel, 28.12.2026, 17:11): zakład z Market Edge, Value Bets albo Dropping odds trafia do Typów, gdy kciuki w górę minus w dół osiągną próg.
-- Taki typ to zwykły wiersz published_tips ze źródłem „community” w zamrożonym zapisie. Historia i skuteczność redakcji go nie widzą: ma własny widok.
BEGIN;
CREATE TABLE IF NOT EXISTS app_private.community_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  min_votes integer NOT NULL DEFAULT 10 CHECK (min_votes BETWEEN 1 AND 1000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO app_private.community_config (id) VALUES (true) ON CONFLICT DO NOTHING;
REVOKE ALL ON app_private.community_config FROM PUBLIC;
GRANT SELECT ON app_private.community_config TO predyktor_user_api;
GRANT SELECT, UPDATE ON app_private.community_config TO predyktor_admin_api;
GRANT SELECT ON app_private.odds_votes TO predyktor_admin_api;

-- Ten sam widok, dwa zakresy: definicję bierzemy z bazy, żeby kolumny historii redakcji zostały dokładnie takie, jak są.
DO $do$
DECLARE d text := rtrim(pg_get_viewdef('public.published_tip_history'::regclass), E'; \n');
BEGIN
  IF position('community' IN d) > 0 THEN RETURN; END IF;
  EXECUTE 'CREATE VIEW public.community_tip_history AS ' || d || $q$ AND (p.publication_snapshot ->> 'source') = 'community'$q$;
  EXECUTE 'CREATE OR REPLACE VIEW public.published_tip_history AS ' || d || $q$ AND (p.publication_snapshot ->> 'source') IS DISTINCT FROM 'community'$q$;
END $do$;
REVOKE ALL ON public.community_tip_history FROM PUBLIC;
GRANT SELECT ON public.community_tip_history TO predyktor_user_api, predyktor_admin_api;
COMMIT;
