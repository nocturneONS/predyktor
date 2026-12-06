-- Durable canonical player merges and prevention of duplicate identities.
-- Merge tombstones are retained for auditability; application lookups must use
-- merged_into_player_id IS NULL.

ALTER TABLE tennis_players
    ADD COLUMN IF NOT EXISTS merged_into_player_id UUID
        REFERENCES tennis_players(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS tennis_players_active_name_idx
    ON tennis_players(normalized_name)
    WHERE merged_into_player_id IS NULL;

CREATE INDEX IF NOT EXISTS tennis_players_merged_into_idx
    ON tennis_players(merged_into_player_id)
    WHERE merged_into_player_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS tennis_player_identity_merges (
    id BIGSERIAL PRIMARY KEY,
    survivor_player_id UUID NOT NULL,
    merged_player_id UUID NOT NULL,
    survivor_name TEXT NOT NULL,
    merged_name TEXT NOT NULL,
    name_token_signature TEXT NOT NULL,
    approval JSONB NOT NULL,
    reference_updates JSONB NOT NULL DEFAULT '{}'::jsonb,
    merged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (survivor_player_id <> merged_player_id),
    UNIQUE (merged_player_id)
);

CREATE INDEX IF NOT EXISTS tennis_player_identity_merges_survivor_idx
    ON tennis_player_identity_merges(survivor_player_id, merged_at DESC);


-- Continuous exact-full-name reconciliation. Called by every shared resolver
-- when multiple active profiles have the same complete token multiset.
-- Exact token equality is the rule; all structural and identity conflicts fail closed.
CREATE OR REPLACE FUNCTION public.merge_exact_name_player_duplicates(p_player_ids uuid[])
RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
    v_ids uuid[];
    v_survivor uuid;
    v_duplicate uuid;
    v_signature text;
    v_current_signature text;
    v_player record;
    v_fk record;
    v_survivor_name text;
    v_duplicate_name text;
    v_updates jsonb;
    v_rows integer;
    v_conflicts integer;
    v_approval jsonb;
BEGIN
    IF p_player_ids IS NULL OR cardinality(p_player_ids) < 2 THEN
        RAISE EXCEPTION 'At least two player IDs are required for exact-name reconciliation';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtext('exact-full-name-player-merge'),
        hashtext(array_to_string(ARRAY(SELECT id::text FROM unnest(p_player_ids) id ORDER BY id::text), '|'))
    );

    SELECT array_agg(p.id ORDER BY p.created_at, p.id)
      INTO v_ids
      FROM tennis_players p
     WHERE p.id = ANY(p_player_ids)
       AND p.merged_into_player_id IS NULL;

    IF cardinality(v_ids) <> (SELECT count(DISTINCT id) FROM unnest(p_player_ids) id) THEN
        RAISE EXCEPTION 'One or more candidate profiles are missing or already merged';
    END IF;

    PERFORM 1 FROM tennis_players
     WHERE id = ANY(v_ids)
     ORDER BY id
     FOR UPDATE;

    v_signature := NULL;
    FOR v_player IN
        SELECT id, normalized_name
          FROM tennis_players
         WHERE id = ANY(v_ids)
         ORDER BY id
    LOOP
        IF v_player.normalized_name IS NULL
           OR array_length(string_to_array(trim(v_player.normalized_name), ' '), 1) < 2
           OR EXISTS (
               SELECT 1
                 FROM unnest(string_to_array(trim(v_player.normalized_name), ' ')) AS token(value)
                WHERE length(token.value) < 2
           ) THEN
            RAISE EXCEPTION 'Initials or incomplete names cannot be automatically merged';
        END IF;

        SELECT array_to_string(
                   ARRAY(SELECT value
                           FROM unnest(string_to_array(trim(v_player.normalized_name), ' ')) AS token(value)
                          ORDER BY value),
                   ' '
               )
          INTO v_current_signature;

        IF v_signature IS NULL THEN
            v_signature := v_current_signature;
        ELSIF v_signature <> v_current_signature THEN
            RAISE EXCEPTION 'Candidate profiles do not share the exact complete token signature';
        END IF;
    END LOOP;

    -- Require an actual order variation, not merely two records with the
    -- same spelling. This targets the known first-name/last-name inversion
    -- while leaving same-spelling homonyms in manual review.
    SELECT count(DISTINCT normalized_name) INTO v_conflicts
      FROM tennis_players
     WHERE id = ANY(v_ids);
    IF v_conflicts < 2 THEN
        RAISE EXCEPTION 'Exact-name duplicates have no name-order variation; manual identity review is required';
    END IF;

    SELECT count(*) INTO v_conflicts
      FROM (
          SELECT count(DISTINCT birth_date) AS n
            FROM tennis_players WHERE id = ANY(v_ids) AND birth_date IS NOT NULL
          UNION ALL
          SELECT count(DISTINCT upper(country_code)) AS n
            FROM tennis_players WHERE id = ANY(v_ids) AND country_code IS NOT NULL
          UNION ALL
          SELECT count(DISTINCT upper(handedness)) AS n
            FROM tennis_players WHERE id = ANY(v_ids) AND handedness IS NOT NULL
          UNION ALL
          SELECT count(DISTINCT height_cm) AS n
            FROM tennis_players WHERE id = ANY(v_ids) AND height_cm IS NOT NULL
      ) facts
     WHERE facts.n > 1;
    IF v_conflicts > 0 THEN
        RAISE EXCEPTION 'Conflicting verified biographical attributes prevent automatic merge';
    END IF;

    SELECT count(*) INTO v_conflicts
      FROM (
          SELECT provider, provider_player_id
            FROM tennis_player_provider_ids
           WHERE player_id = ANY(v_ids)
           GROUP BY provider, provider_player_id
          HAVING count(DISTINCT player_id) > 1
      ) collisions;
    IF v_conflicts > 0 THEN
        RAISE EXCEPTION 'Provider identity collision prevents automatic merge';
    END IF;

    SELECT count(*) INTO v_conflicts
      FROM tennis_events
     WHERE player_a_id = ANY(v_ids)
       AND player_b_id = ANY(v_ids)
       AND player_a_id <> player_b_id;
    IF v_conflicts > 0 THEN
        RAISE EXCEPTION 'Merge would turn an existing event into a player-vs-self event';
    END IF;

    SELECT count(*) INTO v_conflicts
      FROM pg_constraint con
      JOIN pg_class target ON target.oid = con.confrelid
      JOIN pg_namespace target_ns ON target_ns.oid = target.relnamespace
      JOIN pg_attribute target_att
        ON target_att.attrelid = target.oid AND target_att.attnum = con.confkey[1]
     WHERE con.contype = 'f'
       AND target_ns.nspname = 'public'
       AND target.relname = 'tennis_players'
       AND target_att.attname = 'id'
       AND array_length(con.conkey, 1) <> 1;
    IF v_conflicts > 0 THEN
        RAISE EXCEPTION 'Unsupported composite foreign keys prevent automatic merge';
    END IF;

    -- Prefer a profile already linked to the namespaced archive ID; otherwise
    -- retain the oldest profile. This preserves the established archive UUID.
    SELECT p.id, p.display_name
      INTO v_survivor, v_survivor_name
      FROM tennis_players p
     WHERE p.id = ANY(v_ids)
     ORDER BY
       CASE WHEN EXISTS (
           SELECT 1 FROM tennis_player_provider_ids pi
            WHERE pi.player_id = p.id
              AND pi.provider LIKE 'predyktor_archive:%'
       ) THEN 0 ELSE 1 END,
       p.created_at,
       p.id
     LIMIT 1;

    FOR v_player IN
        SELECT p.id, p.display_name
          FROM tennis_players p
         WHERE p.id = ANY(v_ids) AND p.id <> v_survivor
         ORDER BY p.created_at, p.id
    LOOP
        v_duplicate := v_player.id;
        v_duplicate_name := v_player.display_name;
        v_updates := '{}'::jsonb;

        DELETE FROM tennis_player_aliases d
         USING tennis_player_aliases s
         WHERE d.player_id = v_duplicate
           AND s.player_id = v_survivor
           AND d.provider IS NOT DISTINCT FROM s.provider
           AND d.normalized_alias = s.normalized_alias
           AND d.alias_type = s.alias_type;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_updates := v_updates || jsonb_build_object('public.tennis_player_aliases.deduplicated', v_rows);

        FOR v_fk IN
            SELECT ns.nspname AS table_schema, rel.relname AS table_name,
                   att.attname AS column_name
              FROM pg_constraint con
              JOIN pg_class rel ON rel.oid = con.conrelid
              JOIN pg_namespace ns ON ns.oid = rel.relnamespace
              JOIN pg_attribute att
                ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
              JOIN pg_class target ON target.oid = con.confrelid
              JOIN pg_namespace target_ns ON target_ns.oid = target.relnamespace
              JOIN pg_attribute target_att
                ON target_att.attrelid = target.oid AND target_att.attnum = con.confkey[1]
             WHERE con.contype = 'f'
               AND target_ns.nspname = 'public'
               AND target.relname = 'tennis_players'
               AND target_att.attname = 'id'
               AND array_length(con.conkey, 1) = 1
             ORDER BY ns.nspname, rel.relname, att.attname
        LOOP
            IF v_fk.table_schema = 'public'
               AND v_fk.table_name = 'tennis_players'
               AND v_fk.column_name = 'merged_into_player_id' THEN
                CONTINUE;
            END IF;

            EXECUTE format(
                'UPDATE %I.%I SET %I = $1 WHERE %I = $2',
                v_fk.table_schema, v_fk.table_name,
                v_fk.column_name, v_fk.column_name
            ) USING v_survivor, v_duplicate;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_updates := v_updates || jsonb_build_object(
                v_fk.table_schema || '.' || v_fk.table_name || '.' || v_fk.column_name,
                v_rows
            );
        END LOOP;

        UPDATE tennis_player_identity_review r
           SET candidate_player_ids = (
               SELECT COALESCE(
                   jsonb_agg(to_jsonb(candidate_id) ORDER BY candidate_id),
                   '[]'::jsonb
               )
                 FROM (
                     SELECT DISTINCT
                            CASE WHEN value = v_duplicate::text
                                 THEN v_survivor::text ELSE value END AS candidate_id
                       FROM jsonb_array_elements_text(r.candidate_player_ids)
                 ) candidates
           ),
               updated_at = now()
         WHERE r.candidate_player_ids ? v_duplicate::text;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_updates := v_updates || jsonb_build_object(
            'public.tennis_player_identity_review.candidate_player_ids', v_rows
        );

        v_approval := jsonb_build_object(
            'reviewer', 'system:exact_full_name_token_set_v1',
            'reason', 'Automatic canonical merge under the user-approved exact full-name token-set rule',
            'automatic_rule', 'exact_full_name_token_set_v1',
            'evidence', jsonb_build_array(jsonb_build_object(
                'kind', 'exact_full_name_token_set',
                'reference', v_signature
            ))
        );

        INSERT INTO tennis_player_identity_merges
            (survivor_player_id, merged_player_id, survivor_name, merged_name,
             name_token_signature, approval, reference_updates)
        VALUES
            (v_survivor, v_duplicate, v_survivor_name, v_duplicate_name,
             v_signature, v_approval, v_updates);

        UPDATE tennis_players survivor
           SET birth_date = COALESCE(survivor.birth_date, duplicate.birth_date),
               country_code = COALESCE(survivor.country_code, duplicate.country_code),
               handedness = COALESCE(survivor.handedness, duplicate.handedness),
               height_cm = COALESCE(survivor.height_cm, duplicate.height_cm),
               profile_url = COALESCE(survivor.profile_url, duplicate.profile_url),
               is_verified = survivor.is_verified OR duplicate.is_verified,
               updated_at = now()
          FROM tennis_players duplicate
         WHERE survivor.id = v_survivor
           AND duplicate.id = v_duplicate;

        UPDATE tennis_players
           SET merged_into_player_id = v_survivor,
               metadata = metadata || jsonb_build_object(
                   'merged_into_player_id', v_survivor::text,
                   'identity_merge_rule', 'exact_full_name_token_set_v1'
               ),
               updated_at = now()
         WHERE id = v_duplicate
           AND merged_into_player_id IS NULL;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Failed to tombstone duplicate player profile %', v_duplicate;
        END IF;
    END LOOP;

    RETURN v_survivor;
END;
$$;
