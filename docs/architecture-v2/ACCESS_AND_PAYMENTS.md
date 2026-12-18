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

## 4. Payments — not implemented

There is no checkout, payment webhook, invoice or automatic renewal in the
code or database. Premium is granted only by an administrator. Before taking
money, the following has to exist:

1. Provider chosen (decision §5) and its checkout linked from the account page.
2. Webhook endpoint that verifies the provider signature and rejects anything
   unsigned or replayed (timestamp tolerance).
3. `payment_events` table with the provider event id as a unique key, so a
   duplicated webhook is a no-op; processing in one transaction with the
   entitlement change.
4. Out-of-order events resolved by the provider's event time / subscription
   state, not by arrival order (a late "renewed" must not undo a "cancelled").
5. Entitlement rows with `source = 'subscription'` and `valid_until` = paid
   period end (+ optional grace period); cancellation keeps access until the
   period ends; refund/chargeback ends it at once.
6. Invoices / receipts as required for the chosen provider and the company's
   tax setup; customer data kept out of the analytics database.
7. Tests: signature failure, duplicate event, out-of-order events, expiry,
   refund; staging with the provider's test mode first.

## 5. Open product decisions

| Decision | Options / note |
|---|---|
| Payment provider | e.g. Stripe (cards, Apple/Google Pay, subscriptions built in) or a Polish operator (Przelewy24, Tpay, PayU: BLIK and bank transfers, recurring support varies) |
| Price and billing periods | monthly / quarterly / yearly; trial or not |
| Strategic Value access | Premium only, or not offered yet |
| AI analysis access | Premium only, Free teaser, or hidden until reviewed |
| Free history | whether Free sees settled tips from earlier days (track record) |
| Value semantics | Value numbers before 2026-12-18 used contaminated market data (see `reports/ETAP2-market-inventory-2026-12-18.md`); the qualification rule needs to be fixed before Value tips are published |
