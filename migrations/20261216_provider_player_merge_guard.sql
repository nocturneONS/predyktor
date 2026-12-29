-- Provider-scoped SECURITY DEFINER wrapper for the exact full-name token-set
-- merge. Apply only after all six dedicated provider LOGIN roles exist and
-- their credentials are wired to their own Hyperdrive configurations.
--
-- The underlying merge remains owner-only. Provider roles receive this narrow
-- wrapper, which derives the provider from the authenticated DB role and
-- rejects caller-supplied provider mismatches.
CREATE OR REPLACE FUNCTION public.merge_exact_name_player_duplicates_for_provider(
  p_player_ids uuid[],
  p_provider text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_actor_role text;
  v_expected_provider text;
BEGIN
  v_actor_role := NULLIF(current_setting('role', true), 'none');
  IF v_actor_role IS NULL THEN
    v_actor_role := session_user;
  END IF;

  v_expected_provider := CASE v_actor_role
    WHEN 'predyktor_sts_ingest' THEN 'sts' WHEN 'predyktor_sts_ingest_login_stg' THEN 'sts' WHEN 'predyktor_sts_ingest_login_prod' THEN 'sts'
    WHEN 'predyktor_betfan_ingest' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_stg' THEN 'betfan' WHEN 'predyktor_betfan_ingest_login_prod' THEN 'betfan'
    WHEN 'predyktor_efortuna_ingest' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_stg' THEN 'efortuna' WHEN 'predyktor_efortuna_ingest_login_prod' THEN 'efortuna'
    WHEN 'predyktor_lvbet_ingest' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_stg' THEN 'lvbet' WHEN 'predyktor_lvbet_ingest_login_prod' THEN 'lvbet'
    WHEN 'predyktor_superbet_ingest' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_stg' THEN 'superbet' WHEN 'predyktor_superbet_ingest_login_prod' THEN 'superbet'
    WHEN 'predyktor_betclic_ingest' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_stg' THEN 'betclic' WHEN 'predyktor_betclic_ingest_login_prod' THEN 'betclic'
    ELSE NULL
  END;

  IF v_expected_provider IS NULL OR p_provider IS DISTINCT FROM v_expected_provider THEN
    RAISE EXCEPTION 'provider_merge_not_authorized' USING ERRCODE = '42501';
  END IF;

  IF p_player_ids IS NULL OR cardinality(p_player_ids) < 2 THEN
    RETURN NULL;
  END IF;

  RETURN public.merge_exact_name_player_duplicates(p_player_ids);
END;
$function$;

REVOKE ALL ON FUNCTION public.merge_exact_name_player_duplicates_for_provider(uuid[], text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.merge_exact_name_player_duplicates_for_provider(uuid[], text)
TO predyktor_sts_ingest, predyktor_efortuna_ingest;

-- These two providers are the only deployed adapters that perform player
-- identity resolution. Keep the read-only archive identity helper private to
-- those roles (plus the existing User API grant).
GRANT EXECUTE ON FUNCTION public.tennis_player_has_archive_identity(uuid)
TO predyktor_sts_ingest, predyktor_efortuna_ingest;
