-- 24.12.2026 (decyzja właściciela, 20:46): reguły spadków Wojtka we wszystkich dyscyplinach. Każdy wynik reguły to PROPOZYCJA: publikuje tylko admin.
-- pending -> approved | rejected (admin) albo expired (mecz się zaczął lub warunki przestały być spełnione). Odrzuconej nie wznawiamy.
-- lapsed_at: zatwierdzony typ, którego warunki przestały być spełnione przed meczem. Znika z listy Typy, ale zostaje rozliczony i widoczny w Historii.
CREATE TABLE IF NOT EXISTS app_private.rule_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bet_key text NOT NULL UNIQUE,
  sport text NOT NULL CHECK (sport IN ('tennis','football','nba','nhl','cs2')), rules text[] NOT NULL CHECK (cardinality(rules) > 0),
  event_id uuid REFERENCES public.tennis_events(id) ON DELETE CASCADE, match_key text NOT NULL,
  league text NOT NULL, home text NOT NULL, away text NOT NULL, start_at timestamptz NOT NULL,
  market_key text NOT NULL, selection_key text NOT NULL, line numeric, label text NOT NULL,
  odds numeric NOT NULL CHECK (odds > 1), odds_source text NOT NULL, evidence jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(evidence) = 'array'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  first_seen_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(), expired_reason text, lapsed_at timestamptz,
  reviewed_by uuid, reviewed_at timestamptz, review_note text, tip_id uuid REFERENCES public.published_tips(id) ON DELETE SET NULL,
  CHECK ((sport = 'tennis') = (event_id IS NOT NULL)), CHECK (status <> 'approved' OR tip_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS rule_proposals_status ON app_private.rule_proposals (status, start_at);
CREATE INDEX IF NOT EXISTS rule_proposals_tip ON app_private.rule_proposals (tip_id) WHERE tip_id IS NOT NULL;
REVOKE ALL ON app_private.rule_proposals FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON app_private.rule_proposals TO predyktor_admin_api;
GRANT SELECT (tip_id, lapsed_at) ON app_private.rule_proposals TO predyktor_user_api;

-- Średnie drużyn i ostatnie mecze zawodników NBA (Kaggle, CC0): tylko do reguł, nie do pokazywania.
CREATE TABLE IF NOT EXISTS public.nba_form (
  key text PRIMARY KEY CHECK (key ~ '^(team|player):'), name text NOT NULL, team text NOT NULL CHECK (team ~ '^[A-Z]{3}$'), last_game date NOT NULL,
  stats jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.nba_form ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nba_form FROM PUBLIC;
GRANT SELECT ON public.nba_form TO predyktor_pipeline, predyktor_admin_api;
GRANT INSERT, UPDATE ON public.nba_form TO predyktor_pipeline;
DROP POLICY IF EXISTS readers ON public.nba_form;
CREATE POLICY readers ON public.nba_form FOR SELECT TO predyktor_pipeline, predyktor_admin_api USING (true);
DROP POLICY IF EXISTS pipeline_write ON public.nba_form;
CREATE POLICY pipeline_write ON public.nba_form FOR ALL TO predyktor_pipeline USING (true) WITH CHECK (true);
