-- Canonical event creation for provider ingestion. Provider roles receive no
-- direct INSERT privilege on tennis_events; this function validates the
-- authenticated provider, validates both canonical player IDs, and creates
-- the canonical event and its provider mapping atomically.
-- Apply only after the six dedicated provider LOGIN roles exist.
CREATE OR REPLACE FUNCTION public.create_provider_canonical_event(
  p_player_a_id uuid,
  p_player_b_id uuid,
  p_scheduled_at timestamptz,
  p_tournament_name text,
  p_competition_label text,
  p_provider_event_id text,
  p_source_payload jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_actor_role text;
  v_provider text;
  v_event_id uuid;
  v_player_count integer;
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
    RAISE EXCEPTION 'provider_event_create_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF p_player_a_id IS NULL OR p_player_b_id IS NULL OR p_player_a_id = p_player_b_id
     OR NULLIF(trim(p_provider_event_id), '') IS NULL OR p_scheduled_at IS NULL THEN
    RAISE EXCEPTION 'provider_event_create_invalid_input' USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO v_player_count
    FROM public.tennis_players p
   WHERE p.id IN (p_player_a_id, p_player_b_id)
     AND p.merged_into_player_id IS NULL;
  IF v_player_count <> 2 THEN
    RAISE EXCEPTION 'provider_event_create_requires_two_active_canonical_players' USING ERRCODE = '23503';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tennis_event_provider_ids
     WHERE provider = v_provider AND provider_event_id = p_provider_event_id
  ) THEN
    RAISE EXCEPTION 'provider_event_mapping_exists_use_existing' USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tennis_events e
     WHERE ((e.player_a_id = p_player_a_id AND e.player_b_id = p_player_b_id)
         OR (e.player_a_id = p_player_b_id AND e.player_b_id = p_player_a_id))
       AND (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date =
           (p_scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
  ) THEN
    RAISE EXCEPTION 'canonical_event_duplicate_requires_resolver' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.tennis_events
    (player_a_id, player_b_id, scheduled_at, tournament_name, competition_label, status, metadata)
  VALUES
    (p_player_a_id, p_player_b_id, p_scheduled_at, p_tournament_name, p_competition_label, 'scheduled',
     COALESCE(p_source_payload, '{}'::jsonb) ||
     jsonb_build_object('canonical_event_created_by', v_provider, 'provider_event_id', p_provider_event_id))
  RETURNING id INTO v_event_id;

  INSERT INTO public.tennis_event_provider_ids
    (event_id, provider, provider_event_id, mapping_method, confidence, is_verified, raw_payload)
  VALUES
    (v_event_id, v_provider, p_provider_event_id, 'provider_fixture', 1.0, false,
     COALESCE(p_source_payload, '{}'::jsonb));

  RETURN v_event_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_provider_canonical_event(uuid, uuid, timestamptz, text, text, text, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.create_provider_canonical_event(uuid, uuid, timestamptz, text, text, text, jsonb)
TO predyktor_sts_ingest;
