# PREDYKTOR — role and test-account operations

## Roles

The canonical role is stored in `app_private.user_profiles.role` in Neon:

| Role | Meaning |
| --- | --- |
| `user` | Standard account; assigned automatically to every new profile |
| `premium` | Premium entitlements |
| `admin` | Administrative access, including user role/status management |

The browser cannot submit or change `role` or `status` through `PATCH /me`. The user API synchronizes profile identity from the validated Supabase Auth user and preserves the existing database role on subsequent logins.

## Database permission

Migration: `db/migrations/20261206_user_role_admin_permissions.sql`.

The Worker database role receives column-level `UPDATE` only for `role` and `status` on `user_profiles`; profile identity fields remain protected. This grant has been applied to the production Neon branch.

## Admin API

All endpoints require a valid Supabase access token. Administrative endpoints additionally require an active profile with `role = 'admin'`.

- `GET /admin/users` — list up to 250 user profiles.
- `PATCH /admin/users/{auth_user_id}` — update only `role` and/or `status`.

Example request body:

```json
{ "role": "premium" }
```

Allowed roles: `user`, `premium`, `admin`.
Allowed statuses: `active`, `suspended`, `deleted`.

An administrator cannot demote or suspend their own account through this API. Role/status updates are parameterized SQL operations. The endpoint does not expose passwords, tokens, or Supabase Auth metadata.

## First administrator bootstrap

There is intentionally no public self-service admin bootstrap endpoint.

1. Create the first test identity in the Supabase Dashboard (Authentication → Users → Add user). Mark the email as confirmed in the dashboard so no SMTP delivery is needed.
2. Sign in to PREDYKTOR once. The authenticated user API creates the matching Neon profile with the default `user` role.
3. In the Neon SQL editor, run the following query after replacing the email with the exact address of that first account:

   ```sql
   UPDATE app_private.user_profiles
   SET role = 'admin', updated_at = now()
   WHERE lower(email) = lower('ADMIN_EMAIL_HERE')
   RETURNING auth_user_id, email, role, status;
   ```

4. Sign out and sign in again, then call `GET /me` or open the account panel to verify the profile role.
5. Create the other test identities in Supabase Dashboard and sign in with each once. They will receive the default `user` role. Use the admin API to change one to `premium`:

   ```http
   PATCH /admin/users/{auth_user_id}
   Authorization: Bearer <SUPABASE_ACCESS_TOKEN>
   Content-Type: application/json

   { "role": "premium" }
   ```

Use the exact `auth_user_id` returned by `GET /admin/users`.

## Test-only email configuration

- No custom SMTP is required for manually created users.
- Create users from the Supabase Dashboard and mark them confirmed; do not rely on public sign-up email delivery.
- Keep passwords unique and do not commit them to the repository.
- Do not use a public signup flow as an administrator bootstrap. The first admin must be elevated manually by a Neon database owner.
- Before public launch, revisit signup policy, SMTP, password recovery, rate limiting, and admin audit logging.

## Current limitations

- The role model and administrative API are implemented, but no billing/subscription automation is connected.
- Premium UI feature gates must be paired with backend authorization on each premium data/action endpoint. Hiding UI alone is not an access-control boundary.
- The admin user list is API-only in this phase; a dedicated administration screen can be added later.
