-- 23.12.2026: linie zawodników NBA, tylko do obserwacji (decyzja właściciela). Jeden wiersz na mecz i bukmachera, żeby oszczędzać miejsce.
-- open: pierwsza widziana linia każdego zawodnika; current: ostatnia przed meczem. Format: {"imię nazwisko|pts": [linia, powyżej, poniżej]}.
CREATE TABLE IF NOT EXISTS public.nba_player_lines (
  provider text NOT NULL, provider_match_id text NOT NULL, open jsonb NOT NULL, current jsonb NOT NULL,
  open_at timestamptz NOT NULL DEFAULT now(), checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_match_id), FOREIGN KEY (provider, provider_match_id) REFERENCES public.nba_matches ON DELETE CASCADE
);
DO $$
DECLARE p text; r text;
BEGIN
  ALTER TABLE public.nba_player_lines ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON public.nba_player_lines FROM PUBLIC;
  GRANT SELECT ON public.nba_player_lines TO predyktor_pipeline, predyktor_admin_api;
  DROP POLICY IF EXISTS readers ON public.nba_player_lines;
  CREATE POLICY readers ON public.nba_player_lines FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true);
  FOREACH p IN ARRAY ARRAY['sts','betfan','efortuna','lvbet','superbet','betclic'] LOOP
    r := 'predyktor_' || p || '_ingest';
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.nba_player_lines TO %I', r);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.nba_player_lines', p || '_own');
    EXECUTE format('CREATE POLICY %I ON public.nba_player_lines TO %I USING (provider = %L) WITH CHECK (provider = %L)', p || '_own', r, p, p);
  END LOOP;
END $$;
