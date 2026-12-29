-- 24.12.2026: „Użytkownik miesiąca” w Społeczności (decyzja właściciela 12:03). Tylko odczyt; te same zasady co ranking głosujących
-- (trafione, potem trafność, potem liczba głosów), ale liczone osobno dla każdego miesiąca meczu w czasie polskim.
CREATE OR REPLACE FUNCTION app_private.tip_vote_months(p_months integer DEFAULT 12)
RETURNS TABLE (month date, place integer, auth_user_id uuid, display_name text, hits integer, votes integer, accuracy numeric)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $$
  WITH this AS (SELECT date_trunc('month', now() AT TIME ZONE 'Europe/Warsaw')::date AS m), agg AS (
    SELECT date_trunc('month', h.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date AS month, r.auth_user_id,
           count(*) FILTER (WHERE (r.reaction = 'up' AND h.result = 'won') OR (r.reaction = 'down' AND h.result = 'lost'))::int AS hits,
           count(*)::int AS votes
    FROM app_private.published_tip_reactions r JOIN public.published_tip_history h ON h.id = r.tip_id
    WHERE h.status <> 'withdrawn' AND h.result IN ('won','lost')
    GROUP BY 1, 2
  ), ranked AS (
    SELECT a.month, a.auth_user_id, NULLIF(btrim(u.display_name), '') AS display_name, a.hits, a.votes, round(a.hits::numeric / a.votes, 4) AS accuracy,
           row_number() OVER (PARTITION BY a.month ORDER BY a.hits DESC, round(a.hits::numeric / a.votes, 4) DESC, a.votes DESC, a.auth_user_id)::int AS place
    FROM agg a JOIN app_private.user_profiles u ON u.auth_user_id = a.auth_user_id, this
    WHERE u.status = 'active' AND a.hits > 0 AND a.month <= this.m AND a.month > this.m - make_interval(months => LEAST(GREATEST(COALESCE(p_months, 12), 1), 24))
  )
  SELECT r.month, r.place, r.auth_user_id, COALESCE(r.display_name, 'Użytkownik ' || upper(substr(md5(r.auth_user_id::text), 1, 4))), r.hits, r.votes, r.accuracy
  FROM ranked r, this WHERE r.place = 1 OR (r.month = this.m AND r.place <= 3)
  ORDER BY r.month DESC, r.place
$$;
REVOKE ALL ON FUNCTION app_private.tip_vote_months(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.tip_vote_months(integer) TO predyktor_user_api;
