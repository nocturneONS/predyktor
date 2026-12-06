-- Betfan reconciliation dry-run.
-- This script is intentionally read-only. It never writes mappings, aliases,
-- canonical event times, catalog rows, odds, or prediction data.
BEGIN TRANSACTION READ ONLY;

\echo '=== 1. Betfan future event-time reconciliation (read-only) ==='
WITH mapped AS (
  SELECT
    be.event_id AS betfan_event_id,
    be.event_name,
    be.team1,
    be.team2,
    be.event_start AS betfan_start,
    be.last_seen_at AS betfan_seen,
    e.id AS canonical_event_id,
    e.scheduled_at AS canonical_start
  FROM public.betfan_catalog_events be
  JOIN public.tennis_event_provider_ids ep
    ON ep.provider = 'betfan'
   AND ep.provider_event_id = be.event_id::text
  JOIN public.tennis_events e ON e.id = ep.event_id
  WHERE be.event_start > now()
    AND be.event_start <= now() + interval '7 days'
),
provider_candidates AS (
  SELECT
    m.canonical_event_id,
    p.provider,
    p.last_seen_at,
    CASE
      WHEN p.provider = 'efortuna'
       AND p.raw_payload->>'startDatetime' ~ '^[0-9]{12,13}$'
        THEN to_timestamp((p.raw_payload->>'startDatetime')::numeric / 1000)
      WHEN p.provider = 'sts'
       AND p.raw_payload->>'t' ~ '^\d{4}-\d{2}-\d{2}T'
        THEN (p.raw_payload->>'t')::timestamptz
      WHEN p.provider = 'superbet'
       AND p.raw_payload->>'utc_date' ~ '^\d{4}-\d{2}-\d{2}T'
        THEN (p.raw_payload->>'utc_date')::timestamptz
      WHEN p.provider = 'lvbet'
       AND p.raw_payload->>'date' ~ '^\d{4}-\d{2}-\d{2}T'
        THEN (p.raw_payload->>'date')::timestamptz
      ELSE NULL
    END AS source_start
  FROM mapped m
  JOIN public.tennis_event_provider_ids p ON p.event_id = m.canonical_event_id
  WHERE p.provider <> 'betfan'

  UNION ALL

  SELECT canonical_event_id, 'betfan', betfan_seen, betfan_start
  FROM mapped
),
fresh_candidates_raw AS (
  SELECT *
  FROM provider_candidates
  WHERE source_start IS NOT NULL
    AND last_seen_at >= now() - interval '36 hours'
),
-- One bookmaker must contribute at most one vote per canonical event.
-- If duplicate provider links exist, retain only the freshest observation.
fresh_candidates AS (
  SELECT DISTINCT ON (canonical_event_id, provider)
    canonical_event_id, provider, last_seen_at, source_start
  FROM fresh_candidates_raw
  ORDER BY canonical_event_id, provider, last_seen_at DESC, source_start DESC
),
ranked AS (
  SELECT
    a.canonical_event_id,
    a.provider,
    a.source_start,
    count(DISTINCT b.provider)::int AS support
  FROM fresh_candidates a
  LEFT JOIN fresh_candidates b
    ON b.canonical_event_id = a.canonical_event_id
   AND b.provider <> a.provider
   AND abs(extract(epoch FROM (b.source_start - a.source_start))) <= 900
  GROUP BY a.canonical_event_id, a.provider, a.source_start
),
max_support AS (
  SELECT canonical_event_id, max(support) AS support
  FROM ranked
  GROUP BY canonical_event_id
),
clusters AS (
  SELECT
    r.canonical_event_id,
    ms.support AS max_support,
    count(*) FILTER (WHERE r.support = ms.support)::int AS top_candidates,
    min(r.source_start) FILTER (WHERE r.support = ms.support) AS cluster_min,
    max(r.source_start) FILTER (WHERE r.support = ms.support) AS cluster_max,
    to_timestamp(
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.source_start))
      FILTER (WHERE r.support = ms.support)
    ) AS median_start,
    array_agg(r.provider ORDER BY r.provider)
      FILTER (WHERE r.support = ms.support) AS consensus_sources
  FROM ranked r
  JOIN max_support ms USING (canonical_event_id)
  GROUP BY r.canonical_event_id, ms.support
),
recommendations AS (
  SELECT
    *,
    CASE
      WHEN max_support >= 1
       AND top_candidates >= 2
       AND cluster_max - cluster_min <= interval '15 minutes'
        THEN median_start
      ELSE NULL
    END AS recommended_start
  FROM clusters
),
decisions AS (
  SELECT
    m.*,
    r.recommended_start,
    r.consensus_sources,
    r.max_support,
    r.top_candidates,
    CASE
      WHEN r.recommended_start IS NULL THEN 'NO_UNIQUE_CONSENSUS'
      WHEN abs(extract(epoch FROM (r.recommended_start - m.canonical_start))) <= 2100
        THEN 'CANONICAL_OK'
      ELSE 'RECOMMEND_RECONCILE'
    END AS decision
  FROM mapped m
  LEFT JOIN recommendations r USING (canonical_event_id)
)
SELECT
  decision,
  count(*)::int AS events,
  count(*) FILTER (WHERE canonical_start <= now())::int AS canonical_start_already_past
