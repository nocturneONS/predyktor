# Stage 2 — market inventory and scope fix (2026-12-18)

## What was checked

Every row of `public.tennis_event_markets` with a non-null `approved_market_kind`
(production branch `br-broad-poetry-bht3ehzc`) was compared with what the
current classifier (`workers/shared/market-catalogue.ts`) would approve.

## Findings

Markets stored as a standard full-match kind although they are a different
contract (set scope, player scope, or a different settlement rule):

| Provider | Market | Stored as | Rows | Problem |
|---|---|---|---:|---|
| Betclic | Zwycięzca seta | match_winner | 67 | set scope |
| eFortuna | Zwycięzca meczu (zwrot jeżeli przegra 1:2 w setach) | match_winner | 315 | settlement variant (refund) |
| Betfan | 1. set - liczba gemów | total_games | 152 | set scope |
| LVBet | 1 Set - Suma gemów, 1 set Gracz N … | total_games | 24 | set scope |
| Betclic | `<player> Suma Gemów` | total_games | 118 | player scope |
| Betfan | `<player> - liczba gemów` | total_games | 289 | player scope |
| LVBet | Gracz 1/2 - Suma gemów | total_games | 182 | player scope |
| **Total** | | | **1147** | |

Most rows were written before the provider-role cutover (classifier on `main`).
Two patterns still passed the release-line classifier and were live:
eFortuna's 1:2 refund variant and Betfan's `1. set` spelling.

Kept as correct (verified, not changed): `Zwycięzca meczu (krecz=zwrot)`
(retirement rule = standard match winner), `Liczba gemów`, `Łączna liczba gemów`,
`Mecz - Suma Gemów`.

## Impact

`approved_market_kind` feeds Dropping Odds grouping and every consumer that
filters `approved_market_kind = 'match_winner'`: `src/neon_events.py`,
`src/prediction_v2/inference.py`, `src/prediction_v2/odds.py`,
`src/strategy_ledger.py`, `scripts/archive_atp_results_tdi.py`, User API.
Set-winner and refund-variant prices were mixed into match-winner odds, and
set/player totals into match totals. Removing them makes ML odds features,
archived closing odds and Dropping Odds signals cleaner; historical model
evaluations built on the old data may shift slightly.

## Changes made

1. PR #264: classifier rejects these scopes/variants; tests for each case.
2. Deployed eFortuna (`4bc0d958`) and Betfan (`ac48a50b`) from `architecture-v2`;
   manual syncs completed 4/4 and 6/6 batches; refreshed rows confirmed
   (`1. set - liczba gemów` and player totals now null; `krecz=zwrot` still match_winner).
3. Migration `20261218_market_kind_scope_reclassification.sql` applied to production
   in one transaction with a count guard (1147 audited = 1147 cleared).
   Audit: `public.market_kind_reclassification_audit`.

## Rollback

```sql
UPDATE public.tennis_event_markets m SET approved_market_kind = a.old_kind
FROM public.market_kind_reclassification_audit a
WHERE a.market_id = m.id AND a.migration = '20261218_market_kind_scope_reclassification';
```
Worker rollback: eFortuna `658762f6`, Betfan `618e1d47`.

## Not yet done (rest of Stage 2)

- `betfan_catalog_markets` (legacy, last written 2026-12-08, no code reads it) still has
  175 `1. set` and player rows as total_games; left untouched, candidate for removal
  with the Stage 8 cleanup.
- Canonical dictionary: schema and fail-closed resolver merged in #266 (replaces
  draft #256). Applied on staging `user-api-staging-isolated-2026-12-16` and on
  production (2026-12-18 ~08:20 UTC, one transaction, `lock_timeout 5s`): 5 tables,
  canonical columns on markets/outcomes (all NULL), 7 generic selections, SELECT
  for the 6 provider roles. After it: manual syncs of all 6 providers succeeded and
  the batch published a snapshot at 08:26 UTC.
- First dictionary entries and automatic tagging (#268, applied staging then
  production ~09:00 UTC): 4 approved canonical markets (match winner, total games,
  total sets, set score), 16 reviewed provider aliases, and BEFORE triggers that
  tag markets (id + line) and Over/Under / exact-score selections on every write.
  A tag needs both an approved exact alias and agreement with the classifier; totals
  need a numeric line. Result on production: 100% of approved markets tagged
  (8 873), every total market has exactly one OVER and one UNDER.
- Found while doing it: eFortuna sends a non-breaking space in
  `Zwycięzca meczu\u00a0(krecz=zwrot)`; the exact match refused it until the alias
  was corrected (`20261218_canonical_alias_efortuna_nbsp.sql`). Fail-closed worked.
- Match-winner selections (#270, ~10:15 UTC+1): side found by name (never provider
  position), same rule as `src/prediction_v2/odds.py` incl. confirmed unique
  aliases. Production: 2228 of 2262 winner markets (98.5%) have exactly one A and
  one B; no market has two outcomes on the same side.
- Dropping Odds on the dictionary (#271, deployed orchestrator, public-api,
  user-api ~10:00–10:05): grouping by canonical market + line + selection,
  untagged skipped. On the 10:02 catalogue: every one of the 22 legacy signals is
  kept (often with more bookmakers), plus 13 new ones. The legacy grouping never
  merged Superbet (its specifiers carry extra keys and winner labels end in
  "wygra") and missed most LVBet winner prices.
- Incident during rollout: the orchestrator deploy workflow re-set the
  orchestrator DB credential to the User API login (no access to provider tables
  since P0-D), so one manual batch failed with "permission denied". Credential
  restored in Cloudflare within minutes; #272 stops the workflow overwriting it.
- Retirement rules checked (#274): all six providers void a match-winner bet on
  retirement and settle only selections already decided (Betfan § 3.8.10/3.8.19,
  LV BET § 15 ust. 1a from published terms; STS, Fortuna, Betclic, Superbet from
  2026 summaries of their terms, to re-check against the official text). One
  settlement profile is therefore correct; its rules and evidence are recorded.
- Review queue (`public.canonical_market_review_queue`): untagged provider markets
  of the last 14 days. Now: 1665 identities, 0 of them approved by the classifier,
  i.e. the dictionary covers everything the product shows. Candidate for a later
  entry: Betfan `Dokładny wynik` (match set score, 279 events) is rejected by the
  classifier today.

## Impact of the clean-up (Value / ML market comparison)

`src/prediction_v2` does not use odds as model features; it builds per-provider
pre-match market snapshots to compare model and market probability (the basis
for Value). Before the clean-up 340 of 424 events with a match-winner market also
had an eFortuna 1:2-refund or a Betclic set-winner market labelled
`match_winner`, which produced extra, wrongly priced provider snapshots. Model
vs market comparisons and any Value numbers computed before 2026-12-18 should be
recomputed (Stage 4/5); the model itself is unaffected.

Dropping Odds: see above (22 signals kept, 13 added on the 10:02 catalogue).
A historical backtest of the Dropping Odds rule is Stage 5 work (no archive of
past catalogues exists yet to replay).
