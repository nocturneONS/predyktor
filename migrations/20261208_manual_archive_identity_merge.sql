-- Admin-approved merge for abbreviated bookmaker profiles when the selected archive ID
-- is already owned by the full canonical profile. No archive CSV data is imported.
CREATE OR REPLACE FUNCTION public.admin_merge_player_into_archive_owner(
  p_duplicate_player_id uuid,
  p_archive_player_id text,
  p_actor_user_id uuid
) RETURNS uuid
LANGUAGE plpgsql
AS $$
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
BEGIN
  IF p_duplicate_player_id IS NULL OR p_archive_player_id IS NULL OR length(trim(p_archive_player_id)) = 0 THEN
    RAISE EXCEPTION 'invalid_merge_arguments';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('manual_archive_player_merge'), hashtext(p_archive_player_id));

  SELECT p.id,p.display_name,p.normalized_name
    INTO v_survivor,v_survivor_name,v_survivor_norm
    FROM tennis_player_provider_ids i
    JOIN tennis_players p ON p.id=i.player_id
   WHERE i.provider='predyktor_archive' AND i.provider_player_id=p_archive_player_id
     AND p.merged_into_player_id IS NULL
   FOR UPDATE OF p;
  IF v_survivor IS NULL THEN RAISE EXCEPTION 'archive_id_not_assigned'; END IF;
  IF v_survivor=p_duplicate_player_id THEN RAISE EXCEPTION 'profiles_already_same'; END IF;

  SELECT display_name,normalized_name INTO v_duplicate_name,v_duplicate_norm
    FROM tennis_players WHERE id=p_duplicate_player_id AND merged_into_player_id IS NULL FOR UPDATE;
  IF v_duplicate_name IS NULL THEN RAISE EXCEPTION 'duplicate_profile_missing_or_already_merged'; END IF;

  -- Strictly require surname + first-name initial agreement with the archive owner.
  v_tokens:=string_to_array(trim(v_duplicate_norm),' ');
  IF cardinality(v_tokens)<>2 THEN RAISE EXCEPTION 'duplicate_name_not_abbreviated'; END IF;
  IF length(v_tokens[1])=1 AND length(v_tokens[2])>1 THEN
    v_initial:=v_tokens[1]; v_surname:=v_tokens[2];
  ELSIF length(v_tokens[2])=1 AND length(v_tokens[1])>1 THEN
    v_initial:=v_tokens[2]; v_surname:=v_tokens[1];
  ELSE RAISE EXCEPTION 'duplicate_name_not_abbreviated'; END IF;
  IF NOT (v_survivor_norm ~ ('(^| )'||v_surname||'( |$)')) THEN
    RAISE EXCEPTION 'surname_does_not_match_archive_owner';
  END IF;
  SELECT token INTO v_given FROM unnest(string_to_array(trim(v_survivor_norm),' ')) token
   WHERE token<>v_surname AND left(token,1)=v_initial LIMIT 1;
  IF v_given IS NULL THEN RAISE EXCEPTION 'initial_does_not_match_archive_owner'; END IF;

  IF EXISTS (
    SELECT 1 FROM tennis_player_provider_ids d
    JOIN tennis_player_provider_ids x ON x.provider=d.provider AND x.provider_player_id=d.provider_player_id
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
    SELECT 1 FROM tennis_events e
    WHERE (e.player_a_id=p_duplicate_player_id AND e.player_b_id=v_survivor)
       OR (e.player_b_id=p_duplicate_player_id AND e.player_a_id=v_survivor)
  ) THEN RAISE EXCEPTION 'duplicate_event_review_collision'; END IF;
  IF EXISTS (
    SELECT 1 FROM prediction_archive_identity_reviews d
    JOIN prediction_archive_identity_reviews s ON s.event_id=d.event_id
    WHERE d.player_id=p_duplicate_player_id AND s.player_id=v_survivor
  ) THEN RAISE EXCEPTION 'archive_review_collision'; END IF;

  DELETE FROM tennis_player_aliases d USING tennis_player_aliases s
   WHERE d.player_id=p_duplicate_player_id AND s.player_id=v_survivor
     AND d.provider IS NOT DISTINCT FROM s.provider
     AND d.normalized_alias=s.normalized_alias AND d.alias_type=s.alias_type;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('aliases_deduplicated',v_rows);

  DELETE FROM tennis_player_provider_ids d USING tennis_player_provider_ids s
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
     SET candidate_player_ids=(SELECT COALESCE(jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id),'[]'::jsonb)
       FROM (SELECT DISTINCT CASE WHEN value=p_duplicate_player_id::text THEN v_survivor::text ELSE value END candidate_id
         FROM jsonb_array_elements_text(r.candidate_player_ids)) x),updated_at=now()
   WHERE r.candidate_player_ids ? p_duplicate_player_id::text;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_updates:=v_updates||jsonb_build_object('identity_review_candidates',v_rows);

  UPDATE tennis_ranking_identity_review r
     SET candidate_player_ids=(SELECT COALESCE(jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id),'[]'::jsonb)
       FROM (SELECT DISTINCT CASE WHEN value=p_duplicate_player_id::text THEN v_survivor::text ELSE value END candidate_id
         FROM jsonb_array_elements_text(r.candidate_player_ids)) x),updated_at=now()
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
         metadata=s.metadata||d.metadata,updated_at=now()
    FROM tennis_players d WHERE s.id=v_survivor AND d.id=p_duplicate_player_id;

  INSERT INTO tennis_player_identity_merges
    (survivor_player_id,merged_player_id,survivor_name,merged_name,name_token_signature,approval,reference_updates)
  VALUES (v_survivor,p_duplicate_player_id,v_survivor_name,v_duplicate_name,
    'manual_archive_id:'||p_archive_player_id,
    jsonb_build_object('reviewer',p_actor_user_id::text,
      'reason','Admin-approved merge of abbreviated bookmaker profile into the profile owning the selected archive ID',
      'archive_player_id',p_archive_player_id,'rule','manual_abbreviated_name_archive_owner'),v_updates);

  UPDATE tennis_players
     SET merged_into_player_id=v_survivor,
         metadata=metadata||jsonb_build_object('merged_into_player_id',v_survivor::text,
           'identity_merge_rule','manual_abbreviated_name_archive_owner','archive_player_id',p_archive_player_id),
         updated_at=now()
   WHERE id=p_duplicate_player_id AND merged_into_player_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'failed_to_mark_duplicate_profile'; END IF;
  RETURN v_survivor;
END;
$$;
