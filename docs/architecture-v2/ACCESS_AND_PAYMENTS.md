# Access policy, entitlements and payments (Stage 4)

Status 2026-12-18. Describes what the server enforces today, where plan
information lives, what is missing for paid subscriptions, and which product
decisions are still open. Product baseline: `PRODUCT_SCOPE.md`.

## 1. What the server enforces today

| Area | Free | Premium |
|---|---|---|
| Ordinary tips (`standard`) | 3 per day (Europe/Warsaw day), only `access_tier = free` tips, newest first | all |
| Value tips (`value`) | 3 per day, same rules | all |
| Strategic Value | not shown | not shown (rule not decided) |
| Dropping Odds | 3 strongest signals (`/dropping-odds`, public `/snapshot/dropping-odds`) | full list |
| Statistics attached to a tip | removed from the response | included |
| AI analysis | removed | removed (rule not decided) |
| Earlier days' tips | not shown | shown |
| Like / Unlike | only on tips the account can see | same |

Admin accounts are treated as Premium. Hiding in the UI is never the control;
every rule above is applied in `workers/user-api` / `workers/public-api`.

## 2. Single source of truth for the plan

`app_private.user_entitlements` (one row per account):

- no row → Free;
- `plan = premium` with `valid_until` NULL or in the future → Premium;
- `plan = premium` with `valid_until` in the past → Free again, automatically;
- `source`: `admin` / `manual` (granted by hand), `subscription` (payments, not
  built yet), `promotion`.

The older `user_profiles.role = 'premium'` is kept only for compatibility: when
an admin sets that role, the API writes the matching entitlement row; rows with
source `subscription` or `promotion` are never changed by a role edit.
Admin API: `GET|PATCH /admin/users/:id/entitlement` (`{ plan, valid_until }`).

## 3. Published tips lifecycle

- `draft` → `published` → `settled`; `draft|published` → `withdrawn`
  (`POST /admin/tips/:id/withdraw`, reason required). Other transitions are
  refused by the database trigger `published_tips_guard`.
- After publication the tip's identity (event, type, access tier, source
  prediction, publication time) never changes, and its content (market,
  selection, line, snapshot, analysis) changes only through
  `app_private.correct_published_tip` (`POST /admin/tips/:id/correction`):
  each correction appends a revision with before/after state and a reason
  (`published_tip_revisions`) and an audit row.
- Settlement is append-only (`published_tip_settlements`, revisions);
  `GET /admin/tips/:id/history` returns revisions, audit and settlements.

## 4. Payments, OwlTips pricing and policy

Superseded by the OwlTips documentation set in `docs/owltips/` (2026-12-18):
pricing (approved), Free/Premium permission table, payment architecture
(Stripe + CoinGate behind one entitlement model), operator verification,
implementation plan, tests and decision register. Payments are still not
implemented; see `docs/owltips/05-PLAN-WDROZENIA-I-TESTY.md`.
