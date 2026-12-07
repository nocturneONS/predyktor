# Player Identity Resolution v2 — audit and implementation (2026-12-07)

## Findings from production data

- The pending identity queue contained 55 records at the start of this audit.
- The previous suggestion query required two matching full tokens. This excluded records whose only stable shared name component was the surname.
- Matching any arbitrary token would be unsafe: a test against the queue found that `S Mert Ozdemir` would incorrectly suggest `Mert Naci Turker` merely because the given name `Mert` matched.
- The queue also had an important idempotency case: review 68 (`Remondy Pagotto V.H.`, eFortuna ID `ufo:plyr:0x-009xx`) already had that provider ID linked to canonical profile `Remondy Pagotto Victor Hugo`, but the API did not include existing provider-ID links in its suggestions. A repeat approval could therefore fail or show misleading alternatives.
- Existing duplicate profile variants included identical distinct-token signatures in different orders or with repeated tokens, such as `Johan Alexander Rodriguez` / `Johan Alexander Rodriguez Rodriguez` and `Rejchtman Vinciguerra W.` / `W.Rejchtman Vinciguerra`.

## Resolution policy

1. Extract one surname key from normalized bookmaker and canonical names. Handle:
   - surname-first names with an internal one-letter initial (e.g. `Ozdemir S Mert`);
   - given-name-first names (e.g. `S Mert Ozdemir`);
   - punctuation and initials (e.g. `Ozdemir S.M.`);
   - trailing initials (e.g. `Remondy Pagotto V.H.`).
2. A single exact surname key is enough to produce a review candidate. It is not an automatic identity assignment.
3. Rank surname matches higher when additional given-name tokens match.
4. Prefer an existing provider-ID mapping above name-only suggestions.
5. Union stored and generated candidates, deduplicate identical player IDs, then suppress duplicate profiles with the same sorted distinct-token signature.
6. Manual search checks canonical names, confirmed aliases and provider display names. Results use the same token-signature deduplication.
7. The API accepts explicit manual selection separately from algorithmic suggestions.
8. When no canonical profile exists, an administrator can create one from the review card. The profile is created unverified; its source alias and provider ID are written atomically, the review is resolved, and an audit row is recorded. Exact-name duplicates and provider-ID collisions block creation.

## Database changes

- Added `public.tennis_player_surname_key(text)`, an immutable SQL helper used by both candidate generation and approval validation.
- Added narrowly scoped INSERT permissions for new canonical profiles, aliases and provider IDs, UPDATE permission for identity review status, audit INSERT and audit ID SELECT required by `RETURNING id`.
- The production role previously had SELECT grants but lacked the INSERT/UPDATE grants needed for identity decisions. This explains the earlier internal server error and is corrected by `20261207_player_identity_resolution_permissions.sql`.

## Verification performed on a disposable Neon branch

- Surname parser outputs:
  - `Ozdemir S Mert` → `ozdemir`
  - `S Mert Ozdemir` → `ozdemir`
  - `Ozdemir S.M.` → `ozdemir`
  - `Remondy Pagotto V.H.` → `pagotto`
  - `Mert Naci Turker` → `turker`
- The surname-only comparison no longer returns `Mert Naci Turker` for `S Mert Ozdemir`.
- The create-profile CTE successfully inserted a new unverified canonical profile, source alias, provider ID and audit record, and resolved the review on the disposable branch.
- The approval CTE successfully re-confirmed an already-linked provider ID for review 68 without creating a duplicate provider mapping.
- No production player, alias, provider ID or review row was modified during this audit.

## Remaining safety boundary

A surname match alone may return several people sharing that surname. Such results remain suggestions only. Administrators must select the correct profile or create a new unverified profile after checking the source context. No automatic player merges are performed.
