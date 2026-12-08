-- Durable, admin-only resolution of bookmaker fixtures that cannot be
-- matched to one canonical event. Uses the existing admin_event_match_reviews
-- queue and writes both player aliases plus the provider-event mapping atomically.

CREATE OR REPLACE FUNCTION public.tennis_player_has_archive_identity(p_player_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.tennis_players p
    JOIN public.tennis_player_provider_ids pi ON pi.player_id=p.id
    JOIN public.tennis_player_aliases a ON a.player_id=p.id
    WHERE p.id=p_player_id
      AND p.merged_into_player_id IS NULL
      AND COALESCE(p.metadata->>'provisional_identity','false') <> 'true'
      AND (pi.provider='predyktor_archive' OR pi.provider LIKE 'predyktor_archive:%')
      AND (a.provider='predyktor_archive' OR a.provider LIKE 'predyktor_archive:%')
      AND a.status='confirmed'
      AND a.alias_type='display_name'
  );
$function$;

REVOKE ALL ON FUNCTION public.tennis_player_has_archive_identity(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.tennis_player_has_archive_identity(uuid) TO predyktor_user_api;


-- Preserve prior provider-event identity versions and their complete market/odds graph
-- before an administrator explicitly reassigns a reused provider event ID.
ALTER TABLE public.tennis_event_provider_ids
  ADD COLUMN IF NOT EXISTS mapping_version integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.tennis_event_provider_id_history (
  id bigserial PRIMARY KEY,
  provider_mapping_id bigint NOT NULL,
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  mapping_version integer NOT NULL,
  event_id uuid NOT NULL,
  snapshot jsonb NOT NULL,
  source_review_id bigint,
  archived_by uuid,
  archive_reason text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,provider_event_id,mapping_version)
);
CREATE INDEX IF NOT EXISTS tennis_event_provider_id_history_lookup_idx
  ON public.tennis_event_provider_id_history(provider,provider_event_id,mapping_version DESC);

REVOKE ALL ON public.tennis_event_provider_id_history FROM PUBLIC;
GRANT SELECT ON public.tennis_event_provider_id_history TO predyktor_user_api;

