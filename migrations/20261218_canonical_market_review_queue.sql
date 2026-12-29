-- Stage 2: review queue for provider markets the dictionary does not cover.
-- One row per provider market identity seen in the last 14 days without a
-- canonical tag, newest first. Read-only view; aliases are still approved only
-- by an explicit, reviewed insert (see 20261218_canonical_market_aliases_and_resolution.sql).
-- classifier_kind shows what the legacy classifier thinks (NULL = rejected);
-- a row with a classifier_kind is the one to look at first, because it means a
-- market the product would show is missing from the dictionary.

BEGIN;

CREATE OR REPLACE VIEW public.canonical_market_review_queue
WITH (security_invoker = true) AS
SELECT ep.provider,
       m.market_type_id AS source_market_type_id,
       m.market_name AS source_market_name,
       m.market_kind AS source_market_kind,
       max(m.approved_market_kind) AS classifier_kind,
       count(*) AS markets,
       count(DISTINCT ep.event_id) AS events,
       max(m.updated_at) AS last_seen_at,
       (SELECT a.mapping_status FROM public.provider_market_aliases a
         WHERE a.provider = ep.provider
           AND a.source_market_type_id IS NOT DISTINCT FROM m.market_type_id
           AND a.source_market_name = m.market_name
           AND a.source_market_kind IS NOT DISTINCT FROM m.market_kind
         ORDER BY a.mapping_version DESC, a.id DESC LIMIT 1) AS latest_alias_status
FROM public.tennis_event_markets m
JOIN public.tennis_event_provider_ids ep ON ep.id = m.event_provider_id
WHERE m.canonical_market_id IS NULL
  AND m.updated_at > now() - interval '14 days'
GROUP BY ep.provider, m.market_type_id, m.market_name, m.market_kind
ORDER BY (max(m.approved_market_kind) IS NULL), count(DISTINCT ep.event_id) DESC;

REVOKE ALL ON public.canonical_market_review_queue FROM PUBLIC;

COMMENT ON VIEW public.canonical_market_review_queue IS
  'Provider markets seen in the last 14 days without a canonical tag. Rows with classifier_kind first: they would be shown by the product but are not in the dictionary.';

COMMIT;
