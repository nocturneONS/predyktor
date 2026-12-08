-- 2026-12-08
-- Allow manual archive merges for abbreviated given names with compound surnames.
-- Event resolution accepts confirmed aliases from any provider, while retaining
-- the requirement that both selected canonical profiles have verified archive identity.
CREATE OR REPLACE FUNCTION public.admin_merge_player_into_archive_owner(p_duplicate_player_id uuid, p_archive_player_id text, p_actor_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_survivor uuid;
  v_duplicate_name text;
  v_survivor_name text;
  v_duplicate_norm text;
  v_survivor_norm text;
  v_tokens text[];
  v_surname text;
  v_initial text;
  v_given text;
  v_fk record;
  v_rows integer;
  v_updates jsonb := '{}'::jsonb;
  v_conflicts integer;
BEGIN
  IF p_duplicate_player_id IS NULL OR p_archive_player_id IS NULL OR length(trim(p_archive_player_id)) = 0 THEN
    RAISE EXCEPTION 'invalid_merge_arguments';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('manual_archive_player_merge'), hashtext(p_archive_player_id));

  SELECT p.id,p.display_name,p.normalized_name
    INTO v_survivor,v_survivor_name,v_survivor_norm
    FROM tennis_player_provider_ids i
    JOIN tennis_players p ON p.id=i.player_id
   WHERE i.provider='predyktor_archive'
     AND i.provider_player_id=p_archive_player_id
     AND p.merged_into_player_id IS NULL
   FOR UPDATE OF p;

  IF v_survivor IS NULL THEN
    RAISE EXCEPTION 'archive_id_not_assigned';
  END IF;
  IF v_survivor=p_duplicate_player_id THEN
    RAISE EXCEPTION 'profiles_already_same';
  END IF;

  SELECT display_name,normalized_name
    INTO v_duplicate_name,v_duplicate_norm
    FROM tennis_players
   WHERE id=p_duplicate_player_id AND merged_into_player_id IS NULL
   FOR UPDATE;

  IF v_duplicate_name IS NULL THEN
    RAISE EXCEPTION 'duplicate_profile_missing_or_already_merged';
  END IF;

  -- Permit one narrowly defined full-name exception: same two name tokens,
  -- order-independent, with the known oe/o transliteration (Moeller/Moller).
  -- All other full-name merges remain blocked.
  v_tokens := string_to_array(trim(v_duplicate_norm),' ');
  IF cardinality(v_tokens)=2
     AND cardinality(string_to_array(trim(v_survivor_norm),' '))=2
     AND (
       SELECT array_agg(replace(token,'oe','o') ORDER BY replace(token,'oe','o'))
       FROM unnest(v_tokens) token
     ) = (
       SELECT array_agg(replace(token,'oe','o') ORDER BY replace(token,'oe','o'))
       FROM unnest(string_to_array(trim(v_survivor_norm),' ')) token
     )
     AND EXISTS (
       SELECT 1 FROM unnest(v_tokens) token WHERE token LIKE '%oe%'
     )
  THEN
    NULL; -- explicitly approved Moeller/Moller spelling exception
  ELSE
    -- Support abbreviated given names with compound surnames, e.g.
    -- "W Rejchtman Vinciguerra" -> "William Rejchtman Vinciguerra".
    IF cardinality(v_tokens)>2 AND length(v_tokens[1])=1 THEN
      v_initial:=v_tokens[1];
      v_surname:=array_to_string(v_tokens[2:cardinality(v_tokens)],' ');
    ELSIF cardinality(v_tokens)=2 AND length(v_tokens[1])=1 AND length(v_tokens[2])>1 THEN
      v_initial:=v_tokens[1]; v_surname:=v_tokens[2];
    ELSIF cardinality(v_tokens)=2 AND length(v_tokens[2])=1 AND length(v_tokens[1])>1 THEN
      v_initial:=v_tokens[2]; v_surname:=v_tokens[1];
    ELSE
      RAISE EXCEPTION 'duplicate_name_not_abbreviated';
    END IF;
    IF NOT (v_survivor_norm ~ ('(^| )'||v_surname||'( |$)')) THEN
      RAISE EXCEPTION 'surname_does_not_match_archive_owner';
    END IF;
    SELECT token INTO v_given
      FROM unnest(string_to_array(trim(v_survivor_norm),' ')) token
     WHERE token<>v_surname AND left(token,1)=v_initial
     LIMIT 1;
    IF v_given IS NULL THEN RAISE EXCEPTION 'initial_does_not_match_archive_owner'; END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM tennis_player_provider_ids d
    JOIN tennis_player_provider_ids x
      ON x.provider=d.provider AND x.provider_player_id=d.provider_player_id
     AND x.player_id NOT IN (p_duplicate_player_id,v_survivor)
    WHERE d.player_id=p_duplicate_player_id
  ) THEN RAISE EXCEPTION 'provider_id_conflict_with_third_player'; END IF;

  IF EXISTS (
    SELECT 1 FROM tennis_players d,tennis_players s
    WHERE d.id=p_duplicate_player_id AND s.id=v_survivor
      AND ((d.birth_date IS NOT NULL AND s.birth_date IS NOT NULL AND d.birth_date<>s.birth_date)
        OR (d.country_code IS NOT NULL AND s.country_code IS NOT NULL AND upper(d.country_code)<>upper(s.country_code))
        OR (d.handedness IS NOT NULL AND s.handedness IS NOT NULL AND d.handedness<>s.handedness)
        OR (d.height_cm IS NOT NULL AND s.height_cm IS NOT NULL AND d.height_cm<>s.height_cm))
  ) THEN RAISE EXCEPTION 'player_facts_conflict'; END IF;

  IF EXISTS (
    SELECT 1 FROM tennis_events e1 JOIN tennis_events e2
      ON e1.id=e2.id
    WHERE (e1.player_a_id=p_duplicate_player_id OR e1.player_b_id=p_duplicate_player_id)
      AND (e2.player_a_id=v_survivor OR e2.player_b_id=v_survivor)
  ) THEN RAISE EXCEPTION 'duplicate_event_review_collision'; END IF;

  IF EXISTS (
    SELECT 1 FROM prediction_archive_identity_reviews d
    JOIN prediction_archive_identity_reviews s ON s.event_id=d.event_id
    WHERE d.player_id=p_duplicate_player_id AND s.player_id=v_survivor
  ) THEN RAISE EXCEPTION 'archive_review_collision'; END IF;

  -- Remove only exact duplicate aliases/provider IDs; preserve all other identifiers.
  DELETE FROM tennis_player_aliases d
   USING tennis_player_aliases s
   WHERE d.player_id=p_duplicate_player_id AND s.player_id=v_survivor
     AND d.provider IS NOT DISTINCT FROM s.provider
     AND d.normalized_alias=s.normalized_alias AND d.alias_type=s.alias_type;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('aliases_deduplicated',v_rows);

  DELETE FROM tennis_player_provider_ids d
   USING tennis_player_provider_ids s
   WHERE d.player_id=p_duplicate_player_id AND s.player_id=v_survivor
     AND d.provider=s.provider AND d.provider_player_id=s.provider_player_id;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('provider_ids_deduplicated',v_rows);

  FOR v_fk IN
    SELECT ns.nspname AS table_schema,rel.relname AS table_name,att.attname AS column_name
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid=con.conrelid
      JOIN pg_namespace ns ON ns.oid=rel.relnamespace
      JOIN pg_attribute att ON att.attrelid=con.conrelid AND att.attnum=con.conkey[1]
      JOIN pg_class target ON target.oid=con.confrelid
      JOIN pg_namespace target_ns ON target_ns.oid=target.relnamespace
      JOIN pg_attribute target_att ON target_att.attrelid=target.oid AND target_att.attnum=con.confkey[1]
     WHERE con.contype='f' AND target_ns.nspname='public'
       AND target.relname='tennis_players' AND target_att.attname='id'
       AND array_length(con.conkey,1)=1
     ORDER BY ns.nspname,rel.relname,att.attname
  LOOP
    IF v_fk.table_schema='public' AND v_fk.table_name='tennis_players'
       AND v_fk.column_name='merged_into_player_id' THEN CONTINUE; END IF;
    EXECUTE format('UPDATE %I.%I SET %I=$1 WHERE %I=$2',
      v_fk.table_schema,v_fk.table_name,v_fk.column_name,v_fk.column_name)
      USING v_survivor,p_duplicate_player_id;
    GET DIAGNOSTICS v_rows=ROW_COUNT;
    v_updates:=v_updates||jsonb_build_object(v_fk.table_schema||'.'||v_fk.table_name||'.'||v_fk.column_name,v_rows);
  END LOOP;

  UPDATE tennis_player_identity_review r
     SET candidate_player_ids=(
       SELECT COALESCE(jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id),'[]'::jsonb)
       FROM (SELECT DISTINCT CASE WHEN value=p_duplicate_player_id::text THEN v_survivor::text ELSE value END candidate_id
             FROM jsonb_array_elements_text(r.candidate_player_ids)) x),
         updated_at=now()
   WHERE r.candidate_player_ids ? p_duplicate_player_id::text;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('identity_review_candidates',v_rows);

  UPDATE tennis_ranking_identity_review r
     SET candidate_player_ids=(
       SELECT COALESCE(jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id),'[]'::jsonb)
       FROM (SELECT DISTINCT CASE WHEN value=p_duplicate_player_id::text THEN v_survivor::text ELSE value END candidate_id
             FROM jsonb_array_elements_text(r.candidate_player_ids)) x),
         updated_at=now()
   WHERE r.candidate_player_ids ? p_duplicate_player_id::text;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('ranking_review_candidates',v_rows);

  UPDATE tennis_players s
     SET birth_date=COALESCE(s.birth_date,d.birth_date),
         country_code=COALESCE(s.country_code,d.country_code),
         handedness=COALESCE(s.handedness,d.handedness),
         height_cm=COALESCE(s.height_cm,d.height_cm),
         profile_url=COALESCE(s.profile_url,d.profile_url),
         is_verified=s.is_verified OR d.is_verified,
         metadata=s.metadata||d.metadata,
         updated_at=now()
    FROM tennis_players d
   WHERE s.id=v_survivor AND d.id=p_duplicate_player_id;

  INSERT INTO tennis_player_identity_merges
    (survivor_player_id,merged_player_id,survivor_name,merged_name,name_token_signature,approval,reference_updates)
  VALUES
    (v_survivor,p_duplicate_player_id,v_survivor_name,v_duplicate_name,
     'manual_archive_id:'||p_archive_player_id,
     jsonb_build_object('reviewer',p_actor_user_id::text,'reason','Admin-approved merge of abbreviated bookmaker profile into the profile owning the selected archive ID','archive_player_id',p_archive_player_id,'rule','manual_abbreviated_name_archive_owner'),
     v_updates);

  UPDATE tennis_players
     SET merged_into_player_id=v_survivor,
         metadata=metadata||jsonb_build_object('merged_into_player_id',v_survivor::text,'identity_merge_rule','manual_abbreviated_name_archive_owner','archive_player_id',p_archive_player_id),
         updated_at=now()
   WHERE id=p_duplicate_player_id AND merged_into_player_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'failed_to_mark_duplicate_profile'; END IF;

  RETURN v_survivor;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_resolve_event_match_review(p_review_id bigint, p_player_a_id uuid, p_player_b_id uuid, p_normalized_player_a_name text, p_normalized_player_b_name text, p_actor_user_id uuid, p_note text DEFAULT NULL::text)
 RETURNS TABLE(review_id bigint, event_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'app_private'
AS $function$
DECLARE
  v_review public.admin_event_match_reviews%ROWTYPE;
  v_name_a text;
  v_name_b text;
  v_scheduled_at timestamptz;
  v_tournament text;
  v_event_id uuid;
  v_event_count integer;
  v_existing_event_id uuid;
  v_existing_mapping_id bigint;
  v_existing_mapping_version integer;
  v_mapping_snapshot jsonb;
  v_provider_collision boolean;
  v_direct_name_match boolean;
  v_reverse_name_match boolean;
  v_observed_a_player_id uuid;
  v_observed_b_player_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app_private.user_profiles up
    WHERE up.auth_user_id=p_actor_user_id AND up.role='admin' AND up.status='active'
  ) THEN
    RAISE EXCEPTION 'admin_required' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_review
  FROM public.admin_event_match_reviews
  WHERE id=p_review_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_match_review_not_found' USING ERRCODE='P0002';
  END IF;

  IF v_review.status='approved' AND v_review.decision_event_id IS NOT NULL THEN
    RETURN QUERY SELECT v_review.id,v_review.decision_event_id;
    RETURN;
  END IF;
  IF v_review.status NOT IN ('pending','deferred') THEN
    RAISE EXCEPTION 'event_match_review_not_pending' USING ERRCODE='55000';
  END IF;
  IF p_player_a_id IS NULL OR p_player_b_id IS NULL OR p_player_a_id=p_player_b_id THEN
    RAISE EXCEPTION 'invalid_canonical_player_pair' USING ERRCODE='22023';
  END IF;
  IF COALESCE(p_normalized_player_a_name,'')='' OR COALESCE(p_normalized_player_b_name,'')=''
     OR p_normalized_player_a_name=p_normalized_player_b_name THEN
    RAISE EXCEPTION 'invalid_observed_player_aliases' USING ERRCODE='22023';
  END IF;

  -- Match the selected pair against the observed provider names in either
  -- orientation. Keep the resolved participant-to-player mapping explicit:
  -- confirmed aliases from any provider and collision checks below must follow observed names, not the
  -- arbitrary order in which the admin selected the two canonical players.
  SELECT
    (
      (
        EXISTS (
          SELECT 1 FROM public.tennis_players p
          WHERE p.id=p_player_a_id AND (p.normalized_name=p_normalized_player_a_name OR public.tennis_player_matches_observed_abbreviation(p.id,p_normalized_player_a_name))
            AND public.tennis_player_has_archive_identity(p.id)
        ) OR EXISTS (
          SELECT 1 FROM public.tennis_player_aliases a
          WHERE a.player_id=p_player_a_id AND a.normalized_alias=p_normalized_player_a_name
            AND a.status='confirmed' AND a.alias_type='display_name'
            AND public.tennis_player_has_archive_identity(a.player_id)
        )
      )
      AND
      (
        EXISTS (
          SELECT 1 FROM public.tennis_players p
          WHERE p.id=p_player_b_id AND (p.normalized_name=p_normalized_player_b_name OR public.tennis_player_matches_observed_abbreviation(p.id,p_normalized_player_b_name))
            AND public.tennis_player_has_archive_identity(p.id)
        ) OR EXISTS (
          SELECT 1 FROM public.tennis_player_aliases a
          WHERE a.player_id=p_player_b_id AND a.normalized_alias=p_normalized_player_b_name
            AND a.status='confirmed' AND a.alias_type='display_name'
            AND public.tennis_player_has_archive_identity(a.player_id)
        )
      )
    ),
    (
      (
        EXISTS (
          SELECT 1 FROM public.tennis_players p
          WHERE p.id=p_player_a_id AND p.normalized_name=p_normalized_player_b_name
            AND public.tennis_player_has_archive_identity(p.id)
        ) OR EXISTS (
          SELECT 1 FROM public.tennis_player_aliases a
          WHERE a.player_id=p_player_a_id AND a.normalized_alias=p_normalized_player_b_name
            AND a.status='confirmed' AND a.alias_type='display_name'
            AND public.tennis_player_has_archive_identity(a.player_id)
        )
      )
      AND
      (
        EXISTS (
          SELECT 1 FROM public.tennis_players p
          WHERE p.id=p_player_b_id AND p.normalized_name=p_normalized_player_a_name
            AND public.tennis_player_has_archive_identity(p.id)
        ) OR EXISTS (
          SELECT 1 FROM public.tennis_player_aliases a
          WHERE a.player_id=p_player_b_id AND a.normalized_alias=p_normalized_player_a_name
            AND a.status='confirmed' AND a.alias_type='display_name'
            AND public.tennis_player_has_archive_identity(a.player_id)
        )
      )
    )
  INTO v_direct_name_match,v_reverse_name_match;

  IF NOT (v_direct_name_match OR v_reverse_name_match) THEN
    RAISE EXCEPTION 'observed_names_do_not_match_selected_players' USING ERRCODE='23514';
  END IF;

  IF v_direct_name_match THEN
    v_observed_a_player_id := p_player_a_id;
    v_observed_b_player_id := p_player_b_id;
  ELSE
    v_observed_a_player_id := p_player_b_id;
    v_observed_b_player_id := p_player_a_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM regexp_split_to_table(p_normalized_player_a_name,'[[:space:]]+') token
    WHERE length(token)>1 AND token NOT IN ('typ','type','player','zawodnik','zawodniczka','winner','loser')
  ) OR NOT EXISTS (
    SELECT 1 FROM regexp_split_to_table(p_normalized_player_b_name,'[[:space:]]+') token
    WHERE length(token)>1 AND token NOT IN ('typ','type','player','zawodnik','zawodniczka','winner','loser')
  ) THEN
    RAISE EXCEPTION 'generic_bookmaker_placeholder' USING ERRCODE='22023';
  END IF;

  v_name_a := NULLIF(btrim(v_review.observed_fixture->>'participant_a_name'),'');
  v_name_b := NULLIF(btrim(v_review.observed_fixture->>'participant_b_name'),'');
  v_scheduled_at := NULLIF(v_review.observed_fixture->>'scheduled_at','')::timestamptz;
  v_tournament := NULLIF(btrim(v_review.observed_fixture->>'tournament_name'),'');
  IF v_name_a IS NULL OR v_name_b IS NULL OR v_scheduled_at IS NULL THEN
    RAISE EXCEPTION 'event_match_review_missing_required_context' USING ERRCODE='22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.tennis_players WHERE id=p_player_a_id AND merged_into_player_id IS NULL)
     OR NOT EXISTS (SELECT 1 FROM public.tennis_players WHERE id=p_player_b_id AND merged_into_player_id IS NULL) THEN
    RAISE EXCEPTION 'canonical_player_not_active' USING ERRCODE='22023';
  END IF;
  IF NOT public.tennis_player_has_archive_identity(p_player_a_id)
     OR NOT public.tennis_player_has_archive_identity(p_player_b_id) THEN
    RAISE EXCEPTION 'canonical_player_not_archive_backed' USING ERRCODE='22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tennis_player_aliases a
    JOIN public.tennis_players p ON p.id=a.player_id
    WHERE a.normalized_alias=p_normalized_player_a_name
      AND a.status IN ('confirmed','active')
      AND a.player_id<>v_observed_a_player_id
      AND p.merged_into_player_id IS NULL
  ) OR EXISTS (
    SELECT 1 FROM public.tennis_player_aliases a
    JOIN public.tennis_players p ON p.id=a.player_id
    WHERE a.normalized_alias=p_normalized_player_b_name
      AND a.status IN ('confirmed','active')
      AND a.player_id<>v_observed_b_player_id
      AND p.merged_into_player_id IS NULL
  ) THEN
    RAISE EXCEPTION 'player_alias_collision' USING ERRCODE='23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tennis_player_aliases a
    WHERE a.normalized_alias=p_normalized_player_a_name
      AND a.player_id=v_observed_b_player_id
      AND a.status IN ('confirmed','active')
  ) OR EXISTS (
    SELECT 1 FROM public.tennis_player_aliases a
    WHERE a.normalized_alias=p_normalized_player_b_name
      AND a.player_id=v_observed_a_player_id
      AND a.status IN ('confirmed','active')
  ) THEN
    RAISE EXCEPTION 'player_alias_pair_collision' USING ERRCODE='23505';
  END IF;

  WITH candidate_events AS MATERIALIZED (
    SELECT e.id,
           abs(extract(epoch FROM (e.scheduled_at-v_scheduled_at))) AS time_delta_seconds
    FROM public.tennis_events e
    WHERE e.status='scheduled'
    AND (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date=
        (v_scheduled_at AT TIME ZONE 'Europe/Warsaw')::date
    AND ((e.player_a_id=p_player_a_id AND e.player_b_id=p_player_b_id)
      OR (e.player_a_id=p_player_b_id AND e.player_b_id=p_player_a_id))
    AND (
      NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(v_review.candidate_event_ids) candidate(id)
      )
      OR v_review.candidate_event_ids @> to_jsonb(ARRAY[e.id::text])
    )
    AND (
      v_tournament IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM regexp_split_to_table(lower(regexp_replace(v_tournament,'[^a-z0-9]+',' ','g')),'[[:space:]]+') tournament_token(token)
        WHERE length(tournament_token.token)>1
          AND tournament_token.token NOT IN (
            'atp','wta','itf','challenger','chall','tour','tennis','men','women','singles',
            'singiel','korty','court','hard','clay','grass','indoor','outdoor','twarde',
            'ziemne','trawiaste','qualification','qualifications','qualifying','qualifier',
            'qualifiers','kwalifikacje','kwalifikacja','main','draw','live','watch','stream'
          )
      )
      OR (
        COALESCE(e.tournament_name,'')<>''
        AND (
          regexp_replace(lower(e.tournament_name),'[^a-z0-9]+','','g')
            LIKE '%' || regexp_replace(lower(v_tournament),'[^a-z0-9]+','','g') || '%'
          OR regexp_replace(lower(v_tournament),'[^a-z0-9]+','','g')
            LIKE '%' || regexp_replace(lower(e.tournament_name),'[^a-z0-9]+','','g') || '%'
          OR EXISTS (
            SELECT 1
            FROM regexp_split_to_table(lower(regexp_replace(e.tournament_name,'[^a-z0-9]+',' ','g')),'[[:space:]]+') et(token)
            JOIN regexp_split_to_table(lower(regexp_replace(v_tournament,'[^a-z0-9]+',' ','g')),'[[:space:]]+') ot(token)
              USING (token)
            WHERE length(et.token)>=5
              AND et.token NOT IN ('challenger','tournament','tennis','qualifying','singles','atp','wta','itf')
          )
        )
      )
    )
  ), best_candidate AS (
    SELECT id,time_delta_seconds,min(time_delta_seconds) OVER () AS best_delta
    FROM candidate_events
  )
  SELECT count(*)::int, min(id::text)::uuid
    INTO v_event_count,v_event_id
  FROM best_candidate
  WHERE time_delta_seconds=best_delta
    AND time_delta_seconds<=90*60;

  IF v_event_count<>1 OR v_event_id IS NULL THEN
    RAISE EXCEPTION 'canonical_event_pair_not_unique_for_date_and_tournament' USING ERRCODE='23514';
  END IF;

  SELECT ep.id,ep.event_id,ep.mapping_version
    INTO v_existing_mapping_id,v_existing_event_id,v_existing_mapping_version
  FROM public.tennis_event_provider_ids ep
  WHERE ep.provider=v_review.provider AND ep.provider_event_id=v_review.provider_event_id
  FOR UPDATE;

  IF v_existing_event_id IS NOT NULL AND v_existing_event_id<>v_event_id THEN
    SELECT jsonb_build_object(
      'provider_mapping',to_jsonb(ep),
      'canonical_event',(SELECT to_jsonb(e) FROM public.tennis_events e WHERE e.id=ep.event_id),
      'markets',COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'market',to_jsonb(m),
            'outcomes',COALESCE((
              SELECT jsonb_agg(
                jsonb_build_object(
                  'outcome',to_jsonb(o),
                  'odds_history',COALESCE((
                    SELECT jsonb_agg(to_jsonb(h) ORDER BY h.observed_at,h.id)
                    FROM public.tennis_event_odds_history h WHERE h.outcome_id=o.id
                  ),'[]'::jsonb)
                ) ORDER BY o.id
              )
              FROM public.tennis_event_outcomes o WHERE o.market_id=m.id
            ),'[]'::jsonb)
          ) ORDER BY m.id
        )
        FROM public.tennis_event_markets m WHERE m.event_provider_id=ep.id
      ),'[]'::jsonb)
    ) INTO v_mapping_snapshot
    FROM public.tennis_event_provider_ids ep
    WHERE ep.id=v_existing_mapping_id;

    INSERT INTO public.tennis_event_provider_id_history
      (provider_mapping_id,provider,provider_event_id,mapping_version,event_id,snapshot,source_review_id,archived_by,archive_reason)
    VALUES
      (v_existing_mapping_id,v_review.provider,v_review.provider_event_id,
       COALESCE(v_existing_mapping_version,1),v_existing_event_id,v_mapping_snapshot,
       v_review.id,p_actor_user_id,'admin_review_reassignment');

    -- Markets/outcomes/odds history are now durably preserved in the version
    -- snapshot. Remove the active graph so it cannot appear under the new event.
    DELETE FROM public.tennis_event_markets WHERE event_provider_id=v_existing_mapping_id;

    UPDATE public.tennis_event_provider_ids
    SET event_id=v_event_id,mapping_version=COALESCE(mapping_version,1)+1,
        mapping_method='admin_manual_identity_review',confidence=1,is_verified=true,
        raw_payload=v_review.observed_fixture,last_seen_at=now()
    WHERE id=v_existing_mapping_id;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.tennis_event_provider_ids ep
    WHERE ep.event_id=v_event_id AND ep.provider=v_review.provider
      AND ep.provider_event_id<>v_review.provider_event_id
  ) INTO v_provider_collision;
  IF v_provider_collision THEN
    RAISE EXCEPTION 'event_already_has_another_fixture_from_provider' USING ERRCODE='23505';
  END IF;

  -- Do not promote initials-only provider spellings into global aliases.
  -- The verified provider-event mapping below remains durable for this exact
  -- fixture ID and is reused only while its participant pair/date are unchanged.
  INSERT INTO public.tennis_player_aliases
    (player_id,alias,normalized_alias,provider,alias_type,confidence,status,is_verified)
  SELECT alias_rows.player_id,alias_rows.alias,alias_rows.normalized_alias,
         v_review.provider,'display_name',1,'confirmed',true
  FROM (VALUES
    (v_observed_a_player_id,v_name_a,p_normalized_player_a_name),
    (v_observed_b_player_id,v_name_b,p_normalized_player_b_name)
  ) AS alias_rows(player_id,alias,normalized_alias)
  WHERE NOT EXISTS (
    SELECT 1 FROM regexp_split_to_table(alias_rows.normalized_alias,'[[:space:]]+') token
    WHERE length(token)=1
  )
  ON CONFLICT (player_id,provider,normalized_alias,alias_type)
  DO UPDATE SET alias=EXCLUDED.alias,confidence=1,status='confirmed',is_verified=true;

  INSERT INTO public.tennis_event_provider_ids
    (event_id,provider,provider_event_id,mapping_method,confidence,is_verified,raw_payload,last_seen_at)
  VALUES
    (v_event_id,v_review.provider,v_review.provider_event_id,'admin_manual_identity_review',1,true,v_review.observed_fixture,now())
  ON CONFLICT (provider,provider_event_id)
  DO UPDATE SET event_id=EXCLUDED.event_id,mapping_method=EXCLUDED.mapping_method,
                confidence=1,is_verified=true,raw_payload=EXCLUDED.raw_payload,last_seen_at=now();

  UPDATE public.admin_event_match_reviews
  SET status='approved',decision_event_id=v_event_id,
      decision_note=LEFT(COALESCE(p_note,'Manual player identity match approved'),500),
      reviewed_by=p_actor_user_id,reviewed_at=now(),updated_at=now()
  WHERE id=v_review.id;

  INSERT INTO public.admin_action_audit
    (actor_user_id,action,entity_type,entity_id,before_state,after_state,note)
  VALUES
    (p_actor_user_id,'approve','event_match_identity_review',v_review.id::text,
     jsonb_build_object('status',v_review.status,'candidate_event_ids',v_review.candidate_event_ids),
     jsonb_build_object('status','approved','event_id',v_event_id,
       'selected_player_a_id',p_player_a_id,'selected_player_b_id',p_player_b_id,
       'participant_a_player_id',v_observed_a_player_id,
       'participant_b_player_id',v_observed_b_player_id,
       'participant_a_alias',v_name_a,'participant_b_alias',v_name_b),
     LEFT(COALESCE(p_note,'Manual player identity match approved'),500));

  RETURN QUERY SELECT v_review.id,v_event_id;
END;
$function$
;