-- Keep every prior admin review decision when a reused provider ID is reopened.
CREATE TABLE IF NOT EXISTS public.admin_event_match_review_history (
  id bigserial PRIMARY KEY,
  review_id bigint NOT NULL,
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  previous_status text NOT NULL,
  previous_review jsonb NOT NULL,
  reopen_reason text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_event_match_review_history_lookup_idx
  ON public.admin_event_match_review_history(provider,provider_event_id,archived_at DESC);
REVOKE ALL ON public.admin_event_match_review_history FROM PUBLIC;
GRANT SELECT ON public.admin_event_match_review_history TO predyktor_user_api;

CREATE OR REPLACE FUNCTION public.admin_resolve_event_match_review(
  p_review_id bigint,
  p_player_a_id uuid,
  p_player_b_id uuid,
  p_normalized_player_a_name text,
  p_normalized_player_b_name text,
  p_actor_user_id uuid,
  p_note text DEFAULT NULL
)
RETURNS TABLE(review_id bigint, event_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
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
  -- aliases and collision checks below must follow observed names, not the
  -- arbitrary order in which the admin selected the two canonical players.
  SELECT
    (
      (
        EXISTS (
          SELECT 1 FROM public.tennis_players p
          WHERE p.id=p_player_a_id AND p.normalized_name=p_normalized_player_a_name
            AND public.tennis_player_has_archive_identity(p.id)
        ) OR EXISTS (
          SELECT 1 FROM public.tennis_player_aliases a
          WHERE a.player_id=p_player_a_id AND a.normalized_alias=p_normalized_player_a_name
            AND a.status='confirmed' AND a.alias_type='display_name'
            AND (a.provider='predyktor_archive' OR a.provider LIKE 'predyktor_archive:%')
            AND public.tennis_player_has_archive_identity(a.player_id)
        )
      )
      AND
      (
        EXISTS (
          SELECT 1 FROM public.tennis_players p
          WHERE p.id=p_player_b_id AND p.normalized_name=p_normalized_player_b_name
            AND public.tennis_player_has_archive_identity(p.id)
        ) OR EXISTS (
          SELECT 1 FROM public.tennis_player_aliases a
          WHERE a.player_id=p_player_b_id AND a.normalized_alias=p_normalized_player_b_name
            AND a.status='confirmed' AND a.alias_type='display_name'
            AND (a.provider='predyktor_archive' OR a.provider LIKE 'predyktor_archive:%')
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
            AND (a.provider='predyktor_archive' OR a.provider LIKE 'predyktor_archive:%')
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
            AND (a.provider='predyktor_archive' OR a.provider LIKE 'predyktor_archive:%')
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

  SELECT count(*)::int, min(e.id::text)::uuid
    INTO v_event_count,v_event_id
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
    );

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
$function$;

REVOKE ALL ON FUNCTION public.admin_resolve_event_match_review(bigint,uuid,uuid,text,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_resolve_event_match_review(bigint,uuid,uuid,text,text,uuid,text) TO predyktor_user_api;



CREATE OR REPLACE FUNCTION public.admin_update_event_match_review(
  p_review_id bigint,
  p_action text,
  p_normalized_player_a_name text,
  p_normalized_player_b_name text,
  p_actor_user_id uuid,
  p_note text DEFAULT NULL
)
RETURNS TABLE(review_id bigint, status text, player_reviews_created integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $function$
DECLARE
  v_review public.admin_event_match_reviews%ROWTYPE;
  v_name_a text;
  v_name_b text;
  v_next_status text;
  v_inserted integer := 0;
  v_note text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app_private.user_profiles up
    WHERE up.auth_user_id=p_actor_user_id AND up.role='admin' AND up.status='active'
  ) THEN
    RAISE EXCEPTION 'admin_required' USING ERRCODE='42501';
  END IF;
  IF p_action NOT IN ('no_candidate','reject','defer') THEN
    RAISE EXCEPTION 'invalid_event_match_review_action' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_review
  FROM public.admin_event_match_reviews
  WHERE id=p_review_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_match_review_not_found' USING ERRCODE='P0002';
  END IF;
  IF v_review.status NOT IN ('pending','deferred') THEN
    RAISE EXCEPTION 'event_match_review_not_pending' USING ERRCODE='55000';
  END IF;

  v_note := LEFT(COALESCE(NULLIF(btrim(p_note),''),CASE
    WHEN p_action='no_candidate' THEN 'No suitable canonical player candidates; sent to player identity review'
    WHEN p_action='reject' THEN 'Event match review rejected'
    ELSE 'Event match review deferred'
  END),500);

  IF p_action='no_candidate' THEN
    v_name_a := NULLIF(btrim(v_review.observed_fixture->>'participant_a_name'),'');
    v_name_b := NULLIF(btrim(v_review.observed_fixture->>'participant_b_name'),'');
    IF v_name_a IS NULL OR v_name_b IS NULL
      OR COALESCE(p_normalized_player_a_name,'')=''
      OR COALESCE(p_normalized_player_b_name,'')=''
      OR p_normalized_player_a_name=p_normalized_player_b_name THEN
      RAISE EXCEPTION 'event_match_review_missing_distinct_participant_names' USING ERRCODE='22023';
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

    UPDATE public.admin_event_match_reviews
    SET status='deferred',decision_note=v_note,reviewed_by=p_actor_user_id,
        reviewed_at=now(),updated_at=now()
    WHERE id=v_review.id;

    INSERT INTO public.tennis_player_identity_review
      (observed_name,normalized_name,provider,candidate_player_ids,source_context)
    SELECT v.observed_name,v.normalized_name,v_review.provider,'[]'::jsonb,
           jsonb_build_object(
             'reason','no_candidate_in_event_match_review',
             'source_event_review_id',v_review.id,
             'provider_event_id',v_review.provider_event_id,
             'fixture',v_review.observed_fixture
           )
    FROM (VALUES
      (v_name_a,p_normalized_player_a_name),
      (v_name_b,p_normalized_player_b_name)
    ) AS v(observed_name,normalized_name)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.tennis_player_identity_review existing
      WHERE existing.provider=v_review.provider
        AND existing.normalized_name=v.normalized_name
        AND existing.status='pending'
    );
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    v_next_status := 'deferred';
  ELSE
    v_next_status := CASE WHEN p_action='reject' THEN 'rejected' ELSE 'deferred' END;
    UPDATE public.admin_event_match_reviews
    SET status=v_next_status,decision_note=v_note,reviewed_by=p_actor_user_id,
        reviewed_at=now(),updated_at=now()
    WHERE id=v_review.id;
  END IF;

  INSERT INTO public.admin_action_audit
    (actor_user_id,action,entity_type,entity_id,before_state,after_state,note)
  VALUES
    (p_actor_user_id,p_action,'event_match_identity_review',v_review.id::text,
     jsonb_build_object('status',v_review.status),
     jsonb_build_object('status',v_next_status,'player_reviews_created',v_inserted),
     v_note);

  RETURN QUERY SELECT v_review.id,v_next_status,v_inserted;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_update_event_match_review(bigint,text,text,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_event_match_review(bigint,text,text,text,uuid,text) TO predyktor_user_api;

GRANT SELECT ON public.admin_event_match_reviews TO predyktor_user_api;
GRANT SELECT ON public.tennis_events,public.tennis_players,public.tennis_player_aliases,public.tennis_event_provider_ids TO predyktor_user_api;
