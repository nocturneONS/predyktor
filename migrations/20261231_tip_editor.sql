-- Redaktor GPT przy propozycjach typów (właściciel, 30.12.2026, 9:15): opinia „na sucho”, newsy o meczu, powód odrzucenia i wynik każdej propozycji.
-- Wynik liczymy także propozycjom, których nikt nie zatwierdził: tylko tak widać, czy GPT odróżnia dobre typy od słabych. To nie są opublikowane typy i nie wchodzą do ich statystyk.
ALTER TABLE app_private.rule_proposals
  ADD COLUMN IF NOT EXISTS first_odds numeric CHECK (first_odds > 1),
  ADD COLUMN IF NOT EXISTS review_reason text CHECK (review_reason IN ('injury','news','weak','odds','data','duplicate','other')),
  ADD COLUMN IF NOT EXISTS news jsonb,
  ADD COLUMN IF NOT EXISTS ai jsonb,
  ADD COLUMN IF NOT EXISTS ai_at timestamptz,
  ADD COLUMN IF NOT EXISTS result text CHECK (result IN ('won','lost','void')),
  ADD COLUMN IF NOT EXISTS settled_at timestamptz;
CREATE INDEX IF NOT EXISTS rule_proposals_unsettled ON app_private.rule_proposals (start_at) WHERE result IS NULL;

-- Rozlicza z tych samych wyników co typy. Punkty zawodników i tenis zostają bez wyniku.
CREATE OR REPLACE FUNCTION app_private.settle_rule_proposals() RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
DECLARE n integer;
BEGIN
  WITH r AS (
    SELECT p.id, p.market_key, p.selection_key, p.line, CASE
      WHEN p.sport = 'football' THEN (SELECT jsonb_build_object('status', 'final', 'home', f.hg, 'away', f.ag) FROM public.football_results f
          WHERE f.league = split_part(p.match_key, '|', 1) AND f.home = split_part(p.match_key, '|', 2) AND f.away = split_part(p.match_key, '|', 3) AND abs(f.match_date - p.start_at::date) <= 1 LIMIT 1)
      WHEN p.sport = 'cs2' THEN (SELECT CASE WHEN m.status = 'canceled' THEN jsonb_build_object('status', 'cancelled') WHEN m.status <> 'finished' THEN NULL WHEN m.forfeit THEN jsonb_build_object('status', 'walkover')
          WHEN m.home = p.home AND m.away = p.away THEN jsonb_build_object('status', 'final', 'home', m.home_maps, 'away', m.away_maps)
          WHEN m.home = p.away AND m.away = p.home THEN jsonb_build_object('status', 'final', 'home', m.away_maps, 'away', m.home_maps) END
        FROM public.cs2_matches m WHERE m.id::text = p.match_key)
      WHEN p.sport = 'f1' THEN (SELECT jsonb_build_object('status', 'final') || f.result FROM public.f1_races f WHERE f.season || '|' || f.race = p.match_key AND f.result IS NOT NULL)
      WHEN p.sport IN ('nba','nhl','nfl','euroleague') THEN (SELECT jsonb_build_object('status', 'final', 'home', u.hs, 'away', u."as", 'home60', u.h60, 'away60', u.a60, 'home_q1', u.q1h, 'away_q1', u.q1a) FROM public.us_results u
          WHERE u.league = p.sport AND u.home = split_part(p.match_key, '|', 1) AND u.away = split_part(p.match_key, '|', 2)
            AND u.start_at BETWEEN p.start_at - interval '12 hours' AND p.start_at + interval '12 hours' ORDER BY abs(extract(epoch FROM u.start_at - p.start_at)) LIMIT 1) END AS res
    FROM app_private.rule_proposals p WHERE p.result IS NULL AND p.start_at < now() AND p.start_at > now() - interval '30 days' AND p.sport <> 'tennis' AND p.market_key <> 'NBA_PLAYER_POINTS'
  ), done AS (SELECT r.id, o.result FROM r CROSS JOIN LATERAL app_private.sport_tip_outcome(r.market_key, r.selection_key, r.line, r.res) o WHERE r.res IS NOT NULL AND o.result IS NOT NULL)
  UPDATE app_private.rule_proposals p SET result = d.result, settled_at = now() FROM done d WHERE p.id = d.id;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $function$;
REVOKE ALL ON FUNCTION app_private.settle_rule_proposals() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.settle_rule_proposals() TO predyktor_admin_api;
