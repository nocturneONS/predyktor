# Production duplicate-event merge audit (2026-12-06)

## Scope and safety

This report covers seven duplicate candidates in the production Neon database for 2026-12-04. It is an audit and migration plan only.

- No production rows were changed.
- No event was merged or deleted.
- No provider mapping was reassigned.
- The branch/PR remains unmerged; deployment jobs for commit `749a7f6a751eb43c2dba19cc14e5761344baa63b` were skipped.

## Candidate pairs

The proposed survivor is the eFortuna event in each pair because it is the earlier-created record in all seven cases. This is a proposed deterministic choice, not a claim that eFortuna is intrinsically more authoritative. Its scheduled time and event metadata would remain unchanged.

| Match | eFortuna survivor event | LVBet duplicate event | Time delta |
|---|---|---|---:|
| Gavin Young – Daniel Siniakov | `d69cd62a-0336-48c0-ad60-acdb9e8b714d` (11:30Z) | `eca52a85-fd15-43f1-af80-caad86b631fd` (11:40Z) | 10 min |
| Filip Misolic – Hazem Naw | `94c47596-de70-4c90-ab06-212547daee0c` (11:30Z) | `1e58ffd5-5a87-4a1e-83a4-37469cabbec0` (11:45Z) | 15 min |
| Michael Geerts – Leo Raquillet | `1448b185-e559-47fc-8593-7257c3c95867` (12:00Z) | `06abf2c8-6137-45f7-bc5b-8fb7812b32e4` (12:20Z) | 20 min |
| Mina Hodzic – Shuai Zhang | `40d3aca9-c722-4dda-92f2-d3665cca7b50` (12:30Z) | `4e679db5-15c9-4f35-b8bc-9493fb57d41c` (12:40Z) | 10 min |
| Sergey Fomin – Lorenzo Angelini | `7eb978ba-b39e-4238-85e4-e76999688ebc` (14:40Z) | `564fa614-da78-4165-9d91-e5ff8e594d0b` (14:35Z) | 5 min |
| Ipek Oz – Julia Riera | `fac54320-77b3-486b-94b2-13b9a78d5745` (16:10Z) | `76f84ee3-7ec9-435e-a323-0e7208e9c1f2` (16:40Z) | 30 min |
| Teodora Kostovic – Weronika Falkowska | `f152b2cd-1f53-4042-a655-8d6c32134edf` (18:40Z) | `f54becd3-d27a-4612-be53-a8ce258d9010` (19:00Z) | 20 min |

Each event currently has one mapping: eFortuna on the proposed survivor and LVBet on the proposed duplicate. All seven have the same unordered canonical player pair. Tournament labels are compatible after removing court/surface and promotional text. The competition labels that contain only a country (e.g. Slovakia, Egypt, Greece, France) are unknown category metadata, not a category conflict.

**Special review:** Ipek Oz – Julia Riera is exactly on the 30-minute matching boundary. Keep this pair separately reviewable and do not include it in an unattended merge batch.

## Database constraints inspected

- `tennis_events.id` is UUID primary key.
- `tennis_event_provider_ids.event_id` references `tennis_events.id` with `ON DELETE CASCADE`.
- `tennis_event_provider_ids` has unique `(provider, provider_event_id)`.
- The only foreign key referencing `tennis_events` found in `information_schema` is `tennis_event_provider_ids.event_id`.
- No unique constraint prevents multiple providers mapping to one canonical event.
- Mapping columns include `provider`, `provider_event_id`, `mapping_method`, `confidence`, `is_verified`, `first_seen_at`, `last_seen_at`, and provider metadata fields.

## Required transaction protocol (not executed)

For each approved pair:

1. Acquire transaction-scoped advisory locks for both event UUIDs in deterministic sorted order.
2. Re-read both events and their mappings under row locks.
3. Assert that both events still exist, their unordered player IDs match, and scheduled times remain within the approved threshold.
4. Assert that the survivor has no mapping from the same provider as the duplicate mapping.
5. Copy/repoint the duplicate's provider mapping to the survivor, preserving its provider IDs, category/tournament IDs, slug, source URL, raw payload, confidence, verification flag, and seen timestamps. Set `mapping_method` to an explicit audited merge value (e.g. `canonical_event_merge_audit_2026_12_06`).
6. Verify that both provider mappings now point to the survivor and that no mapping remains on the duplicate.
7. Delete the duplicate event only after the mapping has been moved and all assertions pass.
8. Verify final row counts and mapping uniqueness before commit.

Any failed assertion must raise an exception and roll back the entire transaction. The batch should be atomic per pair or use a savepoint per pair, with a durable audit record outside the deleted event row.

## Rollback requirements

Before any write, export both event rows and all their provider mapping rows for every pair. A rollback must recreate the deleted event with its original UUID and restore the LVBet mapping to that UUID. Do not rely on reconstructing raw payload or provider metadata from current feeds.

## Remaining gate before execution

- Reconfirm candidate event rows and mappings immediately before the write.
- Review the Quito boundary pair independently.
- Confirm the proposed eFortuna-survivor policy and the choice to retain its scheduled time/metadata.
- Obtain explicit authorization to modify production Neon data.

Until those gates are satisfied, this document is the plan only; it is not an executable migration and no production write should be run.
