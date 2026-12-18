-- Stage 2 (canonical markets), step 3: first approved dictionary entries and
-- automatic, fail-closed canonical tagging of provider markets and selections.
--
-- Reviewed on 2026-12-18 against every distinct production market that the
-- classifier approves (16 provider/type/name/kind combinations, after the scope
-- clean-up in 20261218_market_kind_scope_reclassification.sql).
--
-- Rules:
--   * A market gets canonical_market_id only when an approved alias matches its
--     exact provider, type id, name and kind AND the canonical family equals the
--     classifier's approved_market_kind (two independent checks must agree).
--   * Total markets need a numeric line; otherwise they stay untagged.
--   * Over/Under selections must name the same line as the market when the label
--     carries a number. Exact set scores need a valid "a-b" value.
--   * Match-winner selections are not tagged yet (provider labels are player
--     names; side resolution stays in the existing code until reviewed).
--   * Anything unknown stays NULL. No provider write is ever rejected by this.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS tennis_event_outcomes_set_canonical ON public.tennis_event_outcomes;
--   DROP TRIGGER IF EXISTS tennis_event_markets_set_canonical ON public.tennis_event_markets;
--   UPDATE public.tennis_event_outcomes SET canonical_selection_id = NULL, canonical_selection_value = NULL, canonical_line = NULL WHERE canonical_selection_id IS NOT NULL;
--   UPDATE public.tennis_event_markets SET canonical_market_id = NULL, canonical_line = NULL WHERE canonical_market_id IS NOT NULL;
--   UPDATE public.provider_market_aliases SET mapping_status = 'deprecated' WHERE source_evidence->>'review' = 'stage2-2026-12-18';

BEGIN;

INSERT INTO public.canonical_settlement_profiles
  (settlement_profile_id, canonical_name, description, settlement_rules, source_evidence, status)
VALUES
  ('TENNIS_FULL_MATCH_PROVIDER_RULES',
   'Pełny mecz, regulamin dostawcy',
   'Rozliczenie na wyniku całego meczu. Obsługa kreczu i przerwanych meczów według regulaminu dostawcy; nie zweryfikowano jeszcze, że jest identyczna u wszystkich.',
   '{"period":"full_match","retirement":"provider_rules"}'::jsonb,
   '{"review":"stage2-2026-12-18","note":"eFortuna names its winner market (krecz=zwrot): void on retirement. Other providers not yet checked."}'::jsonb,
   'approved')
ON CONFLICT (settlement_profile_id) DO NOTHING;

INSERT INTO public.canonical_markets
  (canonical_market_id, sport, discipline, market_family, market_scope, period_type, period_number,
   settlement_profile_id, canonical_name, contract_parameters, status)
VALUES
  ('TENNIS_MATCH_WINNER',      'tennis', 'tennis', 'match_winner',  'match', 'match', NULL, 'TENNIS_FULL_MATCH_PROVIDER_RULES', 'Zwycięzca meczu', '{}'::jsonb, 'approved'),
  ('TENNIS_MATCH_TOTAL_GAMES', 'tennis', 'tennis', 'total_games',   'match', 'match', NULL, 'TENNIS_FULL_MATCH_PROVIDER_RULES', 'Suma gemów w meczu', '{"line":"canonical_line"}'::jsonb, 'approved'),
  ('TENNIS_MATCH_TOTAL_SETS',  'tennis', 'tennis', 'total_sets',    'match', 'match', NULL, 'TENNIS_FULL_MATCH_PROVIDER_RULES', 'Liczba setów w meczu', '{"line":"canonical_line"}'::jsonb, 'approved'),
  ('TENNIS_MATCH_SET_SCORE',   'tennis', 'tennis', 'correct_score', 'match', 'match', NULL, 'TENNIS_FULL_MATCH_PROVIDER_RULES', 'Wynik meczu w setach', '{}'::jsonb, 'approved')
ON CONFLICT (canonical_market_id) DO NOTHING;

INSERT INTO public.provider_market_aliases
  (provider, source_market_type_id, source_market_name, source_market_name_normalized, source_market_kind,
   source_specifier_signature, canonical_market_id, mapping_status, mapping_method, source_evidence,
   mapping_version, review_reason, reviewed_at)
