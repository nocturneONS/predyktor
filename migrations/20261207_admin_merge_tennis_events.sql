-- Guarded admin merge for duplicate canonical tennis events.
-- The function is deliberately strict: same unordered player pair, scheduled status,
-- same local date, <=35 minute delta, exact normalized tournament name, and no
-- provider collision. Every mutation is snapshotted before the duplicate is removed.
CREATE OR REPLACE FUNCTION public.admin_merge_tennis_events(
  p_survivor_event_id uuid,
  p_duplicate_event_id uuid,
  p_actor_user_id uuid
)
RETURNS TABLE(survivor_event_id uuid, removed_event_id uuid, audit_id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $$
DECLARE
  v_survivor public.tennis_events%ROWTYPE;
  v_duplicate public.tennis_events%ROWTYPE;
  v_survivor_mappings jsonb;
  v_duplicate_mappings jsonb;
  v_batch_id uuid := gen_random_uuid();
  v_audit_id bigint;
  v_label text;
BEGIN
  IF p_survivor_event_id IS NULL OR p_duplicate_event_id IS NULL
     OR p_actor_user_id IS NULL OR p_survivor_event_id = p_duplicate_event_id THEN
    RAISE EXCEPTION 'invalid event merge arguments' USING ERRCODE='22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app_private.user_profiles
    WHERE auth_user_id=p_actor_user_id AND role='admin'
  ) THEN
    RAISE EXCEPTION 'admin role required' USING ERRCODE='42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    LEAST(p_survivor_event_id::text,p_duplicate_event_id::text) || '|' ||
    GREATEST(p_survivor_event_id::text,p_duplicate_event_id::text), 0
  ));

  SELECT * INTO v_survivor FROM public.tennis_events
  WHERE id=p_survivor_event_id FOR UPDATE;
  SELECT * INTO v_duplicate FROM public.tennis_events
  WHERE id=p_duplicate_event_id FOR UPDATE;

  IF v_survivor.id IS NULL OR v_duplicate.id IS NULL THEN
    RAISE EXCEPTION 'event not found' USING ERRCODE='P0002';
  END IF;
  IF v_survivor.status <> 'scheduled' OR v_duplicate.status <> 'scheduled' THEN
    RAISE EXCEPTION 'only scheduled events can be merged' USING ERRCODE='23514';
  END IF;
  IF LEAST(v_survivor.player_a_id,v_survivor.player_b_id)
       <> LEAST(v_duplicate.player_a_id,v_duplicate.player_b_id)
     OR GREATEST(v_survivor.player_a_id,v_survivor.player_b_id)
       <> GREATEST(v_duplicate.player_a_id,v_duplicate.player_b_id) THEN
    RAISE EXCEPTION 'player pair mismatch' USING ERRCODE='23514';
  END IF;
  IF (v_survivor.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
       <> (v_duplicate.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
     OR abs(extract(epoch FROM (v_survivor.scheduled_at-v_duplicate.scheduled_at))) > 2100 THEN
    RAISE EXCEPTION 'event time is outside the safe merge window' USING ERRCODE='23514';
  END IF;
  IF coalesce(v_survivor.tournament_name,'') = ''
     OR lower(regexp_replace(v_survivor.tournament_name,'[^a-zA-Z0-9]+','','g'))
       <> lower(regexp_replace(coalesce(v_duplicate.tournament_name,''),'[^a-zA-Z0-9]+','','g')) THEN
    RAISE EXCEPTION 'tournament context mismatch' USING ERRCODE='23514';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.provider,m.id),'[]'::jsonb)
    INTO v_survivor_mappings
    FROM public.tennis_event_provider_ids m WHERE m.event_id=v_survivor.id;
  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.provider,m.id),'[]'::jsonb)
    INTO v_duplicate_mappings
    FROM public.tennis_event_provider_ids m WHERE m.event_id=v_duplicate.id;

  IF jsonb_array_length(v_survivor_mappings)=0 OR jsonb_array_length(v_duplicate_mappings)=0 THEN
    RAISE EXCEPTION 'both events must have provider mappings' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.tennis_event_provider_ids d
    JOIN public.tennis_event_provider_ids s ON s.event_id=v_survivor.id AND s.provider=d.provider
    WHERE d.event_id=v_duplicate.id
  ) THEN
    RAISE EXCEPTION 'provider collision: survivor already has a mapping from this provider' USING ERRCODE='23505';
  END IF;

  v_label := v_survivor.tournament_name || ': ' ||
    v_survivor.player_a_id::text || ' vs ' || v_survivor.player_b_id::text;

  INSERT INTO public.tennis_event_merge_audit(
    batch_id,merged_at,merge_rule,match_label,survivor_event_id,removed_event_id,
    survivor_event_before,removed_event_before,mappings_before
  ) VALUES (
    v_batch_id,now(),'admin_manual_same_pair_same_tournament_35m_v1',v_label,
    v_survivor.id,v_duplicate.id,to_jsonb(v_survivor),to_jsonb(v_duplicate),
    jsonb_build_object('survivor',v_survivor_mappings,'duplicate',v_duplicate_mappings)
  ) RETURNING id INTO v_audit_id;

  UPDATE public.tennis_event_provider_ids
  SET event_id=v_survivor.id,mapping_method='admin_manual_merge'
  WHERE event_id=v_duplicate.id;

  DELETE FROM public.tennis_events WHERE id=v_duplicate.id;

  INSERT INTO public.admin_action_audit(
    actor_user_id,action,entity_type,entity_id,before_state,after_state,note
  ) VALUES (
    p_actor_user_id,'merge','tennis_event',v_survivor.id::text,
    jsonb_build_object('survivor_event_id',to_jsonb(v_survivor),'duplicate_event_id',to_jsonb(v_duplicate),
      'survivor_mappings',v_survivor_mappings,'duplicate_mappings',v_duplicate_mappings),
    jsonb_build_object('survivor_event_id',v_survivor.id,'removed_event_id',v_duplicate.id,
      'merge_audit_id',v_audit_id,'batch_id',v_batch_id),
    'Manual admin merge; guarded by player pair, tournament, date and 35-minute window'
  );

  RETURN QUERY SELECT v_survivor.id,v_duplicate.id,v_audit_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_merge_tennis_events(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_merge_tennis_events(uuid,uuid,uuid) TO predyktor_user_api;
