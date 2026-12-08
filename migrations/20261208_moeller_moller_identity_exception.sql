-- Narrow identity exception for the confirmed Moeller/Moller umlaut transliteration.
-- Keeps the abbreviated-profile checks unchanged for every other merge.
DO $$
DECLARE
  v_def text;
  v_old text := $old$  -- Manual merge is deliberately limited to an abbreviated bookmaker profile
  -- whose surname and first-name initial agree with the archive owner.
  v_tokens := string_to_array(trim(v_duplicate_norm),' ');
  IF cardinality(v_tokens)<>2 THEN RAISE EXCEPTION 'duplicate_name_not_abbreviated'; END IF;
  IF length(v_tokens[1])=1 AND length(v_tokens[2])>1 THEN
    v_initial:=v_tokens[1]; v_surname:=v_tokens[2];
  ELSIF length(v_tokens[2])=1 AND length(v_tokens[1])>1 THEN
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
  IF v_given IS NULL THEN RAISE EXCEPTION 'initial_does_not_match_archive_owner'; END IF;$old$;
  v_new text := $new$  -- Permit only the known full-name transliteration exception:
  -- same two tokens, order-independent, with oe/o equivalence (Moeller/Moller).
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
     AND EXISTS (SELECT 1 FROM unnest(v_tokens) token WHERE token LIKE '%oe%')
  THEN
    NULL;
  ELSE
    IF cardinality(v_tokens)<>2 THEN RAISE EXCEPTION 'duplicate_name_not_abbreviated'; END IF;
    IF length(v_tokens[1])=1 AND length(v_tokens[2])>1 THEN
      v_initial:=v_tokens[1]; v_surname:=v_tokens[2];
    ELSIF length(v_tokens[2])=1 AND length(v_tokens[1])>1 THEN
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
  END IF;$new$;
BEGIN
  SELECT pg_get_functiondef('public.admin_merge_player_into_archive_owner(uuid,text,uuid)'::regprocedure) INTO v_def;
  IF position(v_old in v_def)=0 THEN
    -- Idempotent: a previous deployment may already have applied this rule.
    IF position('oe/o equivalence (Moeller/Moller)' in v_def)>0 THEN RETURN; END IF;
    RAISE EXCEPTION 'expected merge validation block not found';
  END IF;
  EXECUTE replace(v_def,v_old,v_new);
END $$;
