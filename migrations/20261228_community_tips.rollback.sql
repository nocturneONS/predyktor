-- Typy społeczności zostają w published_tips; po cofnięciu widoku wróciłyby do historii redakcji, dlatego najpierw trzeba je wycofać w panelu.
BEGIN;
DO $do$
DECLARE d text := rtrim(pg_get_viewdef('public.published_tip_history'::regclass), E'; \n');
BEGIN
  IF EXISTS (SELECT 1 FROM public.published_tips WHERE publication_snapshot ->> 'source' = 'community' AND status = 'published') THEN RAISE EXCEPTION 'withdraw community tips first'; END IF;
  d := regexp_replace(d, $r$ AND \(\(p\.publication_snapshot ->> 'source'::text\) IS DISTINCT FROM 'community'::text\)$r$, '');
  IF position('community' IN d) > 0 THEN RAISE EXCEPTION 'unexpected view definition'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.published_tip_history AS ' || d;
END $do$;
DROP VIEW IF EXISTS public.community_tip_history;
REVOKE SELECT ON app_private.odds_votes FROM predyktor_admin_api;
DROP TABLE IF EXISTS app_private.community_config;
COMMIT;