FROM decisions
GROUP BY decision
ORDER BY decision;

\echo '=== 2. Event-level time recommendations ==='
WITH mapped AS (
  SELECT
    be.event_id AS betfan_event_id,
    be.event_name,
    be.event_start AS betfan_start,
    be.last_seen_at AS betfan_seen,
    e.id AS canonical_event_id,
    e.scheduled_at AS canonical_start
  FROM public.betfan_catalog_events be
  JOIN public.tennis_event_provider_ids ep
    ON ep.provider = 'betfan'
   AND ep.provider_event_id = be.event_id::text
  JOIN public.tennis_events e ON e.id = ep.event_id
  WHERE be.event_start > now()
    AND be.event_start <= now() + interval '7 days'
),
provider_candidates AS (
  SELECT
    m.canonical_event_id,
    p.provider,
    p.last_seen_at,
    CASE
      WHEN p.provider = 'efortuna' AND p.raw_payload->>'startDatetime' ~ '^[0-9]{12,13}$'
        THEN to_timestamp((p.raw_payload->>'startDatetime')::numeric / 1000)
      WHEN p.provider = 'sts' AND p.raw_payload->>'t' ~ '^\d{4}-\d{2}-\d{2}T'
        THEN (p.raw_payload->>'t')::timestamptz
      WHEN p.provider = 'superbet' AND p.raw_payload->>'utc_date' ~ '^\d{4}-\d{2}-\d{2}T'
        THEN (p.raw_payload->>'utc_date')::timestamptz
      WHEN p.provider = 'lvbet' AND p.raw_payload->>'date' ~ '^\d{4}-\d{2}-\d{2}T'
        THEN (p.raw_payload->>'date')::timestamptz
      ELSE NULL
    END AS source_start
  FROM mapped m
  JOIN public.tennis_event_provider_ids p ON p.event_id = m.canonical_event_id
  WHERE p.provider <> 'betfan'
  UNION ALL
  SELECT canonical_event_id, 'betfan', betfan_seen, betfan_start FROM mapped
),
fresh_candidates_raw AS (
  SELECT *
  FROM provider_candidates
  WHERE source_start IS NOT NULL
    AND last_seen_at >= now() - interval '36 hours'
),
-- One bookmaker must contribute at most one vote per canonical event.
-- If duplicate provider links exist, retain only the freshest observation.
fresh_candidates AS (
  SELECT DISTINCT ON (canonical_event_id, provider)
    canonical_event_id, provider, last_seen_at, source_start
  FROM fresh_candidates_raw
  ORDER BY canonical_event_id, provider, last_seen_at DESC, source_start DESC
),
ranked AS (
  SELECT
    a.canonical_event_id,
    a.provider,
    a.source_start,
    count(DISTINCT b.provider)::int AS support
  FROM fresh_candidates a
  LEFT JOIN fresh_candidates b
    ON b.canonical_event_id = a.canonical_event_id
   AND b.provider <> a.provider
   AND abs(extract(epoch FROM (b.source_start - a.source_start))) <= 900
  GROUP BY a.canonical_event_id, a.provider, a.source_start
),
max_support AS (
  SELECT canonical_event_id, max(support) AS support
  FROM ranked GROUP BY canonical_event_id
),
clusters AS (
  SELECT
    r.canonical_event_id,
    ms.support AS max_support,
    count(*) FILTER (WHERE r.support = ms.support)::int AS top_candidates,
    min(r.source_start) FILTER (WHERE r.support = ms.support) AS cluster_min,
    max(r.source_start) FILTER (WHERE r.support = ms.support) AS cluster_max,
    to_timestamp(
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.source_start))
      FILTER (WHERE r.support = ms.support)
    ) AS median_start,
    array_agg(r.provider ORDER BY r.provider)
      FILTER (WHERE r.support = ms.support) AS consensus_sources,
    array_agg(r.provider || '=' || to_char(r.source_start AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI')
      ORDER BY r.provider) AS all_fresh_source_times
  FROM ranked r
  JOIN max_support ms USING (canonical_event_id)
  GROUP BY r.canonical_event_id, ms.support
),
recommendations AS (
  SELECT *,
    CASE
      WHEN max_support >= 1
       AND top_candidates >= 2
       AND cluster_max - cluster_min <= interval '15 minutes'
        THEN median_start
      ELSE NULL
    END AS recommended_start
  FROM clusters
)
SELECT
  m.betfan_event_id,
  m.event_name,
  m.betfan_start,
  m.canonical_start,
  r.recommended_start,
  r.consensus_sources,
  r.all_fresh_source_times,
  round(extract(epoch FROM (r.recommended_start - m.canonical_start)) / 60)::int
    AS proposed_shift_minutes,
  (m.canonical_start <= now()) AS canonical_start_already_past,
  CASE
    WHEN r.recommended_start IS NULL THEN 'NO_UNIQUE_CONSENSUS'
    WHEN abs(extract(epoch FROM (r.recommended_start - m.canonical_start))) <= 2100
      THEN 'CANONICAL_OK'
    ELSE 'RECOMMEND_RECONCILE'
  END AS decision
