-- Typy społeczności: co najmniej tyle głosów i taki udział jednej strony, na TAK albo na NIE (właściciel, 31.12.2026, 21:23). Zastępuje „kciuki w górę minus w dół”.
-- Typ na NIE (community_side = down w zamrożonym zapisie) jest trafiony, gdy zakład przegra: widok odwraca jego wynik. Do zysku się nie liczy, bo nie ma kursu na NIE.
BEGIN;
ALTER TABLE app_private.community_config ADD COLUMN IF NOT EXISTS min_share integer NOT NULL DEFAULT 80 CHECK (min_share BETWEEN 51 AND 100);
ALTER TABLE app_private.community_config ALTER COLUMN min_votes SET DEFAULT 5;
UPDATE app_private.community_config SET min_votes = 5, min_share = 80, updated_at = now();
DO $do$
DECLARE d text := rtrim(pg_get_viewdef('public.community_tip_history'::regclass), E'; \n'); n text;
BEGIN
  IF position('community_side' IN d) > 0 THEN RETURN; END IF;
  n := replace(d, E'    latest.result,\n', E'    CASE WHEN p.publication_snapshot ->> ''community_side'' = ''down'' AND latest.result = ''won'' THEN ''lost''::text WHEN p.publication_snapshot ->> ''community_side'' = ''down'' AND latest.result = ''lost'' THEN ''won''::text ELSE latest.result END AS result,\n');
  n := replace(n, E'    p.match_id\n   FROM', E'    p.match_id,\n    COALESCE(p.publication_snapshot ->> ''community_side'', ''up''::text) AS side\n   FROM');
  IF position(' AS side' IN n) = 0 OR position('THEN ''lost''' IN n) = 0 THEN RAISE EXCEPTION 'community_tip_history: inna definicja widoku'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.community_tip_history AS ' || n;
END $do$;
COMMIT;
