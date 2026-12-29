-- OwlTips: turniej meczu z kalendarza (kategoria, miasto, kraj, nawierzchnia) do nagłówka typu,
-- np. „flaga Francji + WTA 125 Limoges”. Najpierw zatwierdzone mapowanie dostawców
-- (v_tennis_event_calendar_mapping), inaczej dopasowanie po mieście i tygodniu turnieju.
-- SECURITY DEFINER: User API dostaje tylko te pola, bez dostępu do tabel dostawców.
CREATE OR REPLACE FUNCTION app_private.event_tournament(p_event uuid)
RETURNS TABLE (tour text, category text, tournament_name text, city text, country text, surface text, indoor boolean, source text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH ev AS (
    SELECT e.id, e.scheduled_at, e.tournament_name AS name, e.competition_label AS label,
           btrim(regexp_replace(lower(regexp_replace(coalesce(e.tournament_name,''), '\(.*?\)', '', 'g')),
                 '\m(challenger|wta|atp|itf|125k|125|men|women|singles)\M', '', 'g')) AS key
    FROM public.tennis_events e WHERE e.id = p_event
  ), mapped AS (
    SELECT m.calendar_tour AS tour, m.calendar_category AS category, m.calendar_tournament_name AS tournament_name,
           m.calendar_city AS city, m.calendar_country AS country, m.calendar_surface AS surface, m.calendar_indoor AS indoor,
           'mapping'::text AS source
    FROM public.v_tennis_event_calendar_mapping m WHERE m.event_id = p_event
  ), guessed AS (
    SELECT c.tour, c.category, c.tournament_name, c.city, c.country, c.surface, c.indoor, 'calendar_match'::text AS source
    FROM ev JOIN public.tennis_tournament_calendar c
      ON length(ev.key) >= 3
     AND ev.scheduled_at::date BETWEEN c.calendar_date - 3 AND c.calendar_date + 9
     AND (regexp_replace(lower(c.city), '\s+\d+$', '') = regexp_replace(ev.key, '\s+\d+$', '')
          OR ev.key LIKE lower(c.city) || '%' OR lower(c.city) LIKE ev.key || '%'
          OR lower(c.tournament_name) LIKE '%' || ev.key || '%')
    ORDER BY (CASE WHEN ev.label ILIKE '%wta%' OR ev.name ILIKE '%wta%' THEN c.tour = 'WTA'
                   WHEN ev.label ILIKE '%chall%' THEN c.tour = 'Challenger' ELSE c.tour = 'ATP' END) DESC,
             (lower(c.city) = ev.key) DESC, abs(ev.scheduled_at::date - c.calendar_date)
    LIMIT 1
  )
  SELECT * FROM mapped
  UNION ALL
  SELECT * FROM guessed WHERE NOT EXISTS (SELECT 1 FROM mapped)
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION app_private.event_tournament(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.event_tournament(uuid) TO predyktor_user_api, predyktor_admin_api;
