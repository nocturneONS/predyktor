-- Audited manual merge for exact cross-scope ATP archive identity collisions.
-- This migration only installs a guarded function. It does NOT execute any merges.
--
-- The allowlist below contains the 12 archive IDs explicitly reviewed and approved
-- by the project owner on 2026-12-13. Exact archive ID equality is the identity
-- proof; names are deliberately not used as a matching predicate.
--
-- Survivor policy:
--   1. Keep the profile carrying the sole STS provider ID, when exactly one exists.
--   2. Otherwise keep the ATP-scoped archive profile.
-- Conflicting country codes are preserved in the audit/metadata. The survivor's
-- country_code remains authoritative; no country value is silently overwritten.

CREATE OR REPLACE FUNCTION public.admin_merge_player_archive_scope_collision(
  p_archive_player_id text,
  p_actor_user_id uuid
)
RETURNS TABLE(
  archive_player_id text,
  survivor_player_id uuid,
  merged_player_id uuid,
  country_conflict boolean,
  audit_id bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $function$
DECLARE
  v_generic_player_id uuid;
  v_scoped_player_id uuid;
  v_survivor_id uuid;
  v_duplicate_id uuid;
  v_survivor public.tennis_players%ROWTYPE;
  v_duplicate public.tennis_players%ROWTYPE;
  v_sts_owner_count integer;
  v_country_conflict boolean := false;
  v_country_evidence jsonb := '[]'::jsonb;
  v_before_state jsonb;
  v_updates jsonb := '{}'::jsonb;
  v_fk record;
  v_rows integer;
  v_audit_id bigint;
BEGIN
  IF p_archive_player_id IS NULL OR btrim(p_archive_player_id) = ''
     OR p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_archive_scope_merge_arguments';
  END IF;

  -- Fixed allowlist: this function cannot be used as a generic identity merge.
  IF p_archive_player_id <> ALL(ARRAY[
    'A0IY','H0CD','T0BW','B0V0','D0LJ','EA31',
    'F09J','P0FU','P0MS','PF65','R0IU','U134'
  ]::text[]) THEN
    RAISE EXCEPTION 'archive_id_not_in_owner_approved_collision_allowlist';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM app_private.user_profiles
     WHERE auth_user_id = p_actor_user_id
       AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('archive_scope_player_merge|' || p_archive_player_id, 0)
  );

  -- Require exactly one generic and one ATP-scoped active mapping.
  SELECT pi.player_id
    INTO v_generic_player_id
    FROM public.tennis_player_provider_ids pi
    JOIN public.tennis_players p ON p.id = pi.player_id
   WHERE pi.provider = 'predyktor_archive'
     AND pi.provider_player_id = p_archive_player_id
     AND p.merged_into_player_id IS NULL;

  IF v_generic_player_id IS NULL THEN
    RAISE EXCEPTION 'generic_archive_profile_missing_or_already_merged';
  END IF;

  SELECT pi.player_id
    INTO v_scoped_player_id
    FROM public.tennis_player_provider_ids pi
    JOIN public.tennis_players p ON p.id = pi.player_id
   WHERE pi.provider = 'predyktor_archive:atp'
     AND pi.provider_player_id = p_archive_player_id
     AND p.merged_into_player_id IS NULL;

  IF v_scoped_player_id IS NULL THEN
    RAISE EXCEPTION 'atp_scoped_archive_profile_missing_or_already_merged';
  END IF;

  IF v_generic_player_id = v_scoped_player_id THEN
    RAISE EXCEPTION 'archive_scope_profiles_already_same';
  END IF;

  IF (
    SELECT count(DISTINCT pi.player_id)
      FROM public.tennis_player_provider_ids pi
     WHERE pi.provider_player_id = p_archive_player_id
       AND pi.provider IN ('predyktor_archive','predyktor_archive:atp')
  ) <> 2 THEN
    RAISE EXCEPTION 'archive_id_has_unexpected_number_of_canonical_profiles';
  END IF;

  PERFORM 1
    FROM public.tennis_players
   WHERE id IN (v_generic_player_id, v_scoped_player_id)
   ORDER BY id
   FOR UPDATE;

  SELECT count(DISTINCT pi.player_id)
    INTO v_sts_owner_count
    FROM public.tennis_player_provider_ids pi
   WHERE pi.player_id IN (v_generic_player_id, v_scoped_player_id)
     AND pi.provider = 'sts';

  IF v_sts_owner_count > 1 THEN
    RAISE EXCEPTION 'multiple_sts_seeded_profiles_for_archive_collision';
  ELSIF v_sts_owner_count = 1 THEN
    SELECT pi.player_id
      INTO v_survivor_id
      FROM public.tennis_player_provider_ids pi
     WHERE pi.player_id IN (v_generic_player_id, v_scoped_player_id)
       AND pi.provider = 'sts'
     LIMIT 1;
  ELSE
    v_survivor_id := v_scoped_player_id;
  END IF;

  v_duplicate_id := CASE
    WHEN v_survivor_id = v_generic_player_id THEN v_scoped_player_id
    ELSE v_generic_player_id
  END;

  SELECT * INTO v_survivor
    FROM public.tennis_players
   WHERE id = v_survivor_id
   FOR UPDATE;

  SELECT * INTO v_duplicate
    FROM public.tennis_players
   WHERE id = v_duplicate_id
   FOR UPDATE;

  IF v_survivor.id IS NULL OR v_duplicate.id IS NULL THEN
    RAISE EXCEPTION 'archive_scope_player_profile_not_found';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.tennis_player_identity_merges m
     WHERE m.merged_player_id = v_duplicate_id
  ) THEN
    RAISE EXCEPTION 'duplicate_player_already_has_identity_merge_audit';
  END IF;

  -- Hard conflicts remain blocked. Country is the sole explicitly approved
  -- exception among these 12, and is preserved as conflicting evidence.
  IF v_survivor.birth_date IS NOT NULL AND v_duplicate.birth_date IS NOT NULL
     AND v_survivor.birth_date <> v_duplicate.birth_date THEN
    RAISE EXCEPTION 'player_birth_date_conflict';
  END IF;

  IF v_survivor.handedness IS NOT NULL AND v_duplicate.handedness IS NOT NULL
     AND upper(v_survivor.handedness) <> upper(v_duplicate.handedness) THEN
    RAISE EXCEPTION 'player_handedness_conflict';
  END IF;

  IF v_survivor.height_cm IS NOT NULL AND v_duplicate.height_cm IS NOT NULL
     AND v_survivor.height_cm <> v_duplicate.height_cm THEN
    RAISE EXCEPTION 'player_height_conflict';
  END IF;

  v_country_conflict :=
    v_survivor.country_code IS NOT NULL
    AND v_duplicate.country_code IS NOT NULL
    AND upper(v_survivor.country_code) <> upper(v_duplicate.country_code);

  IF v_country_conflict THEN
    v_country_evidence := jsonb_build_array(
      jsonb_build_object(
        'player_id',v_survivor.id,
        'display_name',v_survivor.display_name,
        'country_code',upper(v_survivor.country_code),
        'archive_scope',CASE
          WHEN v_survivor.id=v_generic_player_id THEN 'predyktor_archive'
          ELSE 'predyktor_archive:atp'
        END
      ),
      jsonb_build_object(
        'player_id',v_duplicate.id,
        'display_name',v_duplicate.display_name,
        'country_code',upper(v_duplicate.country_code),
        'archive_scope',CASE
          WHEN v_duplicate.id=v_generic_player_id THEN 'predyktor_archive'
          ELSE 'predyktor_archive:atp'
        END
      )
    );
  END IF;

  -- Do not merge two profiles that both participate in the same event:
  -- that would turn the fixture into a player-vs-self event.
  IF EXISTS (
    SELECT 1
      FROM public.tennis_events e
     WHERE (e.player_a_id=v_survivor_id AND e.player_b_id=v_duplicate_id)
        OR (e.player_a_id=v_duplicate_id AND e.player_b_id=v_survivor_id)
  ) THEN
    RAISE EXCEPTION 'both_player_profiles_appear_in_same_event';
  END IF;

  -- The generic FK mover below only handles single-column references. Refuse
  -- the merge if the schema contains any composite FK to tennis_players.id.
  IF EXISTS (
    SELECT 1
      FROM pg_constraint con
      JOIN pg_class target ON target.oid=con.confrelid
      JOIN pg_namespace target_ns ON target_ns.oid=target.relnamespace
      JOIN pg_attribute target_att ON target_att.attrelid=target.oid AND target_att.attnum=con.confkey[1]
     WHERE con.contype='f'
       AND target_ns.nspname='public'
       AND target.relname='tennis_players'
       AND target_att.attname='id'
       AND array_length(con.conkey,1) <> 1
  ) THEN
    RAISE EXCEPTION 'composite_foreign_key_to_tennis_players_requires_manual_migration';
  END IF;

  -- Preserve every provider identity. A provider ID already owned by a third
  -- player is a hard collision, not something this merge may repair.
  IF EXISTS (
    SELECT 1
      FROM public.tennis_player_provider_ids d
      JOIN public.tennis_player_provider_ids x
        ON x.provider=d.provider
       AND x.provider_player_id=d.provider_player_id
       AND x.player_id NOT IN (v_survivor_id,v_duplicate_id)
     WHERE d.player_id=v_duplicate_id
  ) THEN
    RAISE EXCEPTION 'provider_id_conflict_with_third_player';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.prediction_archive_identity_reviews d
      JOIN public.prediction_archive_identity_reviews s
        ON s.event_id=d.event_id
       AND s.player_id=v_survivor_id
     WHERE d.player_id=v_duplicate_id
  ) THEN
    RAISE EXCEPTION 'archive_identity_review_unique_constraint_conflict';
  END IF;

  v_before_state := jsonb_build_object(
    'archive_player_id',p_archive_player_id,
    'survivor',to_jsonb(v_survivor),
    'duplicate',to_jsonb(v_duplicate),
    'generic_archive_profile_id',v_generic_player_id,
    'atp_scoped_archive_profile_id',v_scoped_player_id,
    'survivor_policy',CASE
      WHEN v_sts_owner_count=1 THEN 'sole_sts_seeded_profile'
      ELSE 'atp_scoped_archive_profile'
    END,
    'provider_ids',(
      SELECT COALESCE(jsonb_agg(to_jsonb(pi) ORDER BY pi.provider,pi.provider_player_id),'[]'::jsonb)
        FROM public.tennis_player_provider_ids pi
       WHERE pi.player_id IN (v_survivor_id,v_duplicate_id)
    ),
    'aliases',(
      SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.provider,a.normalized_alias),'[]'::jsonb)
        FROM public.tennis_player_aliases a
       WHERE a.player_id IN (v_survivor_id,v_duplicate_id)
    ),
    'country_conflict',v_country_conflict,
    'country_conflict_evidence',v_country_evidence
  );

  -- Remove only exact duplicate aliases before moving the remaining aliases.
  DELETE FROM public.tennis_player_aliases d
   USING public.tennis_player_aliases s
   WHERE d.player_id=v_duplicate_id
     AND s.player_id=v_survivor_id
     AND d.provider IS NOT DISTINCT FROM s.provider
     AND d.normalized_alias=s.normalized_alias
     AND d.alias_type=s.alias_type;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('aliases_deduplicated',v_rows);

  -- Remove only exact duplicate provider IDs before moving the rest.
  DELETE FROM public.tennis_player_provider_ids d
   USING public.tennis_player_provider_ids s
   WHERE d.player_id=v_duplicate_id
     AND s.player_id=v_survivor_id
     AND d.provider=s.provider
     AND d.provider_player_id=s.provider_player_id;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('provider_ids_deduplicated',v_rows);

  -- Rewrite every single-column FK that targets tennis_players.id. A uniqueness
  -- conflict aborts the transaction instead of dropping or overwriting data.
  FOR v_fk IN
    SELECT ns.nspname AS table_schema,
           rel.relname AS table_name,
           att.attname AS column_name
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid=con.conrelid
      JOIN pg_namespace ns ON ns.oid=rel.relnamespace
      JOIN pg_attribute att ON att.attrelid=con.conrelid AND att.attnum=con.conkey[1]
      JOIN pg_class target ON target.oid=con.confrelid
      JOIN pg_namespace target_ns ON target_ns.oid=target.relnamespace
      JOIN pg_attribute target_att ON target_att.attrelid=target.oid AND target_att.attnum=con.confkey[1]
     WHERE con.contype='f'
       AND target_ns.nspname='public'
       AND target.relname='tennis_players'
       AND target_att.attname='id'
       AND array_length(con.conkey,1)=1
     ORDER BY ns.nspname,rel.relname,att.attname
  LOOP
    IF v_fk.table_schema='public'
       AND v_fk.table_name='tennis_players'
       AND v_fk.column_name='merged_into_player_id' THEN
      CONTINUE;
    END IF;

    EXECUTE format(
      'UPDATE %I.%I SET %I=$1 WHERE %I=$2',
      v_fk.table_schema,v_fk.table_name,v_fk.column_name,v_fk.column_name
    ) USING v_survivor_id,v_duplicate_id;

    GET DIAGNOSTICS v_rows=ROW_COUNT;
    v_updates:=v_updates||jsonb_build_object(
      v_fk.table_schema||'.'||v_fk.table_name||'.'||v_fk.column_name,
      v_rows
    );
  END LOOP;

  -- Candidate arrays are JSON references rather than FKs.
  UPDATE public.tennis_player_identity_review r
     SET candidate_player_ids=(
       SELECT COALESCE(jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id),'[]'::jsonb)
         FROM (
           SELECT DISTINCT CASE
             WHEN value=v_duplicate_id::text THEN v_survivor_id::text
             ELSE value
           END AS candidate_id
             FROM jsonb_array_elements_text(r.candidate_player_ids)
         ) x
     ),
     updated_at=now()
   WHERE r.candidate_player_ids ? v_duplicate_id::text;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('tennis_player_identity_review_candidates',v_rows);

  UPDATE public.tennis_ranking_identity_review r
     SET candidate_player_ids=(
       SELECT COALESCE(jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id),'[]'::jsonb)
         FROM (
           SELECT DISTINCT CASE
             WHEN value=v_duplicate_id::text THEN v_survivor_id::text
             ELSE value
           END AS candidate_id
             FROM jsonb_array_elements_text(r.candidate_player_ids)
         ) x
     ),
     updated_at=now()
   WHERE r.candidate_player_ids ? v_duplicate_id::text;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('tennis_ranking_identity_review_candidates',v_rows);

  -- Preserve all non-conflicting facts and ranking data. In the B0V0 case,
  -- survivor.country_code is intentionally retained and both country claims
  -- are stored in the audit evidence and survivor metadata.
  UPDATE public.tennis_players s
     SET birth_date=COALESCE(s.birth_date,d.birth_date),
         country_code=COALESCE(s.country_code,d.country_code),
         handedness=COALESCE(s.handedness,d.handedness),
         height_cm=COALESCE(s.height_cm,d.height_cm),
         profile_url=COALESCE(s.profile_url,d.profile_url),
         active_ranking=COALESCE(s.active_ranking,d.active_ranking),
         previous_ranking=COALESCE(s.previous_ranking,d.previous_ranking),
         ranking_tour=COALESCE(s.ranking_tour,d.ranking_tour),
         is_verified=s.is_verified OR d.is_verified,
         metadata=d.metadata||s.metadata||jsonb_build_object(
           'last_archive_scope_identity_merge',jsonb_build_object(
             'archive_player_id',p_archive_player_id,
             'merged_player_id',v_duplicate_id,
             'merge_rule','owner_approved_exact_archive_scope_collision_v1',
             'country_conflict',v_country_conflict,
             'country_conflict_evidence',v_country_evidence
           )
         ),
         updated_at=now()
    FROM public.tennis_players d
   WHERE s.id=v_survivor_id
     AND d.id=v_duplicate_id;

  INSERT INTO public.tennis_player_identity_merges(
    survivor_player_id,merged_player_id,survivor_name,merged_name,
    name_token_signature,approval,reference_updates
  )
  VALUES(
    v_survivor_id,v_duplicate_id,v_survivor.display_name,v_duplicate.display_name,
    'manual_archive_scope_collision:ATP:'||p_archive_player_id,
    jsonb_build_object(
      'reviewer',p_actor_user_id::text,
      'reason','Owner-confirmed exact cross-scope archive identity collision',
      'rule','owner_approved_exact_archive_scope_collision_v1',
      'archive_player_id',p_archive_player_id,
      'user_confirmation','All 12 exact archive-ID pairs were explicitly confirmed as correct matches by the project owner on 2026-12-13.',
      'survivor_policy',CASE
        WHEN v_sts_owner_count=1 THEN 'sole_sts_seeded_profile'
        ELSE 'atp_scoped_archive_profile'
      END,
      'country_conflict',v_country_conflict,
      'country_conflict_evidence',v_country_evidence
    ),
    v_updates||jsonb_build_object('before_state',v_before_state)
  )
  RETURNING id INTO v_audit_id;

  UPDATE public.tennis_players
     SET merged_into_player_id=v_survivor_id,
         metadata=metadata||jsonb_build_object(
           'merged_into_player_id',v_survivor_id::text,
           'identity_merge_rule','owner_approved_exact_archive_scope_collision_v1',
           'archive_player_id',p_archive_player_id
         ),
         updated_at=now()
   WHERE id=v_duplicate_id
     AND merged_into_player_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'failed_to_mark_duplicate_player_profile';
  END IF;

  RETURN QUERY SELECT
    p_archive_player_id,v_survivor_id,v_duplicate_id,v_country_conflict,v_audit_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_merge_player_archive_scope_collision(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_merge_player_archive_scope_collision(text,uuid) TO predyktor_user_api;
