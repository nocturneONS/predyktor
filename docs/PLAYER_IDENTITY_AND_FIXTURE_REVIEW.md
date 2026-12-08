# Player identity and unresolved bookmaker fixture review

## Identity invariants

- `tennis_players` remains the canonical player registry. Provider names never create a new canonical player unless the provider is the configured canonical source and the existing creation rules allow it.
- A player is selectable as a historical candidate only when the active profile has both a `predyktor_archive` provider ID (or a tour-scoped `predyktor_archive:*` ID) and a confirmed `predyktor_archive` display-name alias. Provisional profiles are excluded. This is enforced by `tennis_player_has_archive_identity()` in the API, the approval function and non-creating player resolution.
- STS and the legacy Python eFortuna/BETFAN import paths are bookmaker feeds, not exceptions to the historical-source rule. They may resolve only archive-backed profiles; they cannot create a player or overwrite the archive-backed canonical display name. The Python registry defaults to no creation and explicitly rejects any attempt by a bookmaker provider to enable it. Initial-only names are never resolved globally or saved as aliases. If either participant is unresolved, both names are reviewed with the complete fixture context and the fixture, event mapping, markets and odds are not written. Once the administrator confirms the missing alias, the next provider ingest can safely create the event.
- Exact normalized canonical names and confirmed aliases are preferred. A confirmed alias is usable across providers only while its normalized value is unique among active canonical players. Initial-only spellings can be considered only by a separate two-participant, date-and-tournament contextual event resolver; they are not accepted as standalone player identities.
- Initials-only spellings are not promoted to global aliases. Generic labels such as `Typ A`, `Player B`, `Winner` and `Loser` are not player-name evidence.
- A bookmaker fixture is linked automatically only when both participants independently match one canonical pair, the Warsaw calendar date matches, and any meaningful tournament names do not conflict. Missing or generic tournament labels are treated as unavailable context, not as evidence.
- Multiple viable canonical events, a conflicting tournament, or insufficient participant evidence are unresolved. The prediction path must not use a fixture that has not resolved to both canonical player IDs.

## Unresolved event queue

The existing `admin_event_match_reviews` table is the durable queue. The resolver stores the provider, provider event ID, both observed participant names, source fixture payload, date, tournament/category context, reason and candidate event IDs. Upserts update only pending/deferred rows; approved and rejected decisions are not overwritten by ingestion.

The existing admin console receives a dedicated **Nierozpoznane mecze** view. It shows the full bookmaker fixture, partial canonical event candidates and separate canonical-player searches for both sides.

Admin actions:

- **Approve:** select two existing active, archive-backed canonical players. A guarded database function requires both historical archive identities and exactly one canonical event for the selected pair and Warsaw date, checks provider mapping and alias collisions, then atomically persists the provider aliases, provider-event mapping, review decision and audit record.
- **No suitable candidate:** defer the event review and create individual player identity reviews for both observed names. No player profiles are created.
- **Reject / defer:** retain the decision and audit it. Neither action enables prediction.

## Durable manual decisions

Manual approval writes a verified `tennis_event_provider_ids` mapping with `mapping_method='admin_manual_identity_review'`. The next ingest reuses that mapping only when the same provider event ID still carries the exact approved participant pair and Warsaw date; a changed payload fails closed and must be reviewed again.

Full confirmed names are also stored in `tennis_player_aliases`. Names containing initials are deliberately not promoted to global aliases; the verified provider-event mapping remains the durable decision for that exact fixture.

When a previously deferred event later becomes unambiguous through confirmed aliases, the resolver marks its review approved automatically and records the canonical event ID.

## Rollout

1. Apply `migrations/20261208_admin_event_match_review.sql` to a staging Neon branch and validate both database functions and the user-API role grants.
2. Deploy the backend user API and provider Workers only after the staging validation and explicit production approval.
3. Deploy the companion `predyktor-www` admin-console PR after the backend endpoints are available. Both identity review search and fixture review search request archive-only candidates.
4. Apply the migration to production before enabling the new API/Worker code. Production schema and data are not changed by the implementation PRs.

## Current implementation branches

- Backend: `feat/player-identity-review-v2`
- Admin console: `feat/unresolved-fixture-review-panel`

Both changes are held in draft pull requests. No production migration, merge or deployment is part of this implementation stage.
