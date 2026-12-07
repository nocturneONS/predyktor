import { neon } from "@neondatabase/serverless";

interface Env {
  NEON_DATABASE_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  ALLOWED_ORIGINS?: string;
}

interface AuthUser {
  id: string;
  email?: string;
  user_metadata?: { full_name?: string; name?: string };
}

type UserRole = "user" | "premium" | "admin";
type UserStatus = "active" | "suspended" | "deleted";

interface UserProfile {
  auth_user_id: string;
  email: string;
  display_name: string | null;
  role: UserRole;
  status: UserStatus;
}

const MAX_BODY_BYTES = 48 * 1024;
const DEFAULT_ORIGINS = ["https://nocturneons.github.io"];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function allowedOrigins(env: Env): Set<string> {
  const configured = (env.ALLOWED_ORIGINS ?? DEFAULT_ORIGINS.join(","))
    .split(",").map((value) => value.trim()).filter(Boolean);
  return new Set(configured);
}

function corsHeaders(request: Request, env: Env): Headers {
  const headers = new Headers({
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type",
    "access-control-max-age": "86400",
    "vary": "Origin",
  });
  const origin = request.headers.get("Origin");
  if (origin && allowedOrigins(env).has(origin)) headers.set("access-control-allow-origin", origin);
  return headers;
}

function json(request: Request, env: Env, body: unknown, status = 200): Response {
  const headers = corsHeaders(request, env);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "private, no-store, max-age=0");
  headers.set("pragma", "no-cache");
  return new Response(JSON.stringify(body), { status, headers });
}

function errorResponse(request: Request, env: Env, status: number, code: string, message: string): Response {
  return json(request, env, { error: code, message }, status);
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function authenticate(request: Request, env: Env): Promise<AuthUser | null> {
  const authorization = request.headers.get("Authorization") ?? "";
  if (!/^Bearer\s+\S+$/i.test(authorization)) return null;
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) throw new Error("auth_not_configured");

  const response = await fetch(new URL("/auth/v1/user", env.SUPABASE_URL), {
    method: "GET",
    headers: {
      apikey: env.SUPABASE_PUBLISHABLE_KEY,
      authorization,
      accept: "application/json",
    },
  });
  if (!response.ok) return null;
  const user = await response.json() as AuthUser;
  if (!user?.id || !UUID_PATTERN.test(user.id)) return null;
  return user;
}

async function loadProfile(user: AuthUser, env: Env): Promise<UserProfile> {
  if (!env.NEON_DATABASE_URL) throw new Error("database_not_configured");
  const sql = neon(env.NEON_DATABASE_URL);
  const displayName = String(user.user_metadata?.full_name ?? user.user_metadata?.name ?? "").trim().slice(0, 80) || null;
  const profiles = await sql`
    INSERT INTO app_private.user_profiles (auth_user_id, email, display_name)
    VALUES (${user.id}::uuid, ${user.email ?? ""}, ${displayName})
    ON CONFLICT (auth_user_id) DO UPDATE
      SET email = EXCLUDED.email,
          display_name = COALESCE(EXCLUDED.display_name, app_private.user_profiles.display_name),
          updated_at = now()
    RETURNING auth_user_id::text, email, display_name, role, status
  ` as UserProfile[];
  const profile = profiles[0];
  if (!profile) throw new Error("profile_sync_failed");
  await sql`
    INSERT INTO app_private.user_settings (auth_user_id)
    VALUES (${user.id}::uuid)
    ON CONFLICT (auth_user_id) DO NOTHING
  `;
  return profile;
}

function validString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isRole(value: unknown): value is UserRole {
  return value === "user" || value === "premium" || value === "admin";
}

