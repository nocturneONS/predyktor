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

    let failureStage = "authenticate";
    try {
      const user = await authenticate(request, env);
      if (!user) return errorResponse(request, env, 401, "unauthorized", "Valid sign-in required");
      failureStage = "load_profile";
      const profile = await loadProfile(user, env);
      failureStage = "route";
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
            (SELECT COUNT(*) FROM prediction_archive_identity_reviews WHERE status='pending')::int AS pending_archive_identity_reviews,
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

      if (url.pathname === "/admin/players/search" && request.method === "GET") {
        const query = (url.searchParams.get("q") ?? "").trim().slice(0,80);
        if (query.length < 2) return json(request, env, { players: [] });
        const pattern = `%${query.replace(/[\\%_]/g, "")}%`;
        const rows = await sql`
          SELECT id::text,display_name,country_code,is_verified
          FROM tennis_players
          WHERE merged_into_player_id IS NULL AND display_name ILIKE ${pattern}
          ORDER BY is_verified DESC,display_name LIMIT 30
        `;
        return json(request, env, { players: rows });
      }

      if (url.pathname === "/admin/identity-review" && request.method === "GET") {
        const status = url.searchParams.get("status") ?? "pending";
        if (!["pending", "resolved", "rejected"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_status", "Invalid review status");
        }
        const rows = await sql`
          SELECT r.id, r.observed_name, r.normalized_name, r.provider,
                 r.provider_player_id, r.candidate_player_ids,
                 jsonb_build_object('reason',r.source_context->>'reason','resolution_note',r.source_context->>'resolution_note',
                   'known_opponent_name',r.source_context->>'known_opponent_name',
                   'candidate_canonical_opponent',r.source_context->>'candidate_canonical_opponent') AS source_context,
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

      if (url.pathname === "/admin/archive-identity-review" && request.method === "GET") {
        const status = url.searchParams.get("status") ?? "pending";
        if (!["pending","approved","rejected","deferred"].includes(status)) {
          return errorResponse(request, env, 400, "invalid_status", "Invalid archive identity review status");
        }
        const rows = await sql`
          SELECT r.id, r.event_id::text, r.player_id::text, r.tour, r.observed_name,
                 r.candidate_archive_ids, r.source_context, r.status,
                 r.selected_archive_player_id, r.created_at, r.reviewed_at,
                 p.display_name AS canonical_player_name, p.country_code,
                 e.tournament_name, e.scheduled_at,
                 COALESCE(op.display_name, '') AS opponent_name
          FROM prediction_archive_identity_reviews r
          JOIN tennis_players p ON p.id=r.player_id
          JOIN tennis_events e ON e.id=r.event_id
          LEFT JOIN tennis_players op ON op.id=CASE
            WHEN e.player_a_id=r.player_id THEN e.player_b_id ELSE e.player_a_id END
          WHERE r.status=${status}
          ORDER BY r.created_at DESC LIMIT 300
        `;
        return json(request, env, { reviews: rows });
      }

      const archiveDecision = url.pathname.match(/^\/admin\/archive-identity-review\/(\d+)\/decision$/);
      if (archiveDecision && request.method === "POST") {
        const reviewId = Number(archiveDecision[1]);
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["action","archive_player_id","note"].includes(key))
          || !["approve","reject","defer"].includes(String(body.action))
          || (body.note !== undefined && typeof body.note !== "string")
          || (body.action === "approve" && !validString(body.archive_player_id, 80))) {
          return errorResponse(request, env, 400, "invalid_archive_identity_decision", "Invalid archive identity decision");
        }
        if (body.action !== "approve") {
          const status = body.action === "reject" ? "rejected" : "deferred";
          const updated = await sql`
            UPDATE prediction_archive_identity_reviews
            SET status=${status}, reviewed_by=${user.id}::uuid, reviewed_at=now(), updated_at=now()
            WHERE id=${reviewId} AND status='pending'
            RETURNING id,status
          `;
          if (!updated.length) return errorResponse(request, env, 409, "review_not_pending", "Review is no longer pending");
          await sql`
            INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
            VALUES (${user.id}::uuid,${String(body.action)},'prediction_archive_identity_review',${String(reviewId)},
              jsonb_build_object('status',${status}),${typeof body.note === "string" ? body.note.slice(0,500) : null})
          `;
          return json(request, env, { review: updated[0] });
        }
        const selected = String(body.archive_player_id);
        const result = await sql`
          WITH review AS MATERIALIZED (
            SELECT * FROM prediction_archive_identity_reviews
            WHERE id=${reviewId} AND status='pending' FOR UPDATE
          ), candidate AS MATERIALIZED (
            SELECT r.player_id,r.observed_name,r.tour
            FROM review r
            WHERE EXISTS (
              SELECT 1 FROM jsonb_array_elements(r.candidate_archive_ids) c
              WHERE c->>'archive_player_id'=${selected}
            )
          ), collision AS MATERIALIZED (
            SELECT 1 FROM tennis_player_provider_ids
            WHERE provider='predyktor_archive' AND provider_player_id=${selected}
              AND player_id<>(SELECT player_id FROM candidate)
          ), inserted AS (
            INSERT INTO tennis_player_provider_ids
              (player_id,provider,provider_player_id,provider_name,metadata)
            SELECT player_id,'predyktor_archive',${selected},observed_name,
              jsonb_build_object('source','admin_prediction_archive_review','review_id',${reviewId},'tour',tour)
            FROM candidate WHERE NOT EXISTS (SELECT 1 FROM collision)
            ON CONFLICT (provider,provider_player_id) DO UPDATE
              SET last_seen_at=now()
              WHERE tennis_player_provider_ids.player_id=EXCLUDED.player_id
            RETURNING player_id
          ), updated AS (
            UPDATE prediction_archive_identity_reviews r
            SET status='approved',selected_archive_player_id=${selected},
                reviewed_by=${user.id}::uuid,reviewed_at=now(),updated_at=now()
            FROM candidate c,inserted i
            WHERE r.id=${reviewId} AND r.player_id=c.player_id AND i.player_id=c.player_id
            RETURNING r.id,r.status,r.player_id::text
          )
          SELECT * FROM updated
        `;
        if (!result.length) return errorResponse(request, env, 409, "archive_identity_conflict", "Selected archive ID is not a candidate or is already assigned to another player");
        await sql`
          INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
          VALUES (${user.id}::uuid,'approve','prediction_archive_identity_review',${String(reviewId)},
            jsonb_build_object('archive_player_id',${selected},'player_id',${result[0].player_id}),
            ${typeof body.note === "string" ? body.note.slice(0,500) : null})
        `;
        return json(request, env, { review: result[0], archive_player_id: selected });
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

      const identityDecision = url.pathname.match(/^\/admin\/identity-review\/(\d+)\/decision$/);
      if (identityDecision && request.method === "POST") {
        const reviewId = Number(identityDecision[1]);
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["action","player_id","note"].includes(key))
          || !["approve","reject"].includes(String(body.action))
          || (body.action === "approve" && !UUID_PATTERN.test(String(body.player_id ?? "")))
          || (body.note !== undefined && typeof body.note !== "string")) {
          return errorResponse(request, env, 400, "invalid_identity_decision", "Invalid identity review decision");
        }
        if (body.action === "reject") {
          const rejected = await sql`
            UPDATE tennis_player_identity_review
            SET status='rejected', updated_at=now()
            WHERE id=${reviewId} AND status='pending'
            RETURNING id
          `;
          if (!rejected.length) return errorResponse(request, env, 409, "review_not_pending", "Review is no longer pending");
          await sql`
            INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
            VALUES (${user.id}::uuid,'reject','player_identity_review',${String(reviewId)},'{"status":"rejected"}'::jsonb,${typeof body.note === "string" ? body.note.slice(0,500) : null})
          `;
          return json(request, env, { id: reviewId, status: "rejected" });
        }
        const result = await sql`
          WITH review AS MATERIALIZED (
            SELECT * FROM tennis_player_identity_review
            WHERE id=${reviewId} AND status='pending' FOR UPDATE
          ), target AS MATERIALIZED (
            SELECT p.id, r.observed_name, r.normalized_name, r.provider,
                   r.provider_player_id, r.id AS review_id
            FROM review r JOIN tennis_players p ON p.id=${String(body.player_id)}::uuid
            WHERE jsonb_array_length(r.candidate_player_ids)=0
               OR r.candidate_player_ids @> to_jsonb(ARRAY[p.id::text])
          ), collision AS (
            SELECT 1 FROM target t JOIN tennis_player_provider_ids x
              ON x.provider=t.provider AND x.provider_player_id=t.provider_player_id
            WHERE t.provider_player_id IS NOT NULL AND x.player_id<>t.id
          ), alias_write AS (
            INSERT INTO tennis_player_aliases
              (player_id,alias,normalized_alias,provider,alias_type,confidence,status,is_verified)
            SELECT id,observed_name,normalized_name,provider,'display_name',1,'confirmed',true
            FROM target WHERE NOT EXISTS (SELECT 1 FROM collision)
            ON CONFLICT (player_id,provider,normalized_alias,alias_type)
            DO UPDATE SET alias=EXCLUDED.alias,status='confirmed',is_verified=true,confidence=1
            RETURNING id
          ), provider_write AS (
            INSERT INTO tennis_player_provider_ids
              (player_id,provider,provider_player_id,provider_name,metadata)
            SELECT id,provider,provider_player_id,observed_name,
                   jsonb_build_object('source','admin_identity_review','review_id',review_id)
            FROM target
            WHERE provider_player_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM collision)
            ON CONFLICT (provider,provider_player_id)
            DO UPDATE SET provider_name=EXCLUDED.provider_name,
                          metadata=tennis_player_provider_ids.metadata || EXCLUDED.metadata,
                          last_seen_at=now()
            WHERE tennis_player_provider_ids.player_id=EXCLUDED.player_id
            RETURNING id
          ), review_write AS (
            UPDATE tennis_player_identity_review r
            SET status='resolved',updated_at=now()
            FROM target t,alias_write a
            WHERE r.id=t.review_id
              AND (t.provider_player_id IS NULL OR EXISTS (SELECT 1 FROM provider_write)
                   OR EXISTS (SELECT 1 FROM tennis_player_provider_ids x
                     WHERE x.provider=t.provider AND x.provider_player_id=t.provider_player_id AND x.player_id=t.id))
            RETURNING r.id
          )
          SELECT id FROM review_write
        `;
        if (!result.length) return errorResponse(request, env, 409, "identity_conflict", "The selected player is not an allowed candidate or the provider ID is already assigned elsewhere");
        await sql`
          INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state,note)
          VALUES (${user.id}::uuid,'approve','player_identity_review',${String(reviewId)},
            jsonb_build_object('player_id',${String(body.player_id)}),
            ${typeof body.note === "string" ? body.note.slice(0,500) : null})
        `;
        return json(request, env, { id: reviewId, status: "resolved", player_id: String(body.player_id) });
      }

      const csvRowsList = url.pathname.match(/^\/admin\/csv\/batches\/([0-9a-f-]{36})\/rows$/i);
      if (csvRowsList && request.method === "GET") {
        const rows = await sql`
          SELECT id,row_number,source_record,normalized_record,validation_status,
                 approval_status,validation_errors,decision_note,reviewed_at
          FROM admin_csv_import_rows WHERE batch_id=${csvRowsList[1]}::uuid
          ORDER BY row_number LIMIT 2000
        `;
        return json(request, env, { rows });
      }

      const csvRowDecision = url.pathname.match(/^\/admin\/csv\/batches\/([0-9a-f-]{36})\/rows\/(\d+)$/i);
      if (csvRowDecision && request.method === "PATCH") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => !["action","note"].includes(key))
          || !["approve","reject"].includes(String(body.action))
          || (body.note !== undefined && typeof body.note !== "string")) {
          return errorResponse(request, env, 400, "invalid_csv_decision", "Invalid CSV row decision");
        }
        const rows = await sql`
          UPDATE admin_csv_import_rows
          SET approval_status=${body.action === "approve" ? "approved" : "rejected"},
              decision_note=${typeof body.note === "string" ? body.note.slice(0,500) : null},
              reviewed_by=${user.id}::uuid, reviewed_at=now()
          WHERE batch_id=${csvRowDecision[1]}::uuid AND id=${Number(csvRowDecision[2])}
            AND approval_status='pending'
            AND (${body.action === "reject"} OR validation_status='valid')
          RETURNING id,approval_status
        `;
        if (!rows.length) return errorResponse(request, env, 409, "csv_row_not_reviewable", "Row is already reviewed or has validation errors");
        await sql`
          UPDATE admin_csv_import_batches b
          SET accepted_rows=(SELECT COUNT(*) FROM admin_csv_import_rows r WHERE r.batch_id=b.id AND r.approval_status='approved'),
              rejected_rows=(SELECT COUNT(*) FROM admin_csv_import_rows r WHERE r.batch_id=b.id AND r.approval_status='rejected'),
              updated_at=now()
          WHERE b.id=${csvRowDecision[1]}::uuid
        `;
        await sql`
          INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state)
          VALUES (${user.id}::uuid,${String(body.action)},'csv_import_row',${csvRowDecision[2]},
            jsonb_build_object('batch_id',${csvRowDecision[1]},'approval_status',${rows[0].approval_status}))
        `;
        return json(request, env, { row: rows[0] });
      }

      const csvBatchDecision = url.pathname.match(/^\/admin\/csv\/batches\/([0-9a-f-]{36})\/decision$/i);
      if (csvBatchDecision && request.method === "POST") {
        const body = await readJson(request);
        if (!body || Object.keys(body).some((key) => key !== "action") || !["approve","reject"].includes(String(body.action))) {
          return errorResponse(request, env, 400, "invalid_csv_batch_decision", "Invalid batch decision");
        }
        const rows = await sql`
          UPDATE admin_csv_import_batches b
          SET status=${body.action === "approve" ? "approved" : "rejected"},
              reviewed_by=${user.id}::uuid,reviewed_at=now(),updated_at=now()
          WHERE b.id=${csvBatchDecision[1]}::uuid AND b.status='review'
            AND NOT EXISTS (SELECT 1 FROM admin_csv_import_rows r WHERE r.batch_id=b.id AND r.approval_status='pending')
            AND EXISTS (SELECT 1 FROM admin_csv_import_rows r WHERE r.batch_id=b.id)
          RETURNING id::text,status,total_rows,accepted_rows,rejected_rows
        `;
        if (!rows.length) return errorResponse(request, env, 409, "csv_batch_not_ready", "Review every CSV row before approving or rejecting the batch");
        await sql`
          INSERT INTO admin_action_audit (actor_user_id,action,entity_type,entity_id,after_state)
          VALUES (${user.id}::uuid,${String(body.action)},'csv_import_batch',${csvBatchDecision[1]},to_jsonb(${JSON.stringify(rows[0])}::jsonb))
        `;
        return json(request, env, { batch: rows[0] });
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
          || typeof body.total_rows !== "number" || !Number.isInteger(body.total_rows) || Number(body.total_rows) < 0 || Number(body.total_rows) > 500000) {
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

      const csvRowsMatch = url.pathname.match(/^\/admin\/csv\/batches\/([0-9a-f-]{36})\/rows$/i);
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
          if (typeof row.row_number !== "number" || !Number.isInteger(row.row_number) || Number(row.row_number) < 1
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
          UPDATE admin_csv_import_batches b
          SET status=CASE
                WHEN (SELECT COUNT(*) FROM admin_csv_import_rows r WHERE r.batch_id=b.id) >= b.total_rows THEN 'review'
                ELSE 'staging'
              END,
              updated_at=now()
          WHERE b.id=${batchId}::uuid AND b.status='staging'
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
      console.error("[predyktor-user-api] request failed", { stage: failureStage, message, path: url.pathname });
      return json(request, env, {
        error: "internal_error",
        message: "Internal server error",
        stage: failureStage,
        request_id: request.headers.get("cf-ray") ?? null,
      }, 500);
    }
  },
};
