# Betfan reconciliation — conditional apply plan

**Status: review plan only. No production changes are authorized or performed by this document.**  
Prepared from `BETFAN_RECONCILIATION_DRY_RUN_2026-12-06.md`, whose production snapshot was `2026-12-06 18:30:14 UTC`.

## 1. Decision

Do not bulk-apply the 28 historical recommendations as-is. The report is a point-in-time snapshot, and three recommended canonical starts were already in the past at that snapshot. First refresh the read-only audit, verify match state, and re-check provider consensus.

The dry-run SQL has been hardened in this branch so each provider contributes at most one vote per canonical event: duplicate provider links are collapsed to the freshest observation before consensus is calculated. This is necessary because the documented rule is one bookmaker = one source; raw row counts must not allow duplicate links from one bookmaker to inflate support.

## 2. Conditional candidates — 25 events

These 25 events had alternate source-time consensus in the 2026-12-06 report and were not among the three explicitly flagged as already-past canonical starts. They are **candidates for fresh revalidation**, not pre-approved updates.

| Betfan event ID | Match | Reported canonical UTC | Reported consensus UTC | Sources |
|---:|---|---|---|---|
| 43941281 | Janos Fekete – Michal Krajci | 7 Dec 09:00 | 7 Dec 10:00 | Betfan, STS, Superbet |
| 43929178 | Romain Faucon – Pavel Lagutin | 7 Dec 10:00 | 7 Dec 12:20 | Betfan, eFortuna, STS |
| 43929166 | Zangar Nurlanuly – Jacopo Berrettini | 7 Dec 10:00 | 7 Dec 12:20 | Betfan, eFortuna, STS |
| 43929099 | Petr Bar Biryukov – Semen Pankin | 7 Dec 10:00 | 7 Dec 12:20 | Betfan, STS, Superbet |
| 43933702 | Matisse Bobichon – Daniel Rincon | 7 Dec 09:00 | 7 Dec 12:30 | Betfan, eFortuna, STS, Superbet |
| 43941388 | Filip Jeff Planinsek – Daniel Siniakov | 7 Dec 09:00 | 7 Dec 13:00 | Betfan, eFortuna, STS, Superbet |
| 43941375 | Alastair Gray – Milos Karol | 7 Dec 09:00 | 7 Dec 13:00 | Betfan, eFortuna, STS, Superbet |
| 43929127 | Benjamin Willwerth – Tiago Pereira | 7 Dec 10:00 | 7 Dec 13:30 | Betfan, eFortuna, STS, Superbet |
| 43929096 | Lewie Lane – Leonardo Rossi | 7 Dec 09:00 | 7 Dec 16:00 | Betfan, eFortuna, STS, Superbet |
| 43929207 | Anton Shepp – Carl Emil Overbeck | 7 Dec 09:00 | 7 Dec 17:10 | Betfan, eFortuna, STS, Superbet |
| 43929123 | Oskar Brostrom Poulsen – Daniel de Jonge | 7 Dec 09:00 | 8 Dec 09:00 | Betfan, STS, Superbet |
| 43929097 | Ivan Marrero Curbelo – Jonas Forejtek | 7 Dec 09:00 | 8 Dec 09:00 | Betfan, STS, Superbet |
| 43929132 | Thomas Faurel – Paul Inchauspe | 7 Dec 09:00 | 8 Dec 09:00 | Betfan, STS, Superbet |
| 43929101 | Michael Geerts – Johannus Monday | 7 Dec 09:00 | 8 Dec 09:00 | Betfan, STS, Superbet |
| 43929076 | Buvaysar Gadamauri – Geofrey Blancanneaux | 7 Dec 09:00 | 8 Dec 09:00 | Betfan, STS, Superbet |
| 43929131 | Yanaki Milev – August Holmgren | 7 Dec 09:00 | 8 Dec 09:00 | Betfan, STS, Superbet |
| 43941423 | Lukas Pokorny – Benito Sanchez Martinez | 7 Dec 09:00 | 8 Dec 10:00 | Betfan, STS, Superbet |
| 43929173 | Giles Hussey – Karim Bennani | 7 Dec 10:00 | 8 Dec 10:00 | Betfan, STS, Superbet |
| 43941351 | Lui Maxted – Tomas Talajka | 7 Dec 09:00 | 8 Dec 10:00 | Betfan, STS, Superbet |
| 43941349 | Tomas Lanik – Peter Makk | 7 Dec 09:00 | 8 Dec 10:00 | Betfan, STS, Superbet |
| 43929176 | Yannik Kelm – Roberto Carballes Baena | 7 Dec 10:00 | 8 Dec 10:00 | Betfan, STS, Superbet |
| 43929175 | Aziz Ouakaa – Rocco Piatti | 7 Dec 10:00 | 8 Dec 10:00 | Betfan, STS, Superbet |
| 43929154 | Eliakim Coulibaly – Duje Ajdukovic | 7 Dec 10:00 | 8 Dec 10:00 | Betfan, STS, Superbet |
| 43929174 | Ioannis Xilas – Juan Cruz Martin Manzano | 7 Dec 10:00 | 8 Dec 10:00 | Betfan, STS, Superbet |
| 43929165 | Sergi Perez Contri – John Echeverria | 7 Dec 10:00 | 8 Dec 10:00 | Betfan, STS, Superbet |

