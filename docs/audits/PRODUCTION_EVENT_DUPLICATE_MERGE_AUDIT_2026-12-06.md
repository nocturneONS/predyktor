# Production duplicate-event merge audit (2026-12-06)

## Scope and policy

Production Neon audit and approved merge for seven duplicate tennis events on 2026-12-04.

- Matching time window is now **up to and including 35 minutes** for this audited player-pair/tournament-context rule.
- Candidate search at the 35-minute limit returned exactly these seven pairs; no additional cross-provider pair was found in the audited date range.
- The user explicitly approved retaining the eFortuna event as survivor and merging all seven pairs, including Ipek Oz – Julia Riera at 30 minutes.
- All seven merges were executed atomically in one transaction.
- No historical backfill or Worker deployment was performed.

## Merged pairs

The eFortuna event was retained in each case (it was the earlier-created record). Its scheduled time and metadata remain unchanged. The LVBet provider mapping was moved to the survivor, preserving provider IDs, provider metadata, raw payload, confidence, verification flag, source URL, and seen timestamps. Only `event_id` and `mapping_method` were changed on the moved mapping.

| Match | Retained canonical event | Removed duplicate event | Time delta |
|---|---|---|---:|
| Gavin Young – Daniel Siniakov | `d69cd62a-0336-48c0-ad60-acdb9e8b714d` (11:30Z) | `eca52a85-fd15-43f1-af80-caad86b631fd` (11:40Z) | 10 min |
| Filip Misolic – Hazem Naw | `94c47596-de70-4c90-ab06-212547daee0c` (11:30Z) | `1e58ffd5-5a87-4a1e-83a4-37469cabbec0` (11:45Z) | 15 min |
| Michael Geerts – Leo Raquillet | `1448b185-e559-47fc-8593-7257c3c95867` (12:00Z) | `06abf2c8-6137-45f7-bc5b-8fb7812b32e4` (12:20Z) | 20 min |
| Mina Hodzic – Shuai Zhang | `40d3aca9-c722-4dda-92f2-d3665cca7b50` (12:30Z) | `4e679db5-15c9-4f35-b8bc-9493fb57d41c` (12:40Z) | 10 min |
| Sergey Fomin – Lorenzo Angelini | `7eb978ba-b39e-4238-85e4-e76999688ebc` (14:40Z) | `564fa614-da78-4165-9d91-e5ff8e594d0b` (14:35Z) | 5 min |
| Ipek Oz – Julia Riera | `fac54320-77b3-486b-94b2-13b9a78d5745` (16:10Z) | `76f84ee3-7ec9-435e-a323-0e7208e9c1f2` (16:40Z) | 30 min |
| Teodora Kostovic – Weronika Falkowska | `f152b2cd-1f53-4042-a655-8d6c32134edf` (18:40Z) | `f54becd3-d27a-4612-be53-a8ce258d9010` (19:00Z) | 20 min |

## Transaction and rollback audit

Batch ID: `a2a4a9e7-5e8a-4f15-9c2a-202612060001`

A durable audit table, `public.tennis_event_merge_audit`, was created. For every merge it stores:
- survivor and removed event UUIDs;
- full JSON snapshots of both event rows before the merge;
- full JSON snapshots of both provider mapping rows before the merge;
- match label, merge rule, batch ID and timestamp.

The migration locked event and mapping rows, checked player identity, status, time delta (<=35 minutes), expected provider ownership and provider collision, wrote the audit snapshot, moved the LVBet mapping, and only then deleted the duplicate. Any failed assertion would have rolled back the entire transaction.

## Post-merge verification

All seven pairs passed post-merge checks:
- each retained event has exactly two mappings: `efortuna` and `lvbet`;
- each moved LVBet mapping carries `mapping_method = canonical_event_merge_audit_2026_12_06`;
- all seven removed event UUIDs are absent from `tennis_events`;
- all seven audit snapshots are present.

Global production counts after the transaction:
- provider mapping rows: **671** (unchanged);
- distinct events with provider mappings: **310** (down from 317);
- orphan provider mappings: **0**;
- audited merges in this batch: **7**.

## Database constraints inspected

- `tennis_events.id` is UUID primary key.
- `tennis_event_provider_ids.event_id` references `tennis_events.id` with `ON DELETE CASCADE`.
- `tennis_event_provider_ids` has unique `(provider, provider_event_id)`.
- The only foreign key referencing `tennis_events` found in `information_schema` is `tennis_event_provider_ids.event_id`.

## Rollback

The pre-merge event and mapping records are preserved in `tennis_event_merge_audit`. A rollback can recreate each removed event with its original UUID and restore its LVBet mapping from the JSON snapshots. Do not delete the audit records.


## Full-database audit and additional merge (2026-12-06)

A read-only scan of all currently mapped events searched cross-provider records with the same unordered canonical player pair and scheduled-time difference <=35 minutes. Candidate pairs were then checked for event status and tournament context. The scan found one additional qualifying duplicate pair:

| Match | Retained canonical event | Removed duplicate event | Time delta |
|---|---|---|---:|
| Anastasia Zolotareva – Darja Semenistaja | `716472f6-d6a4-471f-a232-e502f43f506d` (17:45Z; eFortuna + STS) | `dc42dd17-ca62-460a-896b-478c3ab2dc62` (17:10Z; LVBet) | 35 min |

Both rows have the same canonical player UUID pair, scheduled status, and Quito tournament context (one provider's competition label is `WTA_125`, the other's is country metadata `Ekwador`). The LVBet mapping was moved to the eFortuna/STS event, then the duplicate event row was deleted in a guarded transaction.

Additional batch ID: `b7c3d6a1-6f4a-4c89-9d6b-202612060001`.
The audit table contains the full pre-merge event and mapping snapshots for this eighth merge as well.

Post-merge verification for this pair: the retained event has exactly three mappings (`efortuna`, `sts`, `lvbet`), the removed event UUID no longer exists, and the moved LVBet mapping is marked `canonical_event_merge_audit_2026_12_06`.

The full scan returned no other candidate pairs satisfying same player pair and <=35-minute time delta across distinct providers. This is a conservative candidate audit; it does not assert that every possible provider feed identity variation has been discovered.

Updated production totals after eight merges:
- provider mapping rows: **671** (unchanged);
- distinct events with provider mappings: **309** (down from 317 before the seven-pair batch);
- orphan provider mappings: **0**;
- audited merges in the two batches: **8**.

## Resolver and CI status

- The shared resolver uses an inclusive **35-minute** window for both two-player and one-player candidate searches.
- Cloudflare Workers CI passed for head commit `c6db04f44ee913887dba0f7d90efd0891cad7d6e`.
- Superbet, LVBet, and STS PR workflow validation jobs completed successfully. Their deployment jobs were skipped because the event was `pull_request`; no production Worker was deployed by those runs.
- PR #100 is ready to merge after the final merge operation. Production deployment will be verified separately after merge.
