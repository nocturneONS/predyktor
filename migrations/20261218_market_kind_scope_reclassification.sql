-- Stage 2 (canonical markets), step 1: stop merging markets of a different
-- scope or settlement into the approved match markets.
--
-- Inventory of production on 2026-12-18 found stored approved_market_kind values
-- written by the pre-cutover classifier for markets that are NOT the standard
-- full-match contract:
--   * Betclic "Zwycięzca seta"                              -> was match_winner
--   * eFortuna "Zwycięzca meczu (zwrot jeżeli przegra 1:2)" -> was match_winner
--   * Betfan "1. set - liczba gemów", LVBet "1 Set ..."       -> was total_games
--   * player game totals (Betclic/Betfan/LVBet)              -> was total_games
-- These rows fed Dropping Odds grouping and the match_winner odds read by
-- prediction_v2, strategy_ledger and the results archive.
--
-- The current classifier (workers/shared/market-catalogue.ts) rejects all of
-- them; this migration clears the stored kind on historical rows so history
-- matches it. Every change is recorded and can be reverted:
--   UPDATE public.tennis_event_markets m SET approved_market_kind = a.old_kind
--   FROM public.market_kind_reclassification_audit a
--   WHERE a.market_id = m.id AND a.migration = '20261218_market_kind_scope_reclassification';

BEGIN;

CREATE TABLE IF NOT EXISTS public.market_kind_reclassification_audit (
  id bigserial PRIMARY KEY,
  migration text NOT NULL,
  market_id bigint NOT NULL,
  provider text NOT NULL,
  market_name text,
  old_kind text,
  new_kind text,
  reason text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.market_kind_reclassification_audit FROM PUBLIC;

WITH candidates AS (
  SELECT m.id, ep.provider, m.market_name, m.approved_market_kind AS old_kind,
    CASE
      WHEN m.market_name ~* 'zwrot je[żz]eli przegra' THEN 'settlement_variant'
      WHEN m.market_name ~* '^zwyci[eę]zca seta' THEN 'set_winner'
      WHEN m.market_name ~* '^[1-5]\.? ?set\M|\mset ?[1-5]\M' THEN 'set_scope'
      WHEN (m.specifiers ? 'player')
        OR (m.market_name ~* ' - liczba gem[oó]w$' AND m.market_name !~* '^(mecz|liczba|suma|łączna)')
        OR (m.market_name ~* ' suma gem[oó]w$' AND m.market_name !~* '^(mecz|liczba|suma|łączna)')
        THEN 'player_scope'
    END AS reason
  FROM public.tennis_event_markets m
  JOIN public.tennis_event_provider_ids ep ON ep.id = m.event_provider_id
  WHERE m.approved_market_kind IS NOT NULL
), logged AS (
  INSERT INTO public.market_kind_reclassification_audit (migration, market_id, provider, market_name, old_kind, new_kind, reason)
  SELECT '20261218_market_kind_scope_reclassification', id, provider, market_name, old_kind, NULL, reason
  FROM candidates WHERE reason IS NOT NULL
  RETURNING market_id
)
UPDATE public.tennis_event_markets m
   SET approved_market_kind = NULL
  FROM logged
 WHERE m.id = logged.market_id;

COMMIT;
