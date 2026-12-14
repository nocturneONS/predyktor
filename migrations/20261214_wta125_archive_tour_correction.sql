-- Correct only pending archive-review rows with explicit WTA 125 provider evidence.
-- Keep ATP Challenger reviews unchanged and do not auto-approve or merge player identities.
UPDATE prediction_archive_identity_reviews r
SET tour = 'WTA',
    updated_at = now()
FROM tennis_events e
WHERE r.event_id = e.id
  AND r.status = 'pending'
  AND r.tour = 'CHALLENGER'
  AND (
    upper(COALESCE(e.tournament_name, '') || ' ' || COALESCE(e.competition_label, '')) LIKE '%WTA%'
    OR upper(COALESCE(e.competition_label, '')) LIKE '%WTA%'
  )
  AND EXISTS (
    SELECT 1
    FROM tennis_event_provider_ids ep
    WHERE ep.event_id = r.event_id
      AND lower(concat_ws(' ',
        ep.raw_payload->>'categorySeoName',
        ep.raw_payload->>'category_name',
        ep.raw_payload->>'categoryName',
        ep.raw_payload->>'parentName',
        ep.raw_payload->>'tournament_name',
        ep.raw_payload->>'tournamentName'
      )) ~ '(^|[^a-z0-9])wta([ _-]*125)?([ _-]*x)?([^a-z0-9]|$)'
  );