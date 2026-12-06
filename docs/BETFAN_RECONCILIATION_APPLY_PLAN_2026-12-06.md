# Betfan reconciliation — fresh production apply plan

**Snapshot:** 2026-12-06T19:04:37.888Z  
**Target:** Neon project `PREDYKTOR` / production branch `br-broad-poetry-bht3ehzc` / database `neondb`.  
**Execution status:** read-only audit only. No production changes have been applied.

## 1. Fresh audit result

The corrected SQL was executed against the current production branch. Each bookmaker contributes at most one vote per canonical event; duplicate provider links are collapsed to the freshest observation.

| Decision | Events |
|---|---:|
| Canonical time agrees with consensus (within 35 minutes) | 43 |
| Alternate consensus; review candidate | 27 |
| No unique consensus | 2 |
| **Total mapped future catalogue events in the seven-day window** | **72** |

All 72 canonical events currently have database status `scheduled`. This status is not proof that a match has not started, so the apply allowlist additionally excludes any canonical start time already in the past.

## 2. Current candidates — 25 future scheduled events

All timestamps below are UTC. Each row has a fresh provider-time cluster within 15 minutes, at least two distinct provider votes, and a canonical time shift greater than 35 minutes. These candidates are re-computed from the snapshot above and supersede the historical list in the previous plan.

| Betfan event ID | Match | Current canonical UTC | Consensus UTC | Shift (min) | Providers |
|---:|---|---|---|---:|---|
| 43941281 | Janos Fekete - Michal Krajci | 2026-12-07 09:00 | 2026-12-07 10:00 | 60 | betfan, sts, superbet |
| 43929099 | Petr Bar Biryukov - Semen Pankin | 2026-12-07 10:00 | 2026-12-07 12:20 | 140 | betfan, sts, superbet |
| 43929166 | Zangar Nurlanuly - Jacopo Berrettini | 2026-12-07 10:00 | 2026-12-07 12:20 | 140 | betfan, efortuna, sts |
| 43929178 | Romain Faucon - Pavel Lagutin | 2026-12-07 10:00 | 2026-12-07 12:20 | 140 | betfan, efortuna, sts |
| 43933702 | Matisse Bobichon - Daniel Rincon | 2026-12-07 09:00 | 2026-12-07 12:30 | 210 | betfan, efortuna, sts, superbet |
| 43941375 | Alastair Gray - Milos Karol | 2026-12-07 09:00 | 2026-12-07 13:00 | 240 | betfan, efortuna, sts, superbet |
| 43941388 | Filip Jeff Planinsek - Daniel Siniakov | 2026-12-07 09:00 | 2026-12-07 13:00 | 240 | betfan, efortuna, sts, superbet |
| 43929127 | Benjamin Willwerth - Tiago Pereira | 2026-12-07 10:00 | 2026-12-07 13:30 | 210 | betfan, efortuna, sts, superbet |
| 43929096 | Lewie Lane - Leonardo Rossi | 2026-12-07 09:00 | 2026-12-07 16:00 | 420 | betfan, efortuna, sts, superbet |
| 43929207 | Anton Shepp - Carl Emil Overbeck | 2026-12-07 09:00 | 2026-12-07 17:10 | 490 | betfan, efortuna, sts, superbet |
| 43929076 | Buvaysar Gadamauri - Geofrey Blancanneaux | 2026-12-07 09:00 | 2026-12-08 09:00 | 1440 | betfan, sts, superbet |
| 43929097 | Ivan Marrero Curbelo - Jonas Forejtek | 2026-12-07 09:00 | 2026-12-08 09:00 | 1440 | betfan, sts, superbet |
| 43929101 | Michael Geerts - Johannus Monday | 2026-12-07 09:00 | 2026-12-08 09:00 | 1440 | betfan, sts, superbet |
| 43929123 | Oskar Brostrom Poulsen - Daniel de Jonge | 2026-12-07 09:00 | 2026-12-08 09:00 | 1440 | betfan, sts, superbet |
| 43929131 | Yanaki Milev - August Holmgren | 2026-12-07 09:00 | 2026-12-08 09:00 | 1440 | betfan, sts, superbet |
| 43929132 | Thomas Faurel - Paul Inchauspe | 2026-12-07 09:00 | 2026-12-08 09:00 | 1440 | betfan, sts, superbet |
| 43929154 | Eliakim Coulibaly - Duje Ajdukovic | 2026-12-07 10:00 | 2026-12-08 10:00 | 1440 | betfan, sts, superbet |
| 43929165 | Sergi Perez Contri - John Echeverria | 2026-12-07 10:00 | 2026-12-08 10:00 | 1440 | betfan, sts, superbet |
| 43929173 | Giles Hussey - Karim Bennani | 2026-12-07 10:00 | 2026-12-08 10:00 | 1440 | betfan, sts, superbet |
| 43929174 | Ioannis Xilas - Juan Cruz Martin Manzano | 2026-12-07 10:00 | 2026-12-08 10:00 | 1440 | betfan, sts, superbet |
| 43929175 | Aziz Ouakaa - Rocco Piatti | 2026-12-07 10:00 | 2026-12-08 10:00 | 1440 | betfan, sts, superbet |
| 43929176 | Yannik Kelm - Roberto Carballes Baena | 2026-12-07 10:00 | 2026-12-08 10:00 | 1440 | betfan, sts, superbet |
| 43941349 | Tomas Lanik - Peter Makk | 2026-12-07 09:00 | 2026-12-08 10:00 | 1500 | betfan, sts, superbet |
| 43941351 | Lui Maxted - Tomas Talajka | 2026-12-07 09:00 | 2026-12-08 10:00 | 1500 | betfan, sts, superbet |
| 43941423 | Lukas Pokorny - Benito Sanchez Martinez | 2026-12-07 09:00 | 2026-12-08 10:00 | 1500 | betfan, sts, superbet |

