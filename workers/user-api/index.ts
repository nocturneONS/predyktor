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
  if (!/^Bearer\\s+\\S+$/i.test(authorization)) return null;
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

    const isAdminUsersRoute = url.pathname === "/admin/users" || /^\\/admin\\/users\\/[0-9a-f-]{36}$/.test(url.pathname);
    if (!["/me", "/settings", "/favorites", "/saved-predictions"].includes(url.pathname) && !isAdminUsersRoute) {
      return errorResponse(request, env, 404, "not_found", "Not found");
    }

    try {
      const user = await authenticate(request, env);
      if (!user) return errorResponse(request, env, 401, "unauthorized", "Valid sign-in required");
      const profile = await loadProfile(user, env);
      if (profile.status !== "active") return errorResponse(request, env, 403, "account_unavailable", "Account is not active");
      const sql = neon(env.NEON_DATABASE_URL!);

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