All dates and times in this table are UTC and reproduce the old report only. They must be recomputed before any write.

## 3. Hold — three past-start candidates

Do not include these in an automated apply batch until the latest match status and actual start/result state are checked.

| Betfan event ID | Match | Reported canonical UTC | Reported consensus UTC |
|---:|---|---|---|
| 43939739 | Victor Hugo Remondy Pagotto – Marcelo Zormann | 6 Dec 15:05 | 6 Dec 18:45 |
| 43933312 | Enrique Bogo – Cundom Julian | 6 Dec 17:00 | 6 Dec 20:50 |
| 43933232 | Fermin Tenti – Tsz Fu Wong | 6 Dec 16:50 | 6 Dec 20:50 |

## 4. Never auto-resolve these source conflicts

| Match | Source cluster A | Source cluster B | Decision |
|---|---|---|---|
| Bruno Malacarne – Federico Aguilar Cardozo | eFortuna + Superbet: 6 Dec 15:40 | Betfan + STS: 6 Dec 19:40 | Keep unresolved |
| Dusan Obradovic – Gavin Young | eFortuna + STS: 7 Dec 09:00 | Betfan + Superbet: 8 Dec 10:00 | Keep unresolved |

A two-versus-two split is not a consensus. Do not select Betfan merely because it is the catalogue provider being reconciled.

## 5. Player identity mapping

Two upcoming Betfan events have one exact canonical player pair and one unique event candidate in the report:

- `43922681` — Karan (IND) Singh – Moerani Bouzige; normalization to Karan Singh.
- `43929233` — Federico Arnaboldi – Kenta (2004) Miyoshi; normalization to Kenta Miyoshi.

These should be resolved only by the normal Betfan ingestion path after the code change is merged and deployed, with its normal exact-identity safeguards. Do not insert provider-event relations manually from this plan.

Keep `43941543` — Witalij Saczko – Oleg Prihodko — unresolved. Do not equate Witalij Saczko with Vitaliy Sachko and do not create a transliteration alias.

## 6. Mandatory gates before any future write

1. Re-run the corrected dry-run against the current production snapshot using a read-only database role.
2. Require fresh source observations (last 36 hours) and at least two **distinct providers** agreeing within 15 minutes after per-provider deduplication.
3. Recompute the median and require the current canonical-vs-consensus difference to remain greater than 35 minutes.
4. Exclude events that are completed, in progress, cancelled, postponed, or whose start time is already past. Investigate them separately.
5. Verify the canonical event identity and all provider-event links; no fuzzy player matching.
6. Generate a new explicit allowlist from that fresh run. Never apply the historical list in section 2 directly.
7. For any eventual SQL update, use a transaction and optimistic guard on the previously observed `scheduled_at`; abort if the old value changed or the affected-row count differs from the allowlist count.
8. Record old value, new value, source providers, source timestamps, and execution timestamp in an audit trail.
9. Re-run the read-only audit after the change and confirm no duplicate events, odds rows, or prediction records were created.

## 7. Explicit non-actions

- No production database writes.
- No Worker deployment.
- No PR merge.
- No direct player alias or profile changes.
- No changes to the two conflicted matches or the Witalij Saczko event.