## 3. Hold — already-past canonical start

These events still have database status `scheduled`, but their canonical starts are already in the past at the snapshot time. Do not update them automatically: first establish whether the match has started or finished.

| Betfan event ID | Match | Canonical UTC | Consensus UTC | DB status |
|---:|---|---|---|---|
| 43933232 | Fermin Tenti - Tsz Fu Wong | 2026-12-06 16:50 | 2026-12-06 20:50 | scheduled |
| 43933312 | Enrique Bogo - Cundom Julian | 2026-12-06 17:00 | 2026-12-06 20:50 | scheduled |

## 4. No consensus — never auto-resolve

| Betfan event ID | Match | Fresh provider observations | Decision |
|---:|---|---|---|
| 43933230 | Bruno Malacarne - Federico Aguilar Cardozo | betfan=2026-12-06 19:40; efortuna=2026-12-06 15:40; sts=2026-12-06 19:40; superbet=2026-12-06 15:40 | Keep unresolved |
| 43941396 | Dusan Obradovic - Gavin Young | betfan=2026-12-08 10:00; efortuna=2026-12-07 09:00; sts=2026-12-07 09:00; superbet=2026-12-08 10:00 | Keep unresolved |

These are source splits, not safe reconciliation opportunities.

## 5. Player identity mapping

The fresh exact-name-only query still returns:
- `43922681` — Karan (IND) Singh – Moerani Bouzige: one exact canonical player pair and one event candidate.
- `43929233` — Federico Arnaboldi – Kenta (2004) Miyoshi: one exact canonical player pair and one event candidate.
- `43941543` — Witalij Saczko – Oleg Prihodko: no exact profile for Witalij Saczko; unresolved.

The first two should be linked only by the normal Betfan ingestion path after the code is deployed. No manual provider-event relation insert is proposed. Do not alias Witalij Saczko to Vitaliy Sachko.

## 6. Required apply safeguards

If and when the candidate times are applied:
1. Re-run the same read-only query immediately before the write.
2. Keep only the allowlist above where the current canonical `scheduled_at` still equals the recorded old value, the match remains unstarted, and provider consensus remains unchanged.
3. Apply in one transaction with an optimistic guard on `scheduled_at`; abort if any row differs or affected-row count is not exactly the allowlist count.
4. Write an audit trail containing event ID, old/new time, provider observations, and execution timestamp.
5. Re-run the read-only audit and verify no duplicate events, odds rows, or prediction records.

## 7. Explicit holds

- Do not modify the two no-consensus matches.
- Do not modify the already-past canonical starts.
- Do not create fuzzy/transliteration aliases or player merges.
- Do not insert provider-event mappings manually.
- Do not change Betfan odds source architecture; Betfan odds remain from Neon Catalog.

**This plan is a current candidate allowlist, not evidence that any write has occurred.**
