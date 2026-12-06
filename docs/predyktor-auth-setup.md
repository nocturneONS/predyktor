# PREDYKTOR Auth — rollout checklist

## Architecture

- Supabase Auth project: `predyktor-auth` (`aruivojpzsotaenoppti`, Frankfurt / eu-central-1).
- Neon remains the application database. User-owned data is isolated in the non-public `app_private` schema.
- The static frontend talks to Supabase Auth for email/password identity and to the dedicated `predyktor-user-api` Worker for private user data.
- The existing `predyktor-public-api` remains unchanged and public/read-only.

## Supabase Dashboard configuration

In **Authentication → URL Configuration**:

- Site URL: `https://nocturneons.github.io/predyktor-www/`
- Additional Redirect URLs: `https://nocturneons.github.io/predyktor-www/**`

In **Authentication → Providers → Email**:

- Enable email/password sign-up.
- Keep email confirmation enabled.
- Configure custom SMTP before public launch. The default SMTP service is intended for testing and has strict delivery limits.
- Ensure the confirmation and password recovery email templates use the Supabase confirmation URL.

The frontend uses the exact project URL and publishable key. The publishable key is public by design; never place a Supabase secret/service-role key in the browser.

## Neon schema

Migration: `db/migrations/20261206_user_auth_foundation.sql`

Tables created under `app_private`:

- `user_profiles`: identity mapping and server-controlled role/status.
- `user_settings`: locale, timezone and notification preference.
- `user_favorites`: per-user player/match favorites.
- `user_saved_predictions`: saved prediction payloads.

The `role` column is never accepted from the browser. Only trusted backend/admin operations may grant `premium` or `admin`.

## Database credential and Worker deployment

Before deploying the Worker:

1. Apply the Neon migration after review.
2. Create a dedicated least-privilege Neon login role for the Worker. Example SQL (replace the placeholder with a newly generated password and execute only after reviewing the migration):

   ```sql
   CREATE ROLE predyktor_user_api
     LOGIN PASSWORD '<GENERATE_A_LONG_RANDOM_PASSWORD>'
     NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
   GRANT CONNECT ON DATABASE neondb TO predyktor_user_api;
   GRANT USAGE ON SCHEMA app_private TO predyktor_user_api;
   GRANT SELECT, INSERT, UPDATE, DELETE
     ON ALL TABLES IN SCHEMA app_private TO predyktor_user_api;
   GRANT USAGE, SELECT
     ON ALL SEQUENCES IN SCHEMA app_private TO predyktor_user_api;
   ```

   Do not reuse the public odds API credential. Build the role's Neon connection URI and store it as a secret; never commit the password or URI.
3. Add that connection URI as the GitHub Actions secret `NEON_USER_DATABASE_URL` in `nocturneONS/predyktor`.
4. Ensure `CLOUDFLARE_API_TOKEN` exists for the repository workflow.
5. Merge this PR to `main` only after the migration, DB role and secret are ready; the workflow then deploys `predyktor-user-api`.

Worker routes:

- `GET /me`, `PATCH /me`
- `PATCH /settings`
- `GET|POST|DELETE /favorites`
- `GET|POST|DELETE /saved-predictions`

Every private request validates its bearer token against Supabase Auth's `/auth/v1/user` endpoint before using the authenticated UUID in SQL. Private responses are `no-store`; CORS is restricted to the PREDYKTOR GitHub Pages origin.

## Not part of this rollout

- No migration of existing localStorage favorites yet. That requires a separate, explicit merge strategy for anonymous browser data and signed-in accounts.
- No billing/subscription automation or self-service role changes.
- No changes to the existing public odds API.
