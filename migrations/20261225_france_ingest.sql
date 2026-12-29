-- 25.12.2026: kursy francuskich bukmacherów w tych samych tabelach co polskie (decyzja właściciela, 09:31). Tylko dodaje obiekty.
-- Rola może zapisywać wyłącznie firmy z końcówką _fr. Login tworzy osobny przebieg (provision-france.yml), bez hasła w repozytorium.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'predyktor_france_ingest') THEN CREATE ROLE predyktor_france_ingest NOLOGIN; END IF; END $$;

-- Tenis bukmacherów spoza Polski: pierwszy i bieżący kurs, jak w NBA i CS2. Polski katalog tenisa (tennis_event_*) bez zmian.
CREATE TABLE IF NOT EXISTS public.tennis_book_matches (
  provider text NOT NULL, provider_match_id text NOT NULL, start_at timestamptz NOT NULL, tournament text NOT NULL,
  home text NOT NULL, away text NOT NULL CHECK (away <> home), first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_match_id)
);
CREATE INDEX IF NOT EXISTS tennis_book_matches_start ON public.tennis_book_matches (start_at);
CREATE TABLE IF NOT EXISTS public.tennis_book_odds (
  provider text NOT NULL, provider_match_id text NOT NULL,
  pick text NOT NULL CHECK (pick IN ('home','away','games_over','games_under','sets_over','sets_under','sets_hcp_home','sets_hcp_away') OR pick ~ '^score_[0-3]_[0-3]$'), line numeric(4,1) NOT NULL,
  price numeric(8,3) NOT NULL CHECK (price > 1), active boolean NOT NULL DEFAULT true, open_price numeric(8,3) NOT NULL,
  open_at timestamptz NOT NULL, changed_at timestamptz NOT NULL, checked_at timestamptz NOT NULL,
  PRIMARY KEY (provider, provider_match_id, pick, line), CHECK ((pick IN ('home','away') OR pick LIKE 'score%') = (line = 0)),
  FOREIGN KEY (provider, provider_match_id) REFERENCES public.tennis_book_matches ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION public.tennis_book_save_odds(p_provider text, p_reads jsonb)
 RETURNS TABLE(matches int, prices int, changed int)
 LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'pg_catalog'
AS $function$
DECLARE t timestamptz := clock_timestamp();
BEGIN
  INSERT INTO public.tennis_book_matches AS m (provider, provider_match_id, start_at, tournament, home, away, first_seen, last_seen)
  SELECT p_provider, r->'match'->>'id', (r->'match'->>'start')::timestamptz, r->'match'->>'tournament', r->'match'->>'home', r->'match'->>'away', t, t
  FROM jsonb_array_elements(p_reads) r
  ON CONFLICT (provider, provider_match_id) DO UPDATE SET start_at = excluded.start_at, tournament = excluded.tournament, home = excluded.home, away = excluded.away, last_seen = excluded.last_seen;
  GET DIAGNOSTICS matches = ROW_COUNT;

  SELECT count(*) INTO changed FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  LEFT JOIN public.tennis_book_odds o ON o.provider = p_provider AND o.provider_match_id = r->'match'->>'id' AND o.pick = x->>'pick' AND o.line = coalesce((x->>'line')::numeric, 0)
  WHERE o.price IS DISTINCT FROM (x->>'price')::numeric(8,3);

  INSERT INTO public.tennis_book_odds AS o (provider, provider_match_id, pick, line, price, active, open_price, open_at, changed_at, checked_at)
  SELECT p_provider, r->'match'->>'id', x->>'pick', coalesce((x->>'line')::numeric, 0), (x->>'price')::numeric, true, (x->>'price')::numeric, t, t, t
  FROM jsonb_array_elements(p_reads) r CROSS JOIN jsonb_array_elements(r->'prices') x
  ON CONFLICT (provider, provider_match_id, pick, line) DO UPDATE SET active = true, checked_at = excluded.checked_at,
    changed_at = CASE WHEN o.price <> excluded.price THEN excluded.changed_at ELSE o.changed_at END, price = excluded.price;
  GET DIAGNOSTICS prices = ROW_COUNT;

  UPDATE public.tennis_book_odds o SET active = false, checked_at = t
  WHERE o.provider = p_provider AND o.checked_at < t AND o.provider_match_id IN (SELECT r->'match'->>'id' FROM jsonb_array_elements(p_reads) r);
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION public.tennis_book_save_odds(text, jsonb) FROM PUBLIC;

DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['tennis_book_matches','tennis_book_odds'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tab);
    EXECUTE format('GRANT SELECT ON public.%I TO predyktor_pipeline, predyktor_admin_api', tab);
    EXECUTE format('DROP POLICY IF EXISTS readers ON public.%I', tab);
    EXECUTE format('CREATE POLICY readers ON public.%I FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true)', tab);
  END LOOP;
  FOREACH tab IN ARRAY ARRAY['football_matches','football_odds','football_odds_history','nba_matches','nba_odds','nhl_matches','nhl_odds','nba_player_lines','cs2_book_matches','cs2_odds','tennis_book_matches','tennis_book_odds'] LOOP
    EXECUTE format('GRANT SELECT, INSERT%s ON public.%I TO predyktor_france_ingest', CASE WHEN tab = 'football_odds_history' THEN '' ELSE ', UPDATE' END, tab);
    EXECUTE format('DROP POLICY IF EXISTS france_own ON public.%I', tab);
    EXECUTE format($p$CREATE POLICY france_own ON public.%I TO predyktor_france_ingest USING (provider ~ '^[a-z0-9]+_fr$') WITH CHECK (provider ~ '^[a-z0-9]+_fr$')$p$, tab);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.football_save_odds(text, jsonb), public.nba_save_odds(text, jsonb), public.nhl_save_odds(text, jsonb), public.cs2_save_odds(text, jsonb), public.tennis_book_save_odds(text, jsonb) TO predyktor_france_ingest;
GRANT USAGE ON SCHEMA public TO predyktor_france_ingest;
INSERT INTO public.bookmakers (provider, country, name, active) VALUES ('bwin_fr', 'fr', 'bwin', true) ON CONFLICT (provider) DO NOTHING;
UPDATE public.bookmakers SET active = true WHERE country = 'fr';
