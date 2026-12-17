-- Narrow provider-authorized writes to canonical event metadata.
-- Apply only after all six dedicated provider LOGIN roles exist and their
-- separate Hyperdrive credentials are configured.
CREATE OR REPLACE FUNCTION public.update_provider_event_metadata(
  p_event_id uuid,
  p_scheduled_at timestamptz,
  p_tournament_name text,
  p_competition_label text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_actor_role text;
  v_provider text;
  v_shared boolean;
  v_current_scheduled_at timestamptz;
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
    RAISE EXCEPTION 'provider_event_metadata_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.tennis_event_provider_ids
    WHERE event_id = p_event_id AND provider = v_provider
  ) THEN
    RAISE EXCEPTION 'provider_event_metadata_requires_own_mapping' USING ERRCODE = '42501';
  END IF;

  SELECT e.scheduled_at INTO v_current_scheduled_at
    FROM public.tennis_events e WHERE e.id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'canonical_event_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.tennis_event_provider_ids ep
    WHERE ep.event_id = p_event_id AND ep.provider <> v_provider
  ) INTO v_shared;

  -- A provider may not shift a cross-provider canonical event to a different
  -- Warsaw calendar day on its own. That change must go through identity review.
  IF v_shared AND
     (p_scheduled_at AT TIME ZONE 'Europe/Warsaw')::date <>
     (v_current_scheduled_at AT TIME ZONE 'Europe/Warsaw')::date THEN
    RAISE EXCEPTION 'provider_shared_event_schedule_date_conflict' USING ERRCODE = '23514';
  END IF;

  UPDATE public.tennis_events
     SET scheduled_at = CASE WHEN v_shared
                             THEN GREATEST(scheduled_at, p_scheduled_at)
                             ELSE p_scheduled_at END,
         tournament_name = CASE WHEN v_shared
                                THEN COALESCE(tournament_name, p_tournament_name)
                                ELSE COALESCE(p_tournament_name, tournament_name) END,
         competition_label = CASE WHEN v_shared
                                  THEN COALESCE(competition_label, p_competition_label)
                                  ELSE COALESCE(p_competition_label, competition_label) END,
         updated_at = now()
   WHERE id = p_event_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.update_provider_event_metadata(uuid, timestamptz, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.update_provider_event_metadata(uuid, timestamptz, text, text)
TO predyktor_sts_ingest, predyktor_betfan_ingest, predyktor_efortuna_ingest,
   predyktor_lvbet_ingest, predyktor_superbet_ingest, predyktor_betclic_ingest;
