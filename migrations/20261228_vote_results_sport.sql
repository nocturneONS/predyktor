-- „Moja skuteczność” z podziałem na sporty (właściciel, 28.12.2026, 17:53). Te same zasady co vote_results, doszła kolumna sport.
-- Nowa nazwa, bo zmiana kolumn wyniku wymagałaby usunięcia działającej funkcji. Stara vote_results jest już nieużywana.
BEGIN;
CREATE OR REPLACE FUNCTION app_private.vote_results_sport(p_user uuid)
 RETURNS TABLE(sport text, vote text, start_at timestamptz, result text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog'
AS $function$
  SELECT COALESCE(sm.sport, 'tennis'), r.reaction::text, COALESCE(e.scheduled_at, sm.start_at),
    CASE WHEN p.status = 'withdrawn' THEN 'void' ELSE (SELECT s.result FROM public.published_tip_settlements s WHERE s.tip_id = p.id ORDER BY s.revision DESC LIMIT 1) END
  FROM app_private.published_tip_reactions r JOIN public.published_tips p ON p.id = r.tip_id
    LEFT JOIN public.tennis_events e ON e.id = p.event_id LEFT JOIN public.sport_matches sm ON sm.id = p.match_id
  WHERE r.auth_user_id = p_user AND p.status IN ('published','settled','withdrawn')
  UNION ALL
  SELECT o.snapshot->>'sport', o.vote, o.event_start, CASE WHEN o.event_start <= now() THEN app_private.odds_vote_result(o.item, o.section, o.snapshot, o.match_id) END
  FROM app_private.odds_votes o WHERE o.auth_user_id = p_user
$function$;
REVOKE ALL ON FUNCTION app_private.vote_results_sport(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.vote_results_sport(uuid) TO predyktor_user_api;
COMMIT;