SELECT v.provider, v.type_id, v.name, lower(v.name), v.kind, '{}'::jsonb, v.canonical,
       'approved', 'explicit_alias',
       '{"review":"stage2-2026-12-18","source":"production inventory of approved markets"}'::jsonb,
       COALESCE((SELECT max(x.mapping_version) FROM public.provider_market_aliases x
                 WHERE x.provider = v.provider
                   AND COALESCE(x.source_market_type_id, '') = COALESCE(v.type_id, '')
                   AND COALESCE(x.source_market_code, '') = ''
                   AND x.source_market_name = v.name
                   AND COALESCE(x.source_market_kind, '') = COALESCE(v.kind, '')
                   AND x.source_specifier_signature = '{}'::jsonb), 0) + 1,
       'Stage 2 review 2026-12-18: full-match contract, scope and settlement checked', now()
FROM (VALUES
  ('betclic',  'match_winner',   'Zwycięzca meczu',               'winner',          'TENNIS_MATCH_WINNER'),
  ('betclic',  'total_games',    'Łączna liczba gemów',           'total',           'TENNIS_MATCH_TOTAL_GAMES'),
  ('betclic',  'total_sets',     'Liczba setów',                  'total',           'TENNIS_MATCH_TOTAL_SETS'),
  ('betclic',  'exact_set_score','Wynik w setach',                'correct_score',   'TENNIS_MATCH_SET_SCORE'),
  ('betfan',   '6',              'Zwycięzca',                     '6',               'TENNIS_MATCH_WINNER'),
  ('betfan',   '47',             'Liczba gemów',                  '47',              'TENNIS_MATCH_TOTAL_GAMES'),
  ('betfan',   '174',            'Liczba setów',                  '174',             'TENNIS_MATCH_TOTAL_SETS'),
  ('efortuna', 'ufo:mtyp:0x-01', 'Zwycięzca meczu (krecz=zwrot)', 'PREMATCH',        'TENNIS_MATCH_WINNER'),
  ('lvbet',    '4162',           'Zwycięzca meczu',               'Rynki główne',    'TENNIS_MATCH_WINNER'),
  ('lvbet',    '4436',           'Mecz - Suma Gemów',             'Rynki główne',    'TENNIS_MATCH_TOTAL_GAMES'),
  ('lvbet',    '5292',           'Mecz - Suma setów',             'Rynki główne',    'TENNIS_MATCH_TOTAL_SETS'),
  ('lvbet',    '10339',          'Dokładny wynik meczu',          'Zakłady na set',  'TENNIS_MATCH_SET_SCORE'),
  ('sts',      '259',            'Zwycięzca meczu',               NULL,              'TENNIS_MATCH_WINNER'),
  ('superbet', '521',            'Zwycięzca',                     'preselected',     'TENNIS_MATCH_WINNER'),
  ('superbet', '1002',           'Liczba gemów',                  NULL,              'TENNIS_MATCH_TOTAL_GAMES'),
  ('superbet', '2392',           'Liczba setów',                  NULL,              'TENNIS_MATCH_TOTAL_SETS')
) AS v(provider, type_id, name, kind, canonical)
-- Earlier pending suggestions for the same identity stay as history; the new
-- approved row is the latest version. Re-running adds nothing, also after a
-- reviewed alias was later deprecated or corrected.
WHERE NOT EXISTS (
  SELECT 1 FROM public.provider_market_aliases x
  WHERE x.provider = v.provider
    AND COALESCE(x.source_market_type_id, '') = COALESCE(v.type_id, '')
    AND x.source_market_name = v.name
    AND COALESCE(x.source_market_kind, '') = COALESCE(v.kind, '')
    AND x.source_specifier_signature = '{}'::jsonb
    AND x.source_evidence->>'review' = 'stage2-2026-12-18'
);

CREATE OR REPLACE FUNCTION public.tennis_event_markets_set_canonical()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_provider text;
  v_count int;
  v_id text;
  v_family text;
  v_line_text text;
