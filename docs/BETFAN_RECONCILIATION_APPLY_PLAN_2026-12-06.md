# Betfan reconciliation — production execution report

**Target:** Neon project `PREDYKTOR` / production branch `br-broad-poetry-bht3ehzc` / database `neondb`.  
**Read-only pre-apply recheck:** 2026-12-06T19:52:35Z.  
**Production transaction:** 2026-12-06T19:55:38Z.  
**Batch ID:** `7ac08d78-dd43-42b8-8f65-6fbe74266a6b`.

## 1. Execution summary

The original 25 future scheduled candidates were rechecked against fresh provider observations immediately before applying changes.

| Result | Events |
|---|---:|
| Canonical schedule times updated | **18** |
| Held because a duplicate canonical event already exists at the target time | **7** |
| Held because canonical start was already in the past | 2 |
| Held because provider sources disagree | 2 |

The 18 updates were applied in one transaction. The transaction required the canonical event to remain `scheduled`, its old `scheduled_at` to remain unchanged and in the future, fresh provider consensus to match the allowlisted target time, at least two agreeing providers, a cluster width no greater than 15 minutes, and no existing canonical event for the same player pair at the target time. The transaction would abort in full if any guard failed.

A persistent audit table, `public.tennis_event_schedule_audit`, records the event ID, Betfan event ID, old/new schedule, status before the update, provider observations, execution time, and batch ID.

Post-transaction verification returned:
- 18 audit rows;
- 18 canonical events at their new schedule;
- 0 rows still at the old schedule.

## 2. Applied schedule corrections — 18 events

All timestamps below are UTC.

| Betfan event ID | Match | New canonical UTC | Consensus providers |
|---:|---|---|---|
| 43941281 | Janos Fekete - Michal Krajci | 2026-12-07 10:00 | betfan, sts, superbet |
| 43929099 | Petr Bar Biryukov - Semen Pankin | 2026-12-07 12:20 | betfan, sts, superbet |
| 43929166 | Zangar Nurlanuly - Jacopo Berrettini | 2026-12-07 12:20 | betfan, efortuna, sts |
| 43929178 | Romain Faucon - Pavel Lagutin | 2026-12-07 12:20 | betfan, efortuna, sts |
| 43941375 | Alastair Gray - Milos Karol | 2026-12-07 13:00 | betfan, efortuna, sts, superbet |
| 43941388 | Filip Jeff Planinsek - Daniel Siniakov | 2026-12-07 13:00 | betfan, efortuna, sts, superbet |
| 43929127 | Benjamin Willwerth - Tiago Pereira | 2026-12-07 13:30 | betfan, efortuna, sts, superbet |
| 43929096 | Lewie Lane - Leonardo Rossi | 2026-12-07 16:00 | betfan, efortuna, sts, superbet |
| 43929207 | Anton Shepp - Carl Emil Overbeck | 2026-12-07 17:10 | betfan, efortuna, sts, superbet |
| 43929154 | Eliakim Coulibaly - Duje Ajdukovic | 2026-12-08 10:00 | betfan, sts, superbet |
| 43929165 | Sergi Perez Contri - John Echeverria | 2026-12-08 10:00 | betfan, sts, superbet |
| 43929173 | Giles Hussey - Karim Bennani | 2026-12-08 10:00 | betfan, sts, superbet |
| 43929174 | Ioannis Xilas - Juan Cruz Martin Manzano | 2026-12-08 10:00 | betfan, sts, superbet |
| 43929175 | Aziz Ouakaa - Rocco Piatti | 2026-12-08 10:00 | betfan, sts, superbet |
| 43929176 | Yannik Kelm - Roberto Carballes Baena | 2026-12-08 10:00 | betfan, sts, superbet |
| 43941349 | Tomas Lanik - Peter Makk | 2026-12-08 10:00 | betfan, sts, superbet |
| 43941351 | Lui Maxted - Tomas Talajka | 2026-12-08 10:00 | betfan, sts, superbet |
| 43941423 | Lukas Pokorny - Benito Sanchez Martinez | 2026-12-08 10:00 | betfan, sts, superbet |

## 3. Held — duplicate canonical event at target time (7)

These events were not updated. A separate canonical event already exists for the same player pair at the proposed target time. Updating the listed event would create a duplicate canonical match. Resolve the duplicate-event relationship separately; do not merge or remap automatically as part of this schedule correction.

| Betfan event ID | Match | Proposed target UTC |
|---:|---|---|
| 43933702 | Matisse Bobichon - Daniel Rincon | 2026-12-07 12:30 |
| 43929076 | Buvaysar Gadamauri - Geofrey Blancanneaux | 2026-12-08 09:00 |
| 43929097 | Ivan Marrero Curbelo - Jonas Forejtek | 2026-12-08 09:00 |
| 43929101 | Michael Geerts - Johannus Monday | 2026-12-08 09:00 |
| 43929123 | Oskar Brostrom Poulsen - Daniel de Jonge | 2026-12-08 09:00 |
| 43929131 | Yanaki Milev - August Holmgren | 2026-12-08 09:00 |
| 43929132 | Thomas Faurel - Paul Inchauspe | 2026-12-08 09:00 |

## 4. Held — canonical start already in the past (2)

Do not automatically adjust these rows. Confirm match status first.

| Betfan event ID | Match | Canonical UTC | Provider recommendation UTC |
|---:|---|---|---|
| 43933232 | Fermin Tenti - Tsz Fu Wong | 2026-12-06 16:50 | 2026-12-06 20:50 |
| 43933312 | Enrique Bogo - Cundom Julian | 2026-12-06 17:00 | 2026-12-06 20:50 |

## 5. Held — provider disagreement (2)

These remain unresolved because the fresh provider observations split into different time clusters.

| Betfan event ID | Match | Fresh provider observations |
|---:|---|---|
| 43933230 | Bruno Malacarne - Federico Aguilar Cardozo | betfan=2026-12-06 19:40; efortuna=2026-12-06 15:40; sts=2026-12-06 19:40; superbet=2026-12-06 15:40 |
| 43941396 | Dusan Obradovic - Gavin Young | betfan=2026-12-08 10:00; efortuna=2026-12-07 09:00; sts=2026-12-07 09:00; superbet=2026-12-08 10:00 |

## 6. Player identity mapping

The exact-name-only candidate check remains:
- `43922681` — Karan (IND) Singh – Moerani Bouzige: one exact canonical player pair and one event candidate.
- `43929233` — Federico Arnaboldi – Kenta (2004) Miyoshi: one exact canonical player pair and one event candidate.
- `43941543` — Witalij Saczko – Oleg Prihodko: no exact profile for Witalij Saczko; unresolved.

The first two should be linked only by the normal Betfan ingestion path after the code is deployed. No manual provider-event relation insert was made. Do not alias Witalij Saczko to Vitaliy Sachko.

## 7. Scope and safety

- Only `tennis_events.scheduled_at` and `updated_at` were changed for the 18 allowlisted events.
- The 7 duplicate-target events, 2 past-start events, and 2 no-consensus events were not changed.
- No player aliases, player merges, or provider-event mappings were created.
- No odds rows or prediction records were directly modified.
- Betfan odds continue to come exclusively from Neon Catalog.
- The SQL dry-run remains read-only and does not apply changes.
