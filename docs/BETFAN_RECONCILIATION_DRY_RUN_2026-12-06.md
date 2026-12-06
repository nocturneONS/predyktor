# Betfan reconciliation dry-run — 2026-12-06

## Scope and safety

This report was generated from read-only queries against the PREDYKTOR production Neon database on 2026-12-06. The database snapshot used for the time analysis reported `2026-12-06 18:30:14 UTC`.

No production rows were changed. No provider mappings, player aliases, canonical event times, odds, or prediction data were written.

The repeatable query is `scripts/betfan-reconciliation-dry-run.sql`. It starts a PostgreSQL `READ ONLY` transaction and ends with `ROLLBACK`.

## Event-time reconciliation

The dry-run examines future Betfan events within the next seven days that already have a canonical event mapping.

### Decision rules

- Read source timestamps only from fresh provider links/catalogue rows seen in the last 36 hours.
- Supported timestamp fields are the observed fields for eFortuna (`startDatetime`, epoch milliseconds), STS (`t`), Superbet (`utc_date`) and LVBet (`date`).
- Treat each bookmaker as one source, regardless of how many payload fields it contains.
- A candidate time is eligible only when at least two distinct providers agree within 15 minutes.
- The recommended time is the median of the strongest unambiguous cluster.
- If two clusters tie or the strongest cluster spans more than 15 minutes, return `NO_UNIQUE_CONSENSUS`.
- Never update `tennis_events.scheduled_at` from this script.

### Result

| Decision | Events |
|---|---:|
| Canonical time already agrees with consensus (within 35 minutes) | 44 |
| Clear alternate time cluster; reconciliation recommended for review | 28 |
| No unique consensus; do not change automatically | 2 |
| **Total future mapped Betfan events** | **74** |

Three of the 28 recommendations have a canonical start time already in the past at the snapshot time. Two additional events have a past canonical time but no unique alternate consensus.

### Recommended changes for review

All timestamps below are UTC. These are dry-run proposals, not applied changes.

| Betfan event ID | Match | Canonical time | Consensus time | Sources |
|---:|---|---|---|---|
| 43939739 | Victor Hugo Remondy Pagotto – Marcelo Zormann | 6 Dec 15:05 | 6 Dec 18:45 | Betfan, eFortuna, STS |
| 43933312 | Enrique Bogo – Cundom Julian | 6 Dec 17:00 | 6 Dec 20:50 | Betfan, eFortuna, STS, Superbet |
| 43933232 | Fermin Tenti – Tsz Fu Wong | 6 Dec 16:50 | 6 Dec 20:50 | Betfan, STS, Superbet |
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

### Explicitly unresolved time conflicts

| Match | Source cluster A | Source cluster B | Decision |
|---|---|---|---|
| Bruno Malacarne – Federico Aguilar Cardozo | eFortuna + Superbet: 6 Dec 15:40 | Betfan + STS: 6 Dec 19:40 | No automatic change |
| Dusan Obradovic – Gavin Young | eFortuna + STS: 7 Dec 09:00 | Betfan + Superbet: 8 Dec 10:00 | No automatic change |

These are genuine split-source cases. The script must keep them unresolved rather than selecting one side based on a simple source count.

## Betfan player identity reconciliation

There are 18 Betfan events without a `tennis_event_provider_ids` relation in the catalogue snapshot. Three are still future events at the audit time; the other 15 are earlier events from 6 December.

The code patch adds a Betfan-only exact-normalization rule:
- `Karan (IND) Singh` → `Karan Singh`
- `Kenta (2004) Miyoshi` → `Kenta Miyoshi`

It removes only uppercase two- or three-letter parenthetical tags and four-digit parenthetical years. The original provider spelling is retained as the alias text. The rule does not apply to other providers and does not use fuzzy matching.

### Future unmapped events

| Betfan event ID | Match | Dry-run result |
|---:|---|---|
| 43922681 | Karan (IND) Singh – Moerani Bouzige | One exact canonical player pair and one event at the same start time |
| 43929233 | Federico Arnaboldi – Kenta (2004) Miyoshi | One exact canonical player pair and one event at the same start time |
| 43941543 | Witalij Saczko – Oleg Prihodko | No exact canonical profile for Witalij Saczko; unresolved |

The two exact candidates are safe to resolve on the next normal Betfan ingestion after this code is deployed. The dry-run itself does not create the provider-event relations.

`Witalij Saczko` is deliberately not equated with `Vitaliy Sachko`: the spelling difference is not an exact identity match. No alias or profile merge is proposed.

## Code changes in this branch

- `workers/shared/player-identity.ts`: adds Betfan-only stripping of country/year disambiguators before exact identity lookup.
- `workers/shared/player-identity.test.ts`: adds tests for the two observed cases and negative cases.
- `scripts/betfan-reconciliation-dry-run.sql`: read-only report for time consensus and exact player/event candidates.
- `package.json`: adds `npm run audit:betfan-reconciliation`.

Run locally with a read-only-capable connection string:

```bash
DATABASE_URL="$DATABASE_URL" npm run audit:betfan-reconciliation
```

The script enforces a read-only transaction. It does not update `tennis_events`, `tennis_event_provider_ids`, `tennis_players`, `tennis_player_aliases`, or any odds/prediction tables.

## Not included

- No production database writes.
- No production Worker deployment.
- No automatic event-time correction.
- No fuzzy or transliteration-based player alias creation.
- No player-profile merge.
- No changes to the Betfan catalog as the sole source of Betfan odds.