FROM mapped m
LEFT JOIN recommendations r USING (canonical_event_id)
ORDER BY m.betfan_start, m.betfan_event_id;

\echo '=== 3. Upcoming unmapped Betfan events: exact-name-only candidate report ==='
WITH unmapped AS (
  SELECT be.*
  FROM public.betfan_catalog_events be
  LEFT JOIN public.tennis_event_provider_ids ep
    ON ep.provider = 'betfan'
   AND ep.provider_event_id = be.event_id::text
  WHERE ep.id IS NULL
    AND be.event_start > now()
    AND be.event_start <= now() + interval '7 days'
),
names AS (
  SELECT event_id, event_name, event_start, team1 AS observed_name, 1 AS side
  FROM unmapped
  UNION ALL
  SELECT event_id, event_name, event_start, team2, 2
  FROM unmapped
),
normalized AS (
  SELECT
    n.*,
    lower(trim(regexp_replace(
      regexp_replace(observed_name, '\s*\((?:[A-Z]{2,3}|[0-9]{4})\)\s*', ' ', 'g'),
      '[^a-zA-Z0-9]+', ' ', 'g'
    ))) AS safe_normalized
  FROM names n
),
player_matches AS (
  SELECT
    n.event_id,
    n.event_name,
    n.event_start,
    n.side,
    n.observed_name,
    n.safe_normalized,
    p.id::text AS player_id,
    p.display_name AS candidate_name
  FROM normalized n
  LEFT JOIN public.tennis_players p
    ON lower(trim(regexp_replace(p.display_name, '[^a-zA-Z0-9]+', ' ', 'g'))) = n.safe_normalized
   AND p.merged_into_player_id IS NULL
),
player_resolution AS (
  SELECT
    event_id,
    max(event_name) AS event_name,
    max(event_start) AS event_start,
    max(observed_name) FILTER (WHERE side = 1) AS observed_player_a,
    max(observed_name) FILTER (WHERE side = 2) AS observed_player_b,
    count(DISTINCT player_id) FILTER (WHERE side = 1)::int AS player_a_candidates,
    count(DISTINCT player_id) FILTER (WHERE side = 2)::int AS player_b_candidates,
    (array_agg(DISTINCT player_id) FILTER (WHERE side = 1))[1] AS player_a_id,
    (array_agg(DISTINCT player_id) FILTER (WHERE side = 2))[1] AS player_b_id,
    array_agg(DISTINCT candidate_name) FILTER (WHERE side = 1) AS player_a_candidate_names,
    array_agg(DISTINCT candidate_name) FILTER (WHERE side = 2) AS player_b_candidate_names
  FROM player_matches
  GROUP BY event_id
),
pair_candidates AS (
  SELECT
    pr.*,
    e.id::text AS canonical_event_id,
    e.scheduled_at AS canonical_start,
    abs(extract(epoch FROM (e.scheduled_at - pr.event_start)))::int AS seconds_diff
  FROM player_resolution pr
  JOIN public.tennis_events e
    ON ((e.player_a_id::text = pr.player_a_id AND e.player_b_id::text = pr.player_b_id)
     OR (e.player_a_id::text = pr.player_b_id AND e.player_b_id::text = pr.player_a_id))
   AND e.scheduled_at BETWEEN pr.event_start - interval '35 minutes'
                          AND pr.event_start + interval '35 minutes'
  WHERE pr.player_a_candidates = 1
    AND pr.player_b_candidates = 1
),
pair_summary AS (
  SELECT
    event_id,
    count(DISTINCT canonical_event_id)::int AS canonical_event_candidates,
    json_agg(json_build_object(
      'canonical_event_id', canonical_event_id,
      'canonical_start', canonical_start,
      'seconds_diff', seconds_diff
    ) ORDER BY seconds_diff) AS canonical_candidates
  FROM pair_candidates
  GROUP BY event_id
)
SELECT
  pr.event_id AS betfan_event_id,
  pr.event_name,
  pr.event_start,
  pr.observed_player_a,
  pr.player_a_candidates,
  pr.player_a_candidate_names,
  pr.observed_player_b,
  pr.player_b_candidates,
  pr.player_b_candidate_names,
  coalesce(ps.canonical_event_candidates, 0) AS canonical_event_candidates,
  ps.canonical_candidates,
  CASE
    WHEN pr.player_a_candidates <> 1 OR pr.player_b_candidates <> 1 THEN 'UNRESOLVED_PLAYER_IDENTITY'
    WHEN coalesce(ps.canonical_event_candidates, 0) = 0 THEN 'NO_EXACT_CANONICAL_EVENT'
    WHEN ps.canonical_event_candidates > 1 THEN 'AMBIGUOUS_CANONICAL_EVENT'
    ELSE 'EXACT_PAIR_UNIQUE_EVENT_CANDIDATE'
  END AS decision
FROM player_resolution pr
LEFT JOIN pair_summary ps USING (event_id)
ORDER BY pr.event_start, pr.event_id;

ROLLBACK;