function isStatus(value: unknown): value is UserStatus {
  return value === "active" || value === "suspended" || value === "deleted";
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const origins = allowedOrigins(env);

    if (request.method === "OPTIONS") {
      if (origin && !origins.has(origin)) return errorResponse(request, env, 403, "origin_not_allowed", "Origin not allowed");
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json(request, env, { service: "predyktor-user-api", status: "ok" });
    }
    if (origin && !origins.has(origin)) return errorResponse(request, env, 403, "origin_not_allowed", "Origin not allowed");

    const isAdminRoute = url.pathname.startsWith("/admin/");
    const isAdminUsersRoute = url.pathname === "/admin/users" || /^\/admin\/users\/[0-9a-f-]{36}$/.test(url.pathname);
    if (!["/me", "/settings", "/favorites", "/saved-predictions"].includes(url.pathname) && !isAdminRoute) {
      return errorResponse(request, env, 404, "not_found", "Not found");
    }

    try {
      const user = await authenticate(request, env);
      if (!user) return errorResponse(request, env, 401, "unauthorized", "Valid sign-in required");
      const profile = await loadProfile(user, env);
      if (profile.status !== "active") return errorResponse(request, env, 403, "account_unavailable", "Account is not active");
      const sql = neon(env.NEON_DATABASE_URL!);

      if (isAdminRoute && profile.role !== "admin") {
        return errorResponse(request, env, 403, "admin_required", "Administrator access required");
      }

      if (url.pathname === "/admin/overview" && request.method === "GET") {
        const rows = await sql`
          WITH event_pairs AS (
            SELECT LEAST(player_a_id::text, player_b_id::text) AS p1,
                   GREATEST(player_a_id::text, player_b_id::text) AS p2,
                   (scheduled_at AT TIME ZONE 'Europe/Warsaw')::date AS local_date,
                   COUNT(*) AS n
            FROM tennis_events
            WHERE scheduled_at >= now() - interval '14 days'
              AND scheduled_at < now() + interval '14 days'
            GROUP BY 1,2,3
          ), duplicate_groups AS (
            SELECT COUNT(*) AS n FROM event_pairs WHERE n > 1
          ), cross_day_pairs AS (
            SELECT COUNT(*) AS n FROM (
              SELECT p1,p2 FROM event_pairs GROUP BY 1,2 HAVING COUNT(DISTINCT local_date) > 1
            ) q
          ), prediction_stats AS (
            SELECT COUNT(*) FILTER (WHERE status = 'settled') AS settled,
                   COUNT(*) FILTER (WHERE status <> 'settled') AS unsettled,
                   COUNT(*) FILTER (WHERE model_correct IS TRUE) AS model_correct,
                   COUNT(*) FILTER (WHERE model_correct IS FALSE) AS model_wrong
            FROM predictions
          )
          SELECT
            (SELECT COUNT(*) FROM tennis_player_identity_review WHERE status = 'pending')::int AS pending_identity_reviews,
            (SELECT COUNT(*) FROM betfan_alias_review WHERE status = 'pending')::int AS pending_betfan_aliases,
            (SELECT n FROM duplicate_groups)::int AS same_day_duplicate_groups,
            (SELECT n FROM cross_day_pairs)::int AS cross_day_candidate_pairs,
            (SELECT settled FROM prediction_stats)::int AS settled_predictions,
            (SELECT unsettled FROM prediction_stats)::int AS unsettled_predictions,
            (SELECT model_correct FROM prediction_stats)::int AS model_correct,
            (SELECT model_wrong FROM prediction_stats)::int AS model_wrong,
            (SELECT COUNT(*) FROM admin_csv_import_batches WHERE status IN ('staging','review'))::int AS csv_batches_in_review
        `;
        const pickStats = await sql`
          SELECT COALESCE(result_type, 'unknown') AS result_type,
                 COUNT(*)::int AS total,
                 COUNT(*) FILTER (WHERE model_correct IS TRUE)::int AS correct,
                 COUNT(*) FILTER (WHERE model_correct IS FALSE)::int AS incorrect
          FROM predictions WHERE status = 'settled'
          GROUP BY result_type ORDER BY total DESC
        `;
        return json(request, env, { overview: rows[0], pick_stats: pickStats });
      }

      if (url.pathname === "/admin/identity-review" && request.method === "GET") {
        const status = url.searchParams.get("status") ?? "pending";
        if (!["pending", "resolved", "rejected"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_status", "Invalid review status");
        }
        const rows = await sql`
          SELECT r.id, r.observed_name, r.normalized_name, r.provider,
                 r.provider_player_id, r.candidate_player_ids, r.source_context,
                 r.status, r.created_at, r.updated_at,
                 COALESCE((
                   SELECT jsonb_agg(jsonb_build_object(
                     'id', p.id::text, 'display_name', p.display_name,
                     'country_code', p.country_code, 'is_verified', p.is_verified
                   ) ORDER BY p.display_name)
                   FROM tennis_players p
                   WHERE p.id::text IN (
                     SELECT jsonb_array_elements_text(r.candidate_player_ids)
                   )
                 ), '[]'::jsonb) AS candidates
          FROM tennis_player_identity_review r
          WHERE r.status = ${status}
          ORDER BY r.created_at DESC LIMIT 200
        `;
        return json(request, env, { reviews: rows });
      }

      if (url.pathname === "/admin/events/review" && request.method === "GET") {
        const rows = await sql`
          WITH recent AS (
            SELECT e.id, e.player_a_id, e.player_b_id, e.scheduled_at,
                   e.tournament_name, e.competition_label,
                   pa.display_name AS player_a, pb.display_name AS player_b,
                   LEAST(e.player_a_id::text, e.player_b_id::text) AS p1,
                   GREATEST(e.player_a_id::text, e.player_b_id::text) AS p2,
                   (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date AS local_date,
                   COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
                     'provider', m.provider, 'provider_event_id', m.provider_event_id,
                     'mapping_method', m.mapping_method, 'confidence', m.confidence,
                     'is_verified', m.is_verified
                   )) FILTER (WHERE m.id IS NOT NULL), '[]'::jsonb) AS providers
            FROM tennis_events e
            JOIN tennis_players pa ON pa.id=e.player_a_id
            JOIN tennis_players pb ON pb.id=e.player_b_id
            LEFT JOIN tennis_event_provider_ids m ON m.event_id=e.id
            WHERE e.scheduled_at >= now() - interval '14 days'
              AND e.scheduled_at < now() + interval '14 days'
            GROUP BY e.id,pa.display_name,pb.display_name
          ), pair_counts AS (
            SELECT p1,p2,COUNT(DISTINCT local_date) AS date_count
            FROM recent GROUP BY p1,p2
          ), paired AS (
            SELECT r.*, COUNT(*) OVER (PARTITION BY r.p1,r.p2,r.local_date) AS same_day_count,
                   pc.date_count
            FROM recent r JOIN pair_counts pc ON pc.p1=r.p1 AND pc.p2=r.p2
          )
          SELECT id::text AS event_id, player_a, player_b, scheduled_at,
                 local_date, tournament_name, competition_label, providers,
                 CASE WHEN same_day_count > 1 THEN 'same_day_duplicate' ELSE 'cross_day_candidate' END AS review_reason
          FROM paired WHERE same_day_count > 1 OR date_count > 1
          ORDER BY local_date DESC, player_a, player_b LIMIT 300
        `;
        return json(request, env, { events: rows, note: "Read-only candidate list. No event is merged automatically." });
      }

      if (url.pathname === "/admin/csv/batches" && request.method === "GET") {
        const rows = await sql`
          SELECT id::text, original_filename, source_tour, file_sha256, schema_version,
                 total_rows, accepted_rows, rejected_rows, status, metadata,
                 created_at, updated_at, reviewed_at
          FROM admin_csv_import_batches ORDER BY created_at DESC LIMIT 100
        `;
        return json(request, env, { batches: rows });
      }

      if (url.pathname === "/admin/csv/batches" && request.method === "POST") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["original_filename","source_tour","file_sha256","schema_version","total_rows","metadata"].includes(key))
          || !validString(body.original_filename, 240)
          || !["ATP","WTA","CHALLENGER","QUALIFY","WTA125"].includes(String(body.source_tour))
          || !/^[a-f0-9]{64}$/i.test(String(body.file_sha256 ?? ""))
          || !validString(body.schema_version, 40)
          || !Number.isInteger(body.total_rows) || Number(body.total_rows) < 0 || Number(body.total_rows) > 500000) {
          return errorResponse(request, env, 400, "invalid_csv_batch", "Invalid CSV batch metadata");
        }
        const rows = await sql`
          INSERT INTO admin_csv_import_batches
            (original_filename, source_tour, file_sha256, schema_version, total_rows, metadata, created_by)
          VALUES
            (${String(body.original_filename).trim()}, ${body.source_tour},
             ${String(body.file_sha256).toLowerCase()}, ${String(body.schema_version)},
             ${Number(body.total_rows)}, ${JSON.stringify(body.metadata ?? {})}::jsonb, ${user.id}::uuid)
          ON CONFLICT (file_sha256, source_tour, schema_version) DO NOTHING
          RETURNING id::text, original_filename, source_tour, total_rows, status
        `;
        if (!rows.length) return errorResponse(request, env, 409, "csv_batch_exists", "This file has already been submitted for this tour and schema");
        return json(request, env, { batch: rows[0] }, 201);
      }

      const csvRowsMatch = url.pathname.match(/^\\/admin\\/csv\\/batches\\/([0-9a-f-]{36})\\/rows$/i);
      if (csvRowsMatch && request.method === "POST") {
        const batchId = csvRowsMatch[1];
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => key !== "rows") || !Array.isArray(body.rows)
          || body.rows.length < 1 || body.rows.length > 100) {
          return errorResponse(request, env, 400, "invalid_csv_rows", "Submit between 1 and 100 CSV rows per request");
        }
        const batch = await sql`SELECT id, status FROM admin_csv_import_batches WHERE id=${batchId}::uuid LIMIT 1`;
        if (!batch.length) return errorResponse(request, env, 404, "csv_batch_not_found", "CSV batch not found");
        if (batch[0].status !== "staging") return errorResponse(request, env, 409, "csv_batch_locked", "CSV batch is no longer accepting rows");
        let inserted = 0;
        for (const item of body.rows) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            return errorResponse(request, env, 400, "invalid_csv_row", "Each row must be an object");
          }
          const row = item as Record<string, unknown>;
          if (!Number.isInteger(row.row_number) || Number(row.row_number) < 1
            || !row.source_record || typeof row.source_record !== "object" || Array.isArray(row.source_record)
            || JSON.stringify(row.source_record).length > 12000) {
            return errorResponse(request, env, 400, "invalid_csv_row", "Invalid CSV row payload");
          }
          const errors = Array.isArray(row.validation_errors) ? row.validation_errors.slice(0, 20) : [];
          const result = await sql`
            INSERT INTO admin_csv_import_rows
              (batch_id, row_number, source_record, normalized_record, validation_status, validation_errors)
            VALUES
              (${batchId}::uuid, ${Number(row.row_number)},
               ${JSON.stringify(row.source_record)}::jsonb,
               ${row.normalized_record ? JSON.stringify(row.normalized_record) : null}::jsonb,
               ${["valid","invalid","duplicate","needs_review"].includes(String(row.validation_status)) ? String(row.validation_status) : "pending"},
               ${JSON.stringify(errors)}::jsonb)
            ON CONFLICT (batch_id, row_number) DO NOTHING
            RETURNING id
          `;
          inserted += result.length;
        }
        await sql`
          UPDATE admin_csv_import_batches
          SET status='review', updated_at=now()
          WHERE id=${batchId}::uuid AND status='staging'
        `;
        return json(request, env, { inserted });
      }

      if (url.pathname === "/admin/users") {
        if (profile.role !== "admin") return errorResponse(request, env, 403, "admin_required", "Administrator access required");
        if (request.method !== "GET") return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
        const rows = await sql`
          SELECT auth_user_id::text, email, display_name, role, status, created_at, updated_at
          FROM app_private.user_profiles
          ORDER BY created_at DESC
          LIMIT 250
        `;
        return json(request, env, { users: rows });
      }

      if (url.pathname.startsWith("/admin/users/")) {
        if (profile.role !== "admin") return errorResponse(request, env, 403, "admin_required", "Administrator access required");
        if (request.method !== "PATCH") return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
        const targetId = url.pathname.slice("/admin/users/".length);
        if (!UUID_PATTERN.test(targetId)) return errorResponse(request, env, 400, "invalid_user_id", "Invalid user identifier");
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["role", "status"].includes(key))
          || (body.role === undefined && body.status === undefined)
          || (body.role !== undefined && !isRole(body.role))
          || (body.status !== undefined && !isStatus(body.status))) {
          return errorResponse(request, env, 400, "invalid_user_update", "Only valid role and status changes are allowed");
        }
        if (targetId.toLowerCase() === user.id.toLowerCase()
          && ((body.role !== undefined && body.role !== "admin") || (body.status !== undefined && body.status !== "active"))) {
          return errorResponse(request, env, 409, "self_lockout_prevented", "You cannot remove your own administrator access or suspend your own account");
        }
        const rows = await sql`
          UPDATE app_private.user_profiles
          SET role = COALESCE(${body.role ?? null}, role),
              status = COALESCE(${body.status ?? null}, status),
              updated_at = now()
          WHERE auth_user_id = ${targetId}::uuid
          RETURNING auth_user_id::text, email, display_name, role, status, created_at, updated_at
        `;
        if (!rows.length) return errorResponse(request, env, 404, "user_not_found", "User not found");
        return json(request, env, { user: rows[0] });
      }

      if (url.pathname === "/me" && request.method === "GET") {
        const settings = await sql`
          SELECT locale, timezone, email_notifications
          FROM app_private.user_settings
          WHERE auth_user_id = ${user.id}::uuid
          LIMIT 1
        `;
        return json(request, env, { user: { id: user.id, email: profile.email }, profile, settings: settings[0] ?? null });
      }

      if (url.pathname === "/me" && request.method === "PATCH") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => key !== "display_name")
          || (body.display_name !== undefined && body.display_name !== null && typeof body.display_name !== "string")) {
          return errorResponse(request, env, 400, "invalid_body", "Only display_name can be changed");
        }
        const displayName = body.display_name === undefined
          ? profile.display_name
          : String(body.display_name ?? "").trim().slice(0, 80) || null;
        const rows = await sql`
          UPDATE app_private.user_profiles
          SET display_name = ${displayName}, updated_at = now()
          WHERE auth_user_id = ${user.id}::uuid
          RETURNING auth_user_id::text, email, display_name, role, status
        ` as UserProfile[];
        return json(request, env, { profile: rows[0] });
      }

      if (url.pathname === "/settings" && request.method === "PATCH") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["locale", "timezone", "email_notifications"].includes(key))) {
          return errorResponse(request, env, 400, "invalid_body", "Invalid settings data");
        }
        const existing = await sql`
          SELECT locale, timezone, email_notifications
          FROM app_private.user_settings
          WHERE auth_user_id = ${user.id}::uuid
          LIMIT 1
        `;
        const locale = body.locale === undefined ? existing[0]?.locale : body.locale;
        const timezone = body.timezone === undefined ? existing[0]?.timezone : body.timezone;
        const notifications = body.email_notifications === undefined ? existing[0]?.email_notifications : body.email_notifications;
        if (!validString(locale, 12) || !validString(timezone, 80) || typeof notifications !== "boolean") {
          return errorResponse(request, env, 400, "invalid_settings", "Invalid settings data");
        }
        const rows = await sql`
          UPDATE app_private.user_settings
          SET locale = ${locale}, timezone = ${timezone},
              email_notifications = ${notifications}, updated_at = now()
          WHERE auth_user_id = ${user.id}::uuid
          RETURNING locale, timezone, email_notifications
        `;
        return json(request, env, { settings: rows[0] });
      }

      if (url.pathname === "/favorites" && request.method === "GET") {
        const rows = await sql`
          SELECT entity_type, entity_key, created_at
          FROM app_private.user_favorites
          WHERE auth_user_id = ${user.id}::uuid
          ORDER BY created_at DESC
          LIMIT 500
        `;
        return json(request, env, { favorites: rows });
      }
      if (url.pathname === "/favorites" && request.method === "POST") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["entity_type", "entity_key"].includes(key))
          || !["player", "match"].includes(String(body.entity_type)) || !validString(body.entity_key, 256)) {
          return errorResponse(request, env, 400, "invalid_favorite", "Invalid favorite data");
        }
        const rows = await sql`
          INSERT INTO app_private.user_favorites (auth_user_id, entity_type, entity_key)
          VALUES (${user.id}::uuid, ${String(body.entity_type)}, ${body.entity_key.trim()})
          ON CONFLICT (auth_user_id, entity_type, entity_key) DO NOTHING
          RETURNING entity_type, entity_key, created_at
        `;
        return json(request, env, { favorite: rows[0] ?? null }, rows.length ? 201 : 200);
      }
      if (url.pathname === "/favorites" && request.method === "DELETE") {
        const entityType = url.searchParams.get("entity_type") ?? "";
        const entityKey = url.searchParams.get("entity_key") ?? "";
        if (!["player", "match"].includes(entityType) || !validString(entityKey, 256)) {
          return errorResponse(request, env, 400, "invalid_favorite", "Invalid favorite identifier");
        }
        const rows = await sql`
          DELETE FROM app_private.user_favorites
          WHERE auth_user_id = ${user.id}::uuid
            AND entity_type = ${entityType}
            AND entity_key = ${entityKey}
          RETURNING id
        `;
        return json(request, env, { deleted: rows.length });
      }

      if (url.pathname === "/saved-predictions" && request.method === "GET") {
        const rows = await sql`
          SELECT prediction_key, title, payload, created_at, updated_at
          FROM app_private.user_saved_predictions
          WHERE auth_user_id = ${user.id}::uuid
          ORDER BY updated_at DESC
          LIMIT 100
        `;
        return json(request, env, { predictions: rows });
      }
      if (url.pathname === "/saved-predictions" && request.method === "POST") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["prediction_key", "title", "payload"].includes(key))
          || !validString(body.prediction_key, 180) || !validString(body.title, 180)
          || !body.payload || typeof body.payload !== "object" || Array.isArray(body.payload)
          || JSON.stringify(body.payload).length > 32_000) {
          return errorResponse(request, env, 400, "invalid_prediction", "Invalid saved prediction");
        }
        const rows = await sql`
          INSERT INTO app_private.user_saved_predictions (auth_user_id, prediction_key, title, payload)
          VALUES (${user.id}::uuid, ${body.prediction_key.trim()}, ${body.title.trim()}, ${JSON.stringify(body.payload)}::jsonb)
          ON CONFLICT (auth_user_id, prediction_key) DO UPDATE
            SET title = EXCLUDED.title, payload = EXCLUDED.payload, updated_at = now()
          RETURNING prediction_key, title, payload, created_at, updated_at
        `;
        return json(request, env, { prediction: rows[0] }, 201);
      }
      if (url.pathname === "/saved-predictions" && request.method === "DELETE") {
        const key = url.searchParams.get("prediction_key") ?? "";
        if (!validString(key, 180)) return errorResponse(request, env, 400, "invalid_prediction", "Invalid prediction identifier");
        const rows = await sql`
          DELETE FROM app_private.user_saved_predictions
          WHERE auth_user_id = ${user.id}::uuid AND prediction_key = ${key}
          RETURNING id
        `;
        return json(request, env, { deleted: rows.length });
      }

      return errorResponse(request, env, 405, "method_not_allowed", "Method not allowed");
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown_error";
      if (message === "auth_not_configured" || message === "database_not_configured") {
        return errorResponse(request, env, 503, "service_not_configured", "Service is not configured");
      }
      console.error("[predyktor-user-api] request failed", message);
      return errorResponse(request, env, 500, "internal_error", "Internal server error");
    }
  },
};