BEGIN
  NEW.canonical_market_id := NULL;
  NEW.canonical_line := NULL;
  IF NEW.approved_market_kind IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT provider INTO v_provider
  FROM public.tennis_event_provider_ids
  WHERE id = NEW.event_provider_id;
  IF v_provider IS NULL THEN
    RETURN NEW;
  END IF;

  WITH current_aliases AS (
    SELECT DISTINCT ON (a.provider, COALESCE(a.source_market_type_id, ''), COALESCE(a.source_market_code, ''),
                        a.source_market_name, COALESCE(a.source_market_kind, ''), a.source_specifier_signature)
           a.canonical_market_id, a.mapping_status
    FROM public.provider_market_aliases a
    WHERE a.provider = v_provider
      AND a.source_market_type_id IS NOT DISTINCT FROM NEW.market_type_id
      AND a.source_market_name = NEW.market_name
      AND a.source_market_kind IS NOT DISTINCT FROM NEW.market_kind
      AND a.source_specifier_signature = '{}'::jsonb
    ORDER BY a.provider, COALESCE(a.source_market_type_id, ''), COALESCE(a.source_market_code, ''),
             a.source_market_name, COALESCE(a.source_market_kind, ''), a.source_specifier_signature,
             a.mapping_version DESC, a.updated_at DESC, a.id DESC
  )
  SELECT count(DISTINCT ca.canonical_market_id), min(ca.canonical_market_id), min(cm.market_family)
    INTO v_count, v_id, v_family
  FROM current_aliases ca
  JOIN public.canonical_markets cm
    ON cm.canonical_market_id = ca.canonical_market_id AND cm.status = 'approved'
  WHERE ca.mapping_status = 'approved';

  IF v_count IS DISTINCT FROM 1 OR v_family IS DISTINCT FROM NEW.approved_market_kind THEN
    RETURN NEW;
  END IF;

  IF v_family IN ('total_games', 'total_sets') THEN
    v_line_text := replace(btrim(COALESCE(NEW.specifiers->>'line', '')), ',', '.');
    IF v_line_text !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' OR v_line_text::numeric <= 0 THEN
      RETURN NEW;
    END IF;
    NEW.canonical_line := v_line_text::numeric;
  END IF;

  NEW.canonical_market_id := v_id;
  RETURN NEW;
END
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
  v_name text;
  v_num text;
  v_score text[];
BEGIN
  NEW.canonical_selection_id := NULL;
  NEW.canonical_selection_value := NULL;
  NEW.canonical_line := NULL;

  SELECT canonical_market_id, canonical_line INTO v_market, v_line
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
  END IF;

  RETURN NEW;
END
$fn$;

REVOKE ALL ON FUNCTION public.tennis_event_markets_set_canonical() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tennis_event_outcomes_set_canonical() FROM PUBLIC;

DROP TRIGGER IF EXISTS tennis_event_markets_set_canonical ON public.tennis_event_markets;
CREATE TRIGGER tennis_event_markets_set_canonical
  BEFORE INSERT OR UPDATE OF approved_market_kind, market_type_id, market_name, market_kind, specifiers, event_provider_id
  ON public.tennis_event_markets
  FOR EACH ROW EXECUTE FUNCTION public.tennis_event_markets_set_canonical();

DROP TRIGGER IF EXISTS tennis_event_outcomes_set_canonical ON public.tennis_event_outcomes;
CREATE TRIGGER tennis_event_outcomes_set_canonical
  BEFORE INSERT OR UPDATE OF outcome_name, market_id
  ON public.tennis_event_outcomes
  FOR EACH ROW EXECUTE FUNCTION public.tennis_event_outcomes_set_canonical();

-- Tag existing rows (markets first, then their outcomes).
UPDATE public.tennis_event_markets
   SET approved_market_kind = approved_market_kind
 WHERE approved_market_kind IS NOT NULL;

UPDATE public.tennis_event_outcomes o
   SET outcome_name = o.outcome_name
  FROM public.tennis_event_markets m
 WHERE m.id = o.market_id
   AND m.canonical_market_id IS NOT NULL;

COMMIT;
