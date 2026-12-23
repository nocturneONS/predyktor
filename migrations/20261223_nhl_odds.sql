-- 23.12.2026: kursy NHL we wspólnej partii (decyzja właściciela). Tylko nowe tabele; tenis, piłka i NBA bez zmian.
-- Bez historii każdej zmiany: pierwszy kurs (open), bieżący i ostatni przed meczem (kurs przestaje się zmieniać po starcie).
CREATE TABLE IF NOT EXISTS public.nhl_matches (
  provider text NOT NULL, provider_match_id text NOT NULL, start_at timestamptz NOT NULL,
  home text NOT NULL CHECK (home ~ '^[A-Z]{3}$'), away text NOT NULL CHECK (away ~ '^[A-Z]{3}$' AND away <> home),
  first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_match_id)
);
CREATE INDEX IF NOT EXISTS nhl_matches_start ON public.nhl_matches (start_at);
CREATE TABLE IF NOT EXISTS public.nhl_odds (
  provider text NOT NULL, provider_match_id text NOT NULL,
  pick text NOT NULL CHECK (pick IN ('home','away','home60','draw60','away60','hcp_home','hcp_away','over','under','over60','under60')),
  line numeric(5,1), price numeric(8,3) NOT NULL CHECK (price > 1), active boolean NOT NULL DEFAULT true,
  open_line numeric(5,1), open_price numeric(8,3) NOT NULL, open_at timestamptz NOT NULL, changed_at timestamptz NOT NULL, checked_at timestamptz NOT NULL,
  PRIMARY KEY (provider, provider_match_id, pick), CHECK ((pick IN ('home','away','home60','draw60','away60')) = (line IS NULL)),
  FOREIGN KEY (provider, provider_match_id) REFERENCES public.nhl_matches ON DELETE CASCADE
);

-- p_reads: [{match:{id,start,home_code,away_code}, prices:[{pick,line|null,price}]}]. Prawa wywołującego (RLS).
CREATE OR REPLACE FUNCTION public.nhl_save_odds(p_provider text, p_reads jsonb)
 RETURNS TABLE(matches int, prices int, changed int)
 LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'pg_catalog'
AS $function$
DECLARE t timestamptz := clock_timestamp();
BEGIN
  INSERT INTO public.nhl_matches AS m (provider, provider_match_id, start_at, home, away, first_seen, last_seen)
  SELECT p_provider, r->'match'->>'id', (r->'match'->>'start')::timestamptz, r->'match'->>'home_code', r->'match'->>'away_code', t, t
  FROM jsonb_array_elements(p_reads) r
  ON CONFLICT (provider, provider_match_id) DO UPDATE SET start_at = excluded.start_at, home = excluded.home, away = excluded.away, last_seen = excluded.last_seen;
  GET DIAGNOSTICS matches = ROW_COUNT;

  SELECT count(*) INTO changed FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  LEFT JOIN public.nhl_odds o ON o.provider = p_provider AND o.provider_match_id = r->'match'->>'id' AND o.pick = x->>'pick'
  WHERE o.price IS DISTINCT FROM (x->>'price')::numeric(8,3) OR o.line IS DISTINCT FROM (x->>'line')::numeric(5,1);

  INSERT INTO public.nhl_odds AS o (provider, provider_match_id, pick, line, price, active, open_line, open_price, open_at, changed_at, checked_at)
  SELECT p_provider, r->'match'->>'id', x->>'pick', (x->>'line')::numeric, (x->>'price')::numeric, true, (x->>'line')::numeric, (x->>'price')::numeric, t, t, t
  FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  ON CONFLICT (provider, provider_match_id, pick) DO UPDATE SET active = true, checked_at = excluded.checked_at,
    changed_at = CASE WHEN o.price <> excluded.price OR o.line IS DISTINCT FROM excluded.line THEN excluded.changed_at ELSE o.changed_at END,
    price = excluded.price, line = excluded.line;
  GET DIAGNOSTICS prices = ROW_COUNT;

  UPDATE public.nhl_odds o SET active = false, checked_at = t
  WHERE o.provider = p_provider AND o.checked_at < t AND o.provider_match_id IN (SELECT r->'match'->>'id' FROM jsonb_array_elements(p_reads) r);
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION public.nhl_save_odds(text, jsonb) FROM PUBLIC;

DO $$
DECLARE p text; tab text; r text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['nhl_matches','nhl_odds'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tab);
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', tab);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', tab);
    EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', tab);
  END LOOP;
  -- Każdy bukmacher zapisuje wyłącznie własne wiersze.
  FOREACH p IN ARRAY ARRAY['sts','betfan','efortuna','lvbet','superbet','betclic'] LOOP
    r := 'predyktor_' || p || '_ingest';
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.nhl_matches, public.nhl_odds TO %I', r);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.nhl_save_odds(text, jsonb) TO %I', r);
    FOREACH tab IN ARRAY ARRAY['nhl_matches','nhl_odds'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p || '_own', tab);
      EXECUTE format('CREATE POLICY %I ON public.%I TO %I USING (provider = %L) WITH CHECK (provider = %L)', p || '_own', tab, r, p, p);
    END LOOP;
  END LOOP;
END $$;
