-- 23.12.2026: piłka nożna we wspólnym mechanizmie kursów (decyzja właściciela). Tylko nowe tabele; tenis bez zmian.
CREATE TABLE IF NOT EXISTS public.football_matches (
  provider text NOT NULL, provider_match_id text NOT NULL, league text NOT NULL, tournament text NOT NULL,
  start_at timestamptz NOT NULL, home text NOT NULL, away text NOT NULL,
  first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_match_id)
);
CREATE INDEX IF NOT EXISTS football_matches_start ON public.football_matches (start_at);
CREATE TABLE IF NOT EXISTS public.football_odds (
  provider text NOT NULL, provider_match_id text NOT NULL,
  pick text NOT NULL CHECK (pick IN ('home','draw','away','over25','under25','btts_yes','btts_no')),
  price numeric(8,3) NOT NULL CHECK (price > 1), active boolean NOT NULL DEFAULT true,
  open_price numeric(8,3) NOT NULL, open_at timestamptz NOT NULL, changed_at timestamptz NOT NULL, checked_at timestamptz NOT NULL,
  PRIMARY KEY (provider, provider_match_id, pick),
  FOREIGN KEY (provider, provider_match_id) REFERENCES public.football_matches ON DELETE CASCADE
);
-- Tylko zmiany kursu, nie każdy odczyt.
CREATE TABLE IF NOT EXISTS public.football_odds_history (
  provider text NOT NULL, provider_match_id text NOT NULL, pick text NOT NULL, price numeric(8,3) NOT NULL, observed_at timestamptz NOT NULL,
  PRIMARY KEY (provider, provider_match_id, pick, observed_at),
  FOREIGN KEY (provider, provider_match_id) REFERENCES public.football_matches ON DELETE CASCADE
);
-- Wyniki i statystyki do modelu (API-Football), dopisywane przez pipeline.
CREATE TABLE IF NOT EXISTS public.football_results (
  source text NOT NULL, source_match_id text NOT NULL, league text NOT NULL, match_date date NOT NULL, home text NOT NULL, away text NOT NULL,
  hg smallint NOT NULL, ag smallint NOT NULL, hs smallint, "as" smallint, hst smallint, ast smallint, fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, source_match_id)
);

-- p_reads: [{match:{id,league,tournament,start,home,away}, prices:[{pick,price|null}]}]. Prawa wywołującego (RLS).
CREATE OR REPLACE FUNCTION public.football_save_odds(p_provider text, p_reads jsonb)
 RETURNS TABLE(matches int, prices int, changed int)
 LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'pg_catalog'
AS $function$
DECLARE t timestamptz := clock_timestamp();
BEGIN
  INSERT INTO public.football_matches AS m (provider, provider_match_id, league, tournament, start_at, home, away, first_seen, last_seen)
  SELECT p_provider, r->'match'->>'id', r->'match'->>'league', r->'match'->>'tournament', (r->'match'->>'start')::timestamptz, r->'match'->>'home', r->'match'->>'away', t, t
  FROM jsonb_array_elements(p_reads) r
  ON CONFLICT (provider, provider_match_id) DO UPDATE SET league = excluded.league, tournament = excluded.tournament,
    start_at = excluded.start_at, home = excluded.home, away = excluded.away, last_seen = excluded.last_seen;
  GET DIAGNOSTICS matches = ROW_COUNT;

  -- Historia przed aktualizacją kursu bieżącego, bo porównuje się z poprzednim.
  INSERT INTO public.football_odds_history (provider, provider_match_id, pick, price, observed_at)
  SELECT p_provider, r->'match'->>'id', x->>'pick', (x->>'price')::numeric(8,3), t
  FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  LEFT JOIN public.football_odds o ON o.provider = p_provider AND o.provider_match_id = r->'match'->>'id' AND o.pick = x->>'pick'
  WHERE x->>'price' IS NOT NULL AND o.price IS DISTINCT FROM (x->>'price')::numeric(8,3);
  GET DIAGNOSTICS changed = ROW_COUNT;

  INSERT INTO public.football_odds AS o (provider, provider_match_id, pick, price, active, open_price, open_at, changed_at, checked_at)
  SELECT p_provider, r->'match'->>'id', x->>'pick', (x->>'price')::numeric, true, (x->>'price')::numeric, t, t, t
  FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x WHERE x->>'price' IS NOT NULL
  ON CONFLICT (provider, provider_match_id, pick) DO UPDATE SET active = true, checked_at = excluded.checked_at,
    changed_at = CASE WHEN o.price <> excluded.price THEN excluded.changed_at ELSE o.changed_at END, price = excluded.price;
  GET DIAGNOSTICS prices = ROW_COUNT;

  UPDATE public.football_odds o SET active = false, checked_at = t
  WHERE o.provider = p_provider AND o.checked_at < t AND o.provider_match_id IN (SELECT r->'match'->>'id' FROM jsonb_array_elements(p_reads) r);
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION public.football_save_odds(text, jsonb) FROM PUBLIC;

DO $$
DECLARE p text; tab text; r text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['football_matches','football_odds','football_odds_history','football_results'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tab);
  END LOOP;
  -- Każdy bukmacher zapisuje wyłącznie własne wiersze.
  FOREACH p IN ARRAY ARRAY['sts','betfan','efortuna','lvbet','superbet','betclic'] LOOP
    r := 'predyktor_' || p || '_ingest';
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.football_matches, public.football_odds TO %I', r);
    EXECUTE format('GRANT SELECT, INSERT ON public.football_odds_history TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.football_save_odds(text, jsonb) TO %I', r);
    FOREACH tab IN ARRAY ARRAY['football_matches','football_odds','football_odds_history'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p || '_own', tab);
      EXECUTE format('CREATE POLICY %I ON public.%I TO %I USING (provider = %L) WITH CHECK (provider = %L)', p || '_own', tab, r, p, p);
    END LOOP;
  END LOOP;
  -- Pipeline czyta kursy i dopisuje wyniki; panel admina tylko czyta.
  FOREACH tab IN ARRAY ARRAY['football_matches','football_odds','football_odds_history','football_results'] LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', tab);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', tab);
    EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', tab);
  END LOOP;
END $$;
GRANT INSERT, UPDATE ON public.football_results TO predyktor_pipeline;
DROP POLICY IF EXISTS pipeline_insert ON public.football_results;
CREATE POLICY pipeline_insert ON public.football_results FOR INSERT TO predyktor_pipeline WITH CHECK (true);
DROP POLICY IF EXISTS pipeline_update ON public.football_results;
CREATE POLICY pipeline_update ON public.football_results FOR UPDATE TO predyktor_pipeline USING (true) WITH CHECK (true);
