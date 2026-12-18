-- Stage 2 (canonical markets), step 4: tag match-winner selections with the
-- canonical participant (PARTICIPANT_A / PARTICIPANT_B = tennis_events.player_a_id
-- / player_b_id) and canonical_subject_player_id.
--
-- Provider labels are player names (STS "Kicker Nicolas", Betclic "Nicolas Kicker",
-- Superbet "Nicolas Kicker wygra", eFortuna "1" with longName "Boscardin Dias P.").
-- Provider position is NOT used: a provider's "home" is not our player A.
--
-- A label matches a player when every label token matches a player token
-- (each full token consumes one equal player token; each initial then consumes a
-- different remaining player token with that first letter) and at least one full
-- token matched. Confirmed, unambiguous player aliases count as names too. Order does not matter, diacritics are folded.
-- The selection is tagged only when the label matches exactly one of the two
-- players. Anything else stays NULL.
--
-- Rollback: re-run 20261218_canonical_market_aliases_and_resolution.sql's
-- outcome function definition, then
--   UPDATE public.tennis_event_outcomes SET canonical_selection_id = NULL, canonical_subject_player_id = NULL
--    WHERE canonical_selection_id IN ('PARTICIPANT_A','PARTICIPANT_B');

BEGIN;

CREATE OR REPLACE FUNCTION public.canonical_name_tokens(p_name text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $fn$
  SELECT COALESCE(array_agg(t), ARRAY[]::text[])
  FROM regexp_split_to_table(
         translate(lower(COALESCE(p_name, '')),
                   'ąćęłńóśźżáàâäãåčďéèêëěíìîïňñòôöõřšťúùûüůýÿžçđőűøæßğışţșț',
                   'acelnoszzaaaaaacdeeeeeiiiinnoooorstuuuuuyyzcdouoasgistst'),
         '[^a-z0-9]+') AS t
  WHERE t <> ''
$fn$;

CREATE OR REPLACE FUNCTION public.canonical_label_matches_player(p_label text, p_player text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  v_label text[] := public.canonical_name_tokens(p_label);
  v_remaining text[] := public.canonical_name_tokens(p_player);
  v_token text;
  v_pos int;
  v_full int := 0;
BEGIN
  IF cardinality(v_label) = 0 OR cardinality(v_remaining) = 0 THEN
    RETURN false;
  END IF;
  -- Full tokens first; each consumes one player token.
  FOREACH v_token IN ARRAY v_label LOOP
    CONTINUE WHEN length(v_token) < 2;
    v_pos := array_position(v_remaining, v_token);
    IF v_pos IS NULL THEN
      RETURN false;
    END IF;
    v_remaining := v_remaining[:v_pos - 1] || v_remaining[v_pos + 1:];
    v_full := v_full + 1;
  END LOOP;
  IF v_full = 0 THEN
    RETURN false;
  END IF;
  -- Initials must each match a different, still unused player token.
  FOREACH v_token IN ARRAY v_label LOOP
    CONTINUE WHEN length(v_token) <> 1;
    SELECT i INTO v_pos FROM generate_subscripts(v_remaining, 1) AS i
     WHERE left(v_remaining[i], 1) = v_token ORDER BY i LIMIT 1;
    IF v_pos IS NULL THEN
      RETURN false;
    END IF;
    v_remaining := v_remaining[:v_pos - 1] || v_remaining[v_pos + 1:];
  END LOOP;
  RETURN true;
END
$fn$;

-- Display name or any confirmed alias that belongs to this player only
-- (same rule as src/prediction_v2/inference.py).
CREATE OR REPLACE FUNCTION public.canonical_label_matches_participant(p_label text, p_player_id uuid, p_display_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, public
AS $fn$
  SELECT public.canonical_label_matches_player(p_label, p_display_name)
      OR EXISTS (
           SELECT 1
           FROM public.tennis_player_aliases a
           WHERE a.player_id = p_player_id
             AND a.status = 'confirmed'
             AND NOT EXISTS (
               SELECT 1 FROM public.tennis_player_aliases ca
               JOIN public.tennis_players cp ON cp.id = ca.player_id
               WHERE ca.normalized_alias = a.normalized_alias AND ca.status = 'confirmed'
                 AND ca.player_id <> a.player_id AND cp.merged_into_player_id IS NULL)
             AND public.canonical_label_matches_player(p_label, a.normalized_alias))
$fn$;

CREATE OR REPLACE FUNCTION public.tennis_event_outcomes_set_canonical()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_market text;
  v_line numeric;
  v_event_provider bigint;
  v_name text;
  v_num text;
  v_score text[];
  v_label text;
  v_a uuid;
  v_b uuid;
  v_a_name text;
  v_b_name text;
  v_match_a boolean;
  v_match_b boolean;
BEGIN
  NEW.canonical_selection_id := NULL;
  NEW.canonical_selection_value := NULL;
  NEW.canonical_line := NULL;
  NEW.canonical_subject_player_id := NULL;

  SELECT canonical_market_id, canonical_line, event_provider_id INTO v_market, v_line, v_event_provider
  FROM public.tennis_event_markets
  WHERE id = NEW.market_id;
  IF v_market IS NULL THEN
    RETURN NEW;
  END IF;

  v_name := lower(btrim(COALESCE(NEW.outcome_name, '')));

  IF v_market IN ('TENNIS_MATCH_TOTAL_GAMES', 'TENNIS_MATCH_TOTAL_SETS') THEN
    IF v_line IS NULL THEN
      RETURN NEW;
    END IF;
    v_num := replace(substring(v_name from '([0-9]{1,3}(?:[.,][0-9]{1,2})?)'), ',', '.');
    IF v_num IS NOT NULL AND v_num::numeric <> v_line THEN
      RETURN NEW;
    END IF;
    IF v_name ~ '^(powyżej|over)([^a-ząćęłńóśźż]|$)' THEN
      NEW.canonical_selection_id := 'OVER';
    ELSIF v_name ~ '^(poniżej|under)([^a-ząćęłńóśźż]|$)' THEN
      NEW.canonical_selection_id := 'UNDER';
    END IF;
  ELSIF v_market = 'TENNIS_MATCH_SET_SCORE' THEN
    v_score := regexp_match(v_name, '^([0-3])\s*[-:]\s*([0-3])$');
    IF v_score IS NOT NULL AND v_score[1] <> v_score[2] THEN
      NEW.canonical_selection_id := 'EXACT_SCORE';
      NEW.canonical_selection_value := v_score[1] || '-' || v_score[2];
    END IF;
  ELSIF v_market = 'TENNIS_MATCH_WINNER' THEN
    v_label := NULLIF(btrim(NEW.raw_payload->>'longName'), '');
    IF v_label IS NULL THEN
      v_label := regexp_replace(btrim(COALESCE(NEW.outcome_name, '')), '\s+wygra$', '', 'i');
    END IF;
    IF v_label IS NULL OR v_label ~ '^\s*[0-9xX]*\s*$' THEN
      RETURN NEW;
    END IF;

    SELECT e.player_a_id, e.player_b_id, pa.display_name, pb.display_name
      INTO v_a, v_b, v_a_name, v_b_name
    FROM public.tennis_event_provider_ids ep
    JOIN public.tennis_events e ON e.id = ep.event_id
    LEFT JOIN public.tennis_players pa ON pa.id = e.player_a_id
    LEFT JOIN public.tennis_players pb ON pb.id = e.player_b_id
    WHERE ep.id = v_event_provider;
    IF v_a IS NULL OR v_b IS NULL OR v_a = v_b THEN
      RETURN NEW;
    END IF;

    v_match_a := public.canonical_label_matches_participant(v_label, v_a, v_a_name);
    v_match_b := public.canonical_label_matches_participant(v_label, v_b, v_b_name);
    IF v_match_a AND NOT v_match_b THEN
      NEW.canonical_selection_id := 'PARTICIPANT_A';
      NEW.canonical_subject_player_id := v_a;
    ELSIF v_match_b AND NOT v_match_a THEN
      NEW.canonical_selection_id := 'PARTICIPANT_B';
      NEW.canonical_subject_player_id := v_b;
    END IF;
  END IF;

  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.tennis_event_outcomes_set_canonical() FROM PUBLIC;

UPDATE public.tennis_event_outcomes o
   SET outcome_name = o.outcome_name
  FROM public.tennis_event_markets m
 WHERE m.id = o.market_id
   AND m.canonical_market_id = 'TENNIS_MATCH_WINNER';

COMMIT;
