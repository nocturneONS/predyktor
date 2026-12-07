-- Relax only the tournament-name equivalence check for manually reviewed duplicate events.
-- Pair, status, Warsaw date, 35-minute window, provider collision and admin checks remain mandatory.
CREATE OR REPLACE FUNCTION public.admin_merge_tennis_events(
  p_survivor_event_id uuid,
  p_duplicate_event_id uuid,
  p_actor_user_id uuid
)
RETURNS TABLE(survivor_event_id uuid, removed_event_id uuid, audit_id bigint)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
  WITH actor AS MATERIALIZED (
    SELECT p_actor_user_id AS actor_id
    WHERE p_actor_user_id IS NOT NULL
      AND p_survivor_event_id IS NOT NULL
      AND p_duplicate_event_id IS NOT NULL
      AND p_survivor_event_id <> p_duplicate_event_id
      AND EXISTS (
        SELECT 1 FROM app_private.user_profiles
        WHERE auth_user_id=p_actor_user_id AND role='admin'
      )
  ), locked AS MATERIALIZED (
    SELECT pg_advisory_xact_lock(hashtextextended(
      LEAST(p_survivor_event_id::text,p_duplicate_event_id::text) || '|' ||
      GREATEST(p_survivor_event_id::text,p_duplicate_event_id::text),0
    )) AS lock_token
    FROM actor
  ), pair AS MATERIALIZED (
    SELECT s.id AS survivor_id,d.id AS duplicate_id,
           to_jsonb(s) AS survivor_before,to_jsonb(d) AS duplicate_before,
           s.tournament_name,
           s.player_a_id,s.player_b_id
    FROM public.tennis_events s
    JOIN public.tennis_events d ON d.id=p_duplicate_event_id
    CROSS JOIN locked
    WHERE s.id=p_survivor_event_id
      AND s.status='scheduled' AND d.status='scheduled'
      AND LEAST(s.player_a_id,s.player_b_id)=LEAST(d.player_a_id,d.player_b_id)
      AND GREATEST(s.player_a_id,s.player_b_id)=GREATEST(d.player_a_id,d.player_b_id)
      AND (s.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
          =(d.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
      AND abs(extract(epoch FROM (s.scheduled_at-d.scheduled_at)))<=2100
      AND coalesce(s.tournament_name,'')<>''
      AND coalesce(d.tournament_name,'')<>''
      AND (
        lower(regexp_replace(s.tournament_name,'[^a-zA-Z0-9]+','','g'))
          LIKE '%' || lower(regexp_replace(d.tournament_name,'[^a-zA-Z0-9]+','','g')) || '%'
        OR lower(regexp_replace(d.tournament_name,'[^a-zA-Z0-9]+','','g'))
          LIKE '%' || lower(regexp_replace(s.tournament_name,'[^a-zA-Z0-9]+','','g')) || '%'
        OR EXISTS (
          SELECT 1
          FROM regexp_split_to_table(
            lower(regexp_replace(s.tournament_name,'[^a-zA-Z0-9]+',' ','g')),
            '[[:space:]]+'
          ) st(token)
          JOIN regexp_split_to_table(
            lower(regexp_replace(d.tournament_name,'[^a-zA-Z0-9]+',' ','g')),
            '[[:space:]]+'
          ) dt(token) USING (token)
          WHERE length(st.token)>=6
            AND st.token NOT IN (
              'challenger','tournament','tennis','atp','wta','itf',
              'live','watch','stream','court','courts','surface',
              'hard','clay','grass','indoor','outdoor','qualifying'
            )
        )
      )
      AND (
        EXISTS (SELECT 1 FROM public.tennis_event_provider_ids m WHERE m.event_id=s.id)
        OR EXISTS (SELECT 1 FROM public.tennis_event_provider_ids m WHERE m.event_id=d.id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.tennis_event_provider_ids dm
        JOIN public.tennis_event_provider_ids sm
          ON sm.event_id=s.id AND sm.provider=dm.provider
        WHERE dm.event_id=d.id
      )
    FOR UPDATE OF s,d
  ), snapshots AS MATERIALIZED (
    SELECT p.*,
      (SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.provider,m.id),'[]'::jsonb)
       FROM public.tennis_event_provider_ids m WHERE m.event_id=p.survivor_id) AS survivor_mappings,
      (SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.provider,m.id),'[]'::jsonb)
       FROM public.tennis_event_provider_ids m WHERE m.event_id=p.duplicate_id) AS duplicate_mappings
    FROM pair p
  ), audit AS (
    INSERT INTO public.tennis_event_merge_audit(
      batch_id,merged_at,merge_rule,match_label,survivor_event_id,removed_event_id,
      survivor_event_before,removed_event_before,mappings_before
    )
    SELECT gen_random_uuid(),now(),'admin_manual_same_pair_same_tournament_35m_v2',
      s.tournament_name || ': ' || s.player_a_id::text || ' vs ' || s.player_b_id::text,
      s.survivor_id,s.duplicate_id,s.survivor_before,s.duplicate_before,
      jsonb_build_object('survivor',s.survivor_mappings,'duplicate',s.duplicate_mappings)
    FROM snapshots s
    RETURNING id,survivor_event_id,removed_event_id
  ), moved AS (
    UPDATE public.tennis_event_provider_ids m
    SET event_id=a.survivor_event_id,mapping_method='admin_manual_merge'
    FROM audit a
    WHERE m.event_id=a.removed_event_id
    RETURNING m.id
  ), moved_count AS MATERIALIZED (
    SELECT COUNT(*) AS n FROM moved
  ), deleted AS (
    DELETE FROM public.tennis_events e
    USING audit a,moved_count
    WHERE e.id=a.removed_event_id
    RETURNING a.survivor_event_id,a.removed_event_id,a.id AS audit_id
  ), admin_audit AS (
    INSERT INTO public.admin_action_audit(
      actor_user_id,action,entity_type,entity_id,before_state,after_state,note
    )
    SELECT actor.actor_id,'merge','tennis_event',d.survivor_event_id::text,
      jsonb_build_object('survivor_event_id',s.survivor_before,
        'duplicate_event_id',s.duplicate_before,
        'survivor_mappings',s.survivor_mappings,
        'duplicate_mappings',s.duplicate_mappings),
      jsonb_build_object('survivor_event_id',d.survivor_event_id,
        'removed_event_id',d.removed_event_id,'merge_audit_id',d.audit_id),
      'Manual admin merge guarded by player pair, tournament, date and 35-minute window'
    FROM deleted d
    JOIN snapshots s ON s.survivor_id=d.survivor_event_id
    CROSS JOIN actor
    RETURNING id
  )
  SELECT d.survivor_event_id,d.removed_event_id,d.audit_id
  FROM deleted d CROSS JOIN admin_audit
$function$;
