-- Provider-scoped event mapping writes.
-- Provider roles must not INSERT/UPDATE tennis_event_provider_ids directly:
-- that would let a compromised adapter attach its provider ID to an arbitrary
-- canonical event. This function validates the role, player pair, Warsaw date,
-- provider collision and any existing mapping before writing the mapping row.
-- Apply after the six dedicated provider LOGIN roles exist.
CREATE OR REPLACE FUNCTION public.upsert_provider_event_mapping(
  p_event_id uuid,
  p_provider_event_id text,
  p_player_ids uuid[],
  p_scheduled_at timestamptz,
  p_mapping jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_actor_role text;
  v_provider text;
  v_event_a uuid;
  v_event_b uuid;
  v_event_time timestamptz;
  v_existing_event uuid;
  v_existing_a uuid;
  v_existing_b uuid;
  v_existing_time timestamptz;
  v_mapping_id bigint;
  v_method text;
  v_confidence numeric;
  v_verified boolean;
  v_raw jsonb;
  v_target_shared boolean;
BEGIN
  v_actor_role := NULLIF(current_setting('role', true), 'none');
  IF v_actor_role IS NULL THEN
    v_actor_role := session_user;
  END IF;

  v_provider := CASE v_actor_role
    WHEN 'predyktor_sts_ingest' THEN 'sts' WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts'
    WHEN 'predyktor_betfan_ingest' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan'
    WHEN 'predyktor_efortuna_ingest' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna'
    WHEN 'predyktor_lvbet_ingest' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet'
    WHEN 'predyktor_superbet_ingest' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet'
    WHEN 'predyktor_betclic_ingest' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic'
    ELSE NULL
  END;
  IF v_provider IS NULL THEN
    RAISE EXCEPTION 'provider_mapping_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF p_event_id IS NULL OR NULLIF(trim(p_provider_event_id), '') IS NULL
     OR p_scheduled_at IS NULL OR p_player_ids IS NULL
     OR cardinality(p_player_ids) <> 2
     OR p_mapping IS NULL OR jsonb_typeof(p_mapping) <> 'object' THEN
    RAISE EXCEPTION 'provider_mapping_invalid_input' USING ERRCODE = '22023';
  END IF;
  IF p_player_ids[1] = p_player_ids[2] THEN
    RAISE EXCEPTION 'provider_mapping_duplicate_player_ids' USING ERRCODE = '22023';
  END IF;

  v_method := COALESCE(NULLIF(p_mapping->>'mapping_method', ''), 'provider_fixture');
  IF v_method NOT IN (
    'provider_fixture', 'provider_id', 'two_player_pair', 'two_player_pair_extended_time',
    'two_player_pair_extended_time_relinked', 'external_event_id',
    'two_player_names_context', 'two_player_names_external_id',
    'two_player_names_context_relinked', 'admin_manual_identity_review',
    'one_player_context', 'created'
  ) THEN
    RAISE EXCEPTION 'provider_mapping_method_invalid' USING ERRCODE = '22023';
  END IF;
  v_confidence := COALESCE(NULLIF(p_mapping->>'confidence', '')::numeric, 1.0);
  IF v_confidence < 0 OR v_confidence > 1 THEN
    RAISE EXCEPTION 'provider_mapping_confidence_invalid' USING ERRCODE = '22023';
  END IF;
  v_verified := COALESCE((p_mapping->>'is_verified')::boolean, false);
  v_raw := COALESCE(p_mapping->'raw_payload', '{}'::jsonb);
  IF jsonb_typeof(v_raw) <> 'object' THEN
    RAISE EXCEPTION 'provider_mapping_payload_must_be_object' USING ERRCODE = '22023';
  END IF;

  SELECT e.player_a_id, e.player_b_id, e.scheduled_at
    INTO v_event_a, v_event_b, v_event_time
    FROM public.tennis_events e
   WHERE e.id = p_event_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'canonical_event_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.tennis_event_provider_ids ep
     WHERE ep.event_id = p_event_id AND ep.provider <> v_provider
  ) INTO v_target_shared;

  IF v_target_shared AND
     (v_event_time AT TIME ZONE 'Europe/Warsaw')::date <>
     (p_scheduled_at AT TIME ZONE 'Europe/Warsaw')::date THEN
    RAISE EXCEPTION 'provider_mapping_event_date_mismatch' USING ERRCODE = '23514';
  END IF;

  IF NOT (
    (v_event_a = p_player_ids[1] AND v_event_b = p_player_ids[2]) OR
    (v_event_a = p_player_ids[2] AND v_event_b = p_player_ids[1])
  ) THEN
    RAISE EXCEPTION 'provider_mapping_player_pair_mismatch' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tennis_event_provider_ids ep
     WHERE ep.event_id = p_event_id
       AND ep.provider = v_provider
       AND ep.provider_event_id <> p_provider_event_id
  ) THEN
    RAISE EXCEPTION 'canonical_event_provider_collision' USING ERRCODE = '23505';
  END IF;

  SELECT id, event_id INTO v_mapping_id, v_existing_event
    FROM public.tennis_event_provider_ids
   WHERE provider = v_provider AND provider_event_id = p_provider_event_id
   FOR UPDATE;

  IF FOUND AND v_existing_event <> p_event_id THEN
    SELECT e.player_a_id, e.player_b_id, e.scheduled_at
      INTO v_existing_a, v_existing_b, v_existing_time
      FROM public.tennis_events e
     WHERE e.id = v_existing_event
     FOR UPDATE;

    IF EXISTS (
      SELECT 1 FROM public.tennis_event_provider_ids other
       WHERE other.event_id = v_existing_event AND other.provider <> v_provider
    ) THEN
      RAISE EXCEPTION 'provider_mapping_relink_source_is_shared' USING ERRCODE = '42501';
    END IF;

    IF NOT (
      (v_existing_a = v_event_a AND v_existing_b = v_event_b) OR
      (v_existing_a = v_event_b AND v_existing_b = v_event_a)
    ) OR
       (v_existing_time AT TIME ZONE 'Europe/Warsaw')::date <>
       (v_event_time AT TIME ZONE 'Europe/Warsaw')::date THEN
      RAISE EXCEPTION 'provider_mapping_relink_identity_mismatch' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.tennis_event_provider_ids
    (event_id, provider, provider_event_id, provider_category_id, provider_tournament_id,
     provider_slug, source_url, mapping_method, confidence, is_verified, raw_payload, last_seen_at)
  VALUES
    (p_event_id, v_provider, p_provider_event_id, p_mapping->>'provider_category_id',
     p_mapping->>'provider_tournament_id', p_mapping->>'provider_slug', p_mapping->>'source_url',
     v_method, v_confidence, v_verified, v_raw, now())
  ON CONFLICT(provider, provider_event_id) DO UPDATE SET
    event_id = EXCLUDED.event_id,
    provider_category_id = EXCLUDED.provider_category_id,
    provider_tournament_id = EXCLUDED.provider_tournament_id,
    provider_slug = EXCLUDED.provider_slug,
    source_url = EXCLUDED.source_url,
    mapping_method = EXCLUDED.mapping_method,
    confidence = EXCLUDED.confidence,
    is_verified = EXCLUDED.is_verified,
    raw_payload = EXCLUDED.raw_payload,
    last_seen_at = now()
  RETURNING id INTO v_mapping_id;

  RETURN v_mapping_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.upsert_provider_event_mapping(uuid, text, uuid[], timestamptz, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.upsert_provider_event_mapping(uuid, text, uuid[], timestamptz, jsonb)
TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest,
   predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;

REVOKE INSERT, UPDATE, DELETE ON public.tennis_event_provider_ids
FROM predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest,
     predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
GRANT SELECT ON public.tennis_event_provider_ids
TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest,
   predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
