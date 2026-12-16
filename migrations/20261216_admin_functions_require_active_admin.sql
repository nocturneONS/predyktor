-- Require an active administrator inside the database security boundary.
-- The User API already rejects suspended/deleted profiles; this adds defense in depth
-- for direct execution of these SECURITY DEFINER functions.
DO $migration$
DECLARE
  v record;
  v_oid oid;
  v_def text;
  v_needle text;
  v_replacement text;
BEGIN
  FOR v IN
    SELECT *
    FROM (VALUES
      ('public.admin_merge_player_archive_scope_collision(text,uuid)'::text,
       'admin_merge_player_archive_scope_collision'::text),
      ('public.admin_merge_tennis_events(uuid,uuid,uuid)'::text,
       'admin_merge_tennis_events'::text),
      ('public.admin_merge_tennis_events_by_identity(uuid,uuid,uuid)'::text,
       'admin_merge_tennis_events_by_identity'::text)
    ) AS targets(signature, function_name)
  LOOP
    v_oid := to_regprocedure(v.signature);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'required function missing: %', v.signature;
    END IF;

    v_def := pg_get_functiondef(v_oid);
    IF v_def ~* 'status[[:space:]]*=[[:space:]]*''active''' THEN
      CONTINUE;
    END IF;

    IF v.function_name = 'admin_merge_player_archive_scope_collision' THEN
      v_needle := 'WHERE auth_user_id = p_actor_user_id' || E'\\n' ||
                  '       AND role = ''admin''';
      v_replacement := 'WHERE auth_user_id = p_actor_user_id' || E'\\n' ||
                       '       AND role = ''admin''' || E'\\n' ||
                       '       AND status = ''active''';
    ELSE
      v_needle := 'WHERE auth_user_id=p_actor_user_id AND role=''admin''';
      v_replacement := 'WHERE auth_user_id=p_actor_user_id AND role=''admin'' AND status=''active''';
    END IF;

    IF position(v_needle IN v_def) = 0 THEN
      RAISE EXCEPTION 'expected admin guard not found in %', v.function_name;
    END IF;

    EXECUTE replace(v_def, v_needle, v_replacement);
  END LOOP;
END
$migration$;

-- Post-condition: all three functions must enforce active admin status.
DO $verify$
DECLARE
  v_signature text;
  v_oid oid;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'public.admin_merge_player_archive_scope_collision(text,uuid)',
    'public.admin_merge_tennis_events(uuid,uuid,uuid)',
    'public.admin_merge_tennis_events_by_identity(uuid,uuid,uuid)'
  ]
  LOOP
    v_oid := to_regprocedure(v_signature);
    IF v_oid IS NULL OR pg_get_functiondef(v_oid) !~* 'status[[:space:]]*=[[:space:]]*''active''' THEN
      RAISE EXCEPTION 'active-admin guard verification failed: %', v_signature;
    END IF;
  END LOOP;
END
$verify$;
