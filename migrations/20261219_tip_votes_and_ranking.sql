-- OwlTips UI v3 (Etap 14): głosowanie kciukiem w górę / w dół przy każdym typie
-- i ranking trafności głosujących (decyzje właściciela 19.12.2026).
-- - jeden głos na typ i użytkownika, zmiana i wycofanie do startu meczu, potem blokada (wymuszana w bazie);
-- - trafiony głos: "up" przy typie wygranym albo "down" przy przegranym; zwroty i wycofane typy się nie liczą;
-- - ranking bez progu wejścia, bez rankingu autorów; okres 30 dni albo cały czas.
-- Tabela published_tip_reactions była pusta (19.12.2026, 0 wierszy): zmiana nie usuwa danych.

BEGIN;

ALTER TABLE app_private.published_tip_reactions
  DROP CONSTRAINT IF EXISTS published_tip_reactions_reaction_check;
UPDATE app_private.published_tip_reactions SET reaction = 'up' WHERE reaction = 'like';
ALTER TABLE app_private.published_tip_reactions ALTER COLUMN reaction DROP DEFAULT;
ALTER TABLE app_private.published_tip_reactions
  ADD CONSTRAINT published_tip_reactions_vote_check CHECK (reaction IN ('up','down'));
ALTER TABLE app_private.published_tip_reactions
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Głos można oddać, zmienić lub wycofać tylko przed startem meczu.
-- Kaskady (usunięcie konta lub typu) nie są blokowane: pg_trigger_depth() > 1.
CREATE OR REPLACE FUNCTION app_private.enforce_tip_vote_window()
RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public, app_private
AS $$
DECLARE
  v_tip uuid;
  v_starts timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    v_tip := OLD.tip_id;
  ELSE
    v_tip := NEW.tip_id;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tip_id <> OLD.tip_id OR NEW.auth_user_id <> OLD.auth_user_id) THEN
    RAISE EXCEPTION 'vote_keys_immutable' USING ERRCODE = 'P0001';
  END IF;
  SELECT e.scheduled_at INTO v_starts
  FROM public.published_tips p JOIN public.tennis_events e ON e.id = p.event_id
  WHERE p.id = v_tip;
  IF v_starts IS NULL OR v_starts <= now() THEN
    RAISE EXCEPTION 'voting_closed' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS published_tip_reactions_vote_window ON app_private.published_tip_reactions;
CREATE TRIGGER published_tip_reactions_vote_window
  BEFORE INSERT OR UPDATE OR DELETE ON app_private.published_tip_reactions
  FOR EACH ROW EXECUTE FUNCTION app_private.enforce_tip_vote_window();

GRANT UPDATE (reaction) ON app_private.published_tip_reactions TO predyktor_user_api;

-- Ranking głosujących. SECURITY DEFINER: czyta nazwy wyświetlane innych kont
-- (nigdy e-maili) i wynik typu z publicznej historii. Tylko aktywne konta.
CREATE OR REPLACE FUNCTION app_private.tip_vote_ranking(p_days integer DEFAULT NULL, p_limit integer DEFAULT 100)
RETURNS TABLE (auth_user_id uuid, display_name text, hits integer, votes integer, accuracy numeric)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, app_private
AS $$
  WITH settled AS (
    SELECT r.auth_user_id, r.reaction, h.result
    FROM app_private.published_tip_reactions r
    JOIN public.published_tip_history h ON h.id = r.tip_id
    WHERE h.status <> 'withdrawn' AND h.result IN ('won','lost')
      AND (p_days IS NULL OR h.scheduled_at >= now() - make_interval(days => LEAST(GREATEST(p_days, 1), 3650)))
  ), agg AS (
    SELECT s.auth_user_id,
           count(*) FILTER (WHERE (s.reaction = 'up' AND s.result = 'won') OR (s.reaction = 'down' AND s.result = 'lost'))::int AS hits,
           count(*)::int AS votes
    FROM settled s GROUP BY s.auth_user_id
  )
  SELECT a.auth_user_id,
         COALESCE(NULLIF(btrim(u.display_name), ''), 'Użytkownik ' || upper(substr(md5(a.auth_user_id::text), 1, 4))),
         a.hits, a.votes, round(a.hits::numeric / a.votes, 4)
  FROM agg a JOIN app_private.user_profiles u ON u.auth_user_id = a.auth_user_id
  WHERE u.status = 'active'
  ORDER BY a.hits DESC, round(a.hits::numeric / a.votes, 4) DESC, a.votes DESC, a.auth_user_id
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
$$;

REVOKE ALL ON FUNCTION app_private.tip_vote_ranking(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.tip_vote_ranking(integer, integer) TO predyktor_user_api;

COMMIT;
