-- Cofa 20261231_community_share.sql. Najpierw wdrożyć poprzednią wersję User API. Typy na NIE liczyłyby się potem jak na TAK.
BEGIN;
DROP VIEW public.community_tip_history;
DO $do$
DECLARE d text := rtrim(pg_get_viewdef('public.published_tip_history'::regclass), E'; \n');
BEGIN
  EXECUTE 'CREATE VIEW public.community_tip_history AS ' || regexp_replace(d, 'IS DISTINCT FROM ''community''::text', '= ''community''::text');
END $do$;
REVOKE ALL ON public.community_tip_history FROM PUBLIC;
GRANT SELECT ON public.community_tip_history TO predyktor_user_api, predyktor_admin_api;
ALTER TABLE app_private.community_config DROP COLUMN min_share;
ALTER TABLE app_private.community_config ALTER COLUMN min_votes SET DEFAULT 10;
UPDATE app_private.community_config SET min_votes = 10;
COMMIT;
