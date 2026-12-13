-- Identity-aware, audited merge for duplicate canonical tennis events.
-- Shared Sportradar/Betradar IDs are primary; player pair + Warsaw date is fallback.
-- Tournament names, slugs and category labels are intentionally excluded.
-- This function is admin-only and fails closed on dependent-record uniqueness conflicts.

CREATE OR REPLACE FUNCTION public.admin_merge_tennis_events_by_identity(
  p_survivor_event_id uuid,
  p_duplicate_event_id uuid,
  p_actor_user_id uuid
)
RETURNS TABLE(survivor_event_id uuid, removed_event_id uuid, audit_id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $function$
DECLARE
  v_survivor public.tennis_events%ROWTYPE;
  v_duplicate public.tennis_events%ROWTYPE;
  v_shared_external_id text;
  v_shared_event_count integer;
  v_merge_rule text;
  v_status text;
  v_survivor_mappings jsonb;
  v_duplicate_mappings jsonb;
  v_dependencies_before jsonb;
  v_audit_id bigint;
  v_match_label text;
BEGIN
  IF p_survivor_event_id IS NULL OR p_duplicate_event_id IS NULL
     OR p_actor_user_id IS NULL OR p_survivor_event_id=p_duplicate_event_id THEN
    RAISE EXCEPTION 'invalid_event_merge_arguments';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app_private.user_profiles
    WHERE auth_user_id=p_actor_user_id AND role='admin'
  ) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    LEAST(p_survivor_event_id::text,p_duplicate_event_id::text) || '|' ||
    GREATEST(p_survivor_event_id::text,p_duplicate_event_id::text),0
  ));

  SELECT * INTO v_survivor
  FROM public.tennis_events
  WHERE id=p_survivor_event_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'survivor_event_not_found'; END IF;

  SELECT * INTO v_duplicate
  FROM public.tennis_events
  WHERE id=p_duplicate_event_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'duplicate_event_not_found'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.tennis_event_merge_audit a
    WHERE a.removed_event_id=p_duplicate_event_id
  ) THEN
    RAISE EXCEPTION 'duplicate_event_already_merged';
  END IF;

  WITH external_ids AS (
    SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'sid'),'') AS external_id
    FROM public.tennis_event_provider_ids p
    WHERE p.event_id IN (p_survivor_event_id,p_duplicate_event_id)
    UNION ALL
    SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'betradar_id'),'')
    FROM public.tennis_event_provider_ids p
    WHERE p.event_id IN (p_survivor_event_id,p_duplicate_event_id)
    UNION ALL
    SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'remoteId'),'')
    FROM public.tennis_event_provider_ids p
    WHERE p.event_id IN (p_survivor_event_id,p_duplicate_event_id)
    UNION ALL
    SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'remote_id'),'')
    FROM public.tennis_event_provider_ids p
    WHERE p.event_id IN (p_survivor_event_id,p_duplicate_event_id)
    UNION ALL
    SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'sportradarId'),'')
    FROM public.tennis_event_provider_ids p
    WHERE p.event_id IN (p_survivor_event_id,p_duplicate_event_id)
    UNION ALL
    SELECT p.event_id,NULLIF(BTRIM(x.value),'')
    FROM public.tennis_event_provider_ids p
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(p.raw_payload->'sportradarIds')='array'
           THEN p.raw_payload->'sportradarIds' ELSE '[]'::jsonb END
    ) AS x(value)
    WHERE p.event_id IN (p_survivor_event_id,p_duplicate_event_id)
  )
  SELECT MIN(s.external_id)
    INTO v_shared_external_id
  FROM external_ids s
  JOIN external_ids d ON d.external_id=s.external_id
  WHERE s.event_id=p_survivor_event_id
    AND d.event_id=p_duplicate_event_id
    AND s.external_id IS NOT NULL;

  IF v_shared_external_id IS NOT NULL THEN
    WITH external_ids AS (
      SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'sid'),'') AS external_id
      FROM public.tennis_event_provider_ids p
      UNION ALL
      SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'betradar_id'),'')
      FROM public.tennis_event_provider_ids p
      UNION ALL
      SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'remoteId'),'')
      FROM public.tennis_event_provider_ids p
      UNION ALL
      SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'remote_id'),'')
      FROM public.tennis_event_provider_ids p
      UNION ALL
      SELECT p.event_id,NULLIF(BTRIM(p.raw_payload->>'sportradarId'),'')
      FROM public.tennis_event_provider_ids p
      UNION ALL
      SELECT p.event_id,NULLIF(BTRIM(x.value),'')
      FROM public.tennis_event_provider_ids p
      CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(p.raw_payload->'sportradarIds')='array'
             THEN p.raw_payload->'sportradarIds' ELSE '[]'::jsonb END
      ) AS x(value)
    )
    SELECT COUNT(DISTINCT event_id)
      INTO v_shared_event_count
    FROM external_ids
    WHERE external_id=v_shared_external_id;

    IF v_shared_event_count<2 THEN
      RAISE EXCEPTION 'shared_external_id_not_present_on_both_events';
    END IF;
    -- The same Sportradar ID may be attached to three or more provider-created
    -- canonical rows. Merge them sequentially into the STS survivor; do not
    -- reject the identity just because more than two rows currently exist.
    IF NOT EXISTS (
      SELECT 1 FROM public.tennis_event_provider_ids
      WHERE event_id=p_survivor_event_id AND provider='sts'
    ) THEN
      RAISE EXCEPTION 'shared_id_merge_requires_sts_seeded_survivor';
    END IF;
    v_merge_rule := 'shared_external_event_id_primary_v1';
  ELSE
    IF LEAST(v_survivor.player_a_id,v_survivor.player_b_id)
         <> LEAST(v_duplicate.player_a_id,v_duplicate.player_b_id)
       OR GREATEST(v_survivor.player_a_id,v_survivor.player_b_id)
         <> GREATEST(v_duplicate.player_a_id,v_duplicate.player_b_id)
       OR v_survivor.scheduled_at IS NULL
       OR v_duplicate.scheduled_at IS NULL
       OR (v_survivor.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
         <> (v_duplicate.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
       OR ABS(EXTRACT(EPOCH FROM (v_survivor.scheduled_at-v_duplicate.scheduled_at)))>2100 THEN
      RAISE EXCEPTION 'fallback_merge_requires_same_player_pair_warsaw_date_and_35m_window';
    END IF;
    v_merge_rule := 'same_player_pair_warsaw_date_35m_fallback_v1';
  END IF;

  IF (v_survivor.status='cancelled' AND v_duplicate.status='finished')
     OR (v_survivor.status='finished' AND v_duplicate.status='cancelled') THEN
    RAISE EXCEPTION 'conflicting_finished_and_cancelled_event_statuses';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.tennis_event_provider_ids d
    JOIN public.tennis_event_provider_ids s
      ON s.event_id=p_survivor_event_id AND s.provider=d.provider
    WHERE d.event_id=p_duplicate_event_id
  ) THEN
    RAISE EXCEPTION 'provider_mapping_collision_between_events';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.predictions d
    JOIN public.predictions s
      ON s.provider=d.provider
     AND s.provider_match_id=p_survivor_event_id::text
    WHERE d.provider_match_id=p_duplicate_event_id::text
  ) THEN
    RAISE EXCEPTION 'legacy_prediction_unique_constraint_conflict';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.ml_v2_predictions d
    JOIN public.ml_v2_predictions s
      ON s.event_id=p_survivor_event_id
     AND d.event_id=p_duplicate_event_id
     AND (s.model_family=d.model_family OR s.model_version=d.model_version)
  ) THEN
    RAISE EXCEPTION 'ml_prediction_unique_constraint_conflict';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM app_private.user_coupon_legs d
    JOIN app_private.user_coupon_legs s
      ON s.coupon_id=d.coupon_id AND s.market_kind=d.market_kind
    WHERE d.event_id=p_duplicate_event_id AND s.event_id=p_survivor_event_id
  ) THEN
    RAISE EXCEPTION 'coupon_leg_unique_constraint_conflict';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.prediction_archive_identity_reviews d
    JOIN public.prediction_archive_identity_reviews s
      ON s.event_id=p_survivor_event_id AND s.player_id=d.player_id
    WHERE d.event_id=p_duplicate_event_id
  ) THEN
    RAISE EXCEPTION 'archive_identity_review_unique_constraint_conflict';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.provider,m.id),'[]'::jsonb)
    INTO v_survivor_mappings
  FROM public.tennis_event_provider_ids m
  WHERE m.event_id=p_survivor_event_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.provider,m.id),'[]'::jsonb)
    INTO v_duplicate_mappings
  FROM public.tennis_event_provider_ids m
  WHERE m.event_id=p_duplicate_event_id;

  SELECT jsonb_build_object(
    'survivor_ml_v2_predictions',(
      SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb)
      FROM public.ml_v2_predictions p WHERE p.event_id=p_survivor_event_id
    ),
    'duplicate_ml_v2_predictions',(
      SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb)
      FROM public.ml_v2_predictions p WHERE p.event_id=p_duplicate_event_id
    ),
    'survivor_legacy_predictions',(
      SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb)
      FROM public.predictions p WHERE p.provider_match_id=p_survivor_event_id::text
    ),
    'duplicate_legacy_predictions',(
      SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]'::jsonb)
      FROM public.predictions p WHERE p.provider_match_id=p_duplicate_event_id::text
    ),
    'survivor_coupon_legs',(
      SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]'::jsonb)
      FROM app_private.user_coupon_legs l WHERE l.event_id=p_survivor_event_id
    ),
    'duplicate_coupon_legs',(
      SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]'::jsonb)
      FROM app_private.user_coupon_legs l WHERE l.event_id=p_duplicate_event_id
    ),
    'survivor_archive_reviews',(
      SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)
      FROM public.prediction_archive_identity_reviews r WHERE r.event_id=p_survivor_event_id
    ),
    'duplicate_archive_reviews',(
      SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)
      FROM public.prediction_archive_identity_reviews r WHERE r.event_id=p_duplicate_event_id
    ),
    'survivor_admin_reviews',(
      SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)
      FROM public.admin_event_match_reviews r
      WHERE r.decision_event_id=p_survivor_event_id OR r.candidate_event_ids ? p_survivor_event_id::text
    ),
    'duplicate_admin_reviews',(
      SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]'::jsonb)
      FROM public.admin_event_match_reviews r
      WHERE r.decision_event_id=p_duplicate_event_id OR r.candidate_event_ids ? p_duplicate_event_id::text
    )
  ) INTO v_dependencies_before;

  SELECT concat_ws(' vs ',pa.display_name,pb.display_name)
    INTO v_match_label
  FROM public.tennis_players pa,public.tennis_players pb
  WHERE pa.id=v_survivor.player_a_id AND pb.id=v_survivor.player_b_id;

  INSERT INTO public.tennis_event_merge_audit(
    batch_id,merged_at,merge_rule,match_label,survivor_event_id,removed_event_id,
    survivor_event_before,removed_event_before,mappings_before
  )
  VALUES(
    gen_random_uuid(),now(),v_merge_rule,v_match_label,p_survivor_event_id,p_duplicate_event_id,
    to_jsonb(v_survivor),to_jsonb(v_duplicate),
    jsonb_build_object(
      'survivor',v_survivor_mappings,
      'duplicate',v_duplicate_mappings,
      'shared_external_id',v_shared_external_id,
      'dependencies_before',v_dependencies_before
    )
  )
  RETURNING id INTO v_audit_id;

  UPDATE public.tennis_event_provider_ids
  SET event_id=p_survivor_event_id,mapping_method='admin_manual_merge',
      confidence=1.0,is_verified=true
  WHERE event_id=p_duplicate_event_id;

  UPDATE public.ml_v2_predictions
  SET event_id=p_survivor_event_id
  WHERE event_id=p_duplicate_event_id;

  UPDATE public.predictions
  SET provider_match_id=p_survivor_event_id::text,updated_at=now()
  WHERE provider_match_id=p_duplicate_event_id::text;

  UPDATE app_private.user_coupon_legs
  SET event_id=p_survivor_event_id
  WHERE event_id=p_duplicate_event_id;

  UPDATE public.prediction_archive_identity_reviews
  SET event_id=p_survivor_event_id,updated_at=now()
  WHERE event_id=p_duplicate_event_id;

  UPDATE public.admin_event_match_reviews
  SET decision_event_id=p_survivor_event_id,updated_at=now()
  WHERE decision_event_id=p_duplicate_event_id;

  UPDATE public.admin_event_match_reviews r
  SET candidate_event_ids=(
    SELECT COALESCE(jsonb_agg(to_jsonb(x.event_id) ORDER BY x.event_id),'[]'::jsonb)
    FROM (
      SELECT DISTINCT CASE
        WHEN value=p_duplicate_event_id::text THEN p_survivor_event_id::text
        ELSE value
      END AS event_id
      FROM jsonb_array_elements_text(r.candidate_event_ids)
    ) x
  ),updated_at=now()
  WHERE r.candidate_event_ids ? p_duplicate_event_id::text;

  -- Resolve a review only after every candidate row has collapsed to the same
  -- survivor. A three-provider collision therefore stays pending after merge 1
  -- and is approved only after the final duplicate is merged.
  UPDATE public.admin_event_match_reviews r
  SET status='approved',
      decision_event_id=p_survivor_event_id,
      decision_note='All canonical rows merged by shared event identity; tournament labels are non-authoritative',
      reviewed_by=p_actor_user_id,reviewed_at=now(),updated_at=now()
  WHERE r.status IN ('pending','deferred')
    AND r.observed_fixture->>'reason' IN ('shared_external_id_duplicate_canonical_event','same_player_pair_warsaw_date_35m_duplicate_canonical_event')
    AND jsonb_array_length(r.candidate_event_ids)=1
    AND r.candidate_event_ids @> jsonb_build_array(p_survivor_event_id::text);

  v_status := CASE
    WHEN v_survivor.status='finished' OR v_duplicate.status='finished' THEN 'finished'
    WHEN v_survivor.status='cancelled' OR v_duplicate.status='cancelled' THEN 'cancelled'
    ELSE 'scheduled'
  END;

  UPDATE public.tennis_events
  SET status=v_status,
      metadata=COALESCE(v_duplicate.metadata,'{}'::jsonb)
        || COALESCE(metadata,'{}'::jsonb)
        || jsonb_build_object(
        'last_identity_merge',jsonb_build_object(
          'audit_id',v_audit_id,
          'removed_event_id',p_duplicate_event_id,
          'merge_rule',v_merge_rule,
          'shared_external_id',v_shared_external_id
        )
      ),
      updated_at=now()
  WHERE id=p_survivor_event_id;

  DELETE FROM public.tennis_events WHERE id=p_duplicate_event_id;

  INSERT INTO public.admin_action_audit(
    actor_user_id,action,entity_type,entity_id,before_state,after_state,note
  )
  VALUES(
    p_actor_user_id,'merge','tennis_event',p_survivor_event_id::text,
    jsonb_build_object(
      'survivor_event',to_jsonb(v_survivor),
      'duplicate_event',to_jsonb(v_duplicate),
      'survivor_mappings',v_survivor_mappings,
      'duplicate_mappings',v_duplicate_mappings,
      'shared_external_id',v_shared_external_id
    ),
    jsonb_build_object(
      'survivor_event_id',p_survivor_event_id,
      'removed_event_id',p_duplicate_event_id,
      'audit_id',v_audit_id,
      'status',v_status,
      'merge_rule',v_merge_rule
    ),
    'Identity-aware admin merge; provider mappings, predictions, coupon legs and archive reviews preserved'
  );

  RETURN QUERY SELECT p_survivor_event_id,p_duplicate_event_id,v_audit_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_merge_tennis_events_by_identity(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_merge_tennis_events_by_identity(uuid,uuid,uuid) TO predyktor_user_api;
