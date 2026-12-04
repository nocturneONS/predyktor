import { neon } from "@neondatabase/serverless";

interface Env {
  NEON_DATABASE_URL?: string;
}

interface OddsEvent {
  event_id: string;
  event_start: string;
  event_name: string;
  tournament_name: string;
  home_player: string;
  away_player: string;
  odds: Record<string, {
    odds: number;
    previous_odds: number | null;
    updated_at: string;
    history: Array<{ odds: number; updated_at: string }>;
  }>;
}

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "Content-Type",
  "access-control-max-age": "86400",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=30, stale-while-revalidate=60",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ service: "predyktor-public-api", status: "ok" });
    }
    if (request.method !== "GET" || url.pathname !== "/odds") {
      return json({ error: "not_found" }, 404);
    }
    if (!env.NEON_DATABASE_URL) {
      return json({ error: "database_not_configured" }, 503);
    }

    try {
      const sql = neon(env.NEON_DATABASE_URL);
      const [efortunaRows, lvbetRows] = await Promise.all([
        sql`
          SELECT
              e.id::text AS event_id,
              e.scheduled_at AS event_start,
              COALESCE(ep.raw_payload->>'name', '') AS event_name,
              COALESCE(
                  (SELECT participant->>'name'
                   FROM jsonb_array_elements(ep.raw_payload->'participants') AS participant
                   WHERE participant->>'type' = 'HOME' LIMIT 1), ''
              ) AS home_player,
              COALESCE(
                  (SELECT participant->>'name'
                   FROM jsonb_array_elements(ep.raw_payload->'participants') AS participant
                   WHERE participant->>'type' = 'AWAY' LIMIT 1), ''
              ) AS away_player,
              COALESCE(e.tournament_name, '') AS tournament_name,
              jsonb_object_agg(
                  o.outcome_name,
                  jsonb_build_object(
                      'odds', o.odds::double precision,
                      'previous_odds', o.previous_odds::double precision,
                      'updated_at', o.updated_at,
                      'history', COALESCE((
                          SELECT jsonb_agg(
                              jsonb_build_object(
                                  'odds', history_row.odds::double precision,
                                  'updated_at', history_row.observed_at
                              ) ORDER BY history_row.observed_at DESC
                          )
                          FROM (
                              SELECT odds, observed_at
                              FROM tennis_event_odds_history
                              WHERE outcome_id = o.id
                              ORDER BY observed_at DESC
                              LIMIT 5
                          ) AS history_row
                      ), '[]'::jsonb)
                  )
              ) AS odds
          FROM tennis_event_provider_ids ep
          JOIN tennis_events e ON e.id = ep.event_id
          JOIN tennis_event_markets m ON m.event_provider_id = ep.id
          JOIN tennis_event_outcomes o ON o.market_id = m.id
          WHERE ep.provider = 'efortuna'
            AND e.scheduled_at >= now()
            AND replace(m.market_type_name, chr(160), ' ') = 'Zwycięzca meczu (krecz=zwrot)'
            AND o.outcome_name IN ('1', '2')
            AND o.odds > 1
          GROUP BY e.id, e.scheduled_at, ep.raw_payload, e.tournament_name
          HAVING COUNT(DISTINCT o.outcome_name) = 2
          ORDER BY e.scheduled_at
          LIMIT 500
        `,
        sql`
          SELECT
              e.id::text AS event_id,
              e.scheduled_at AS event_start,
              COALESCE(
                  (ep.raw_payload->'home'->>0) || ' - ' || (ep.raw_payload->'away'->>0),
                  ''
              ) AS event_name,
              COALESCE(ep.raw_payload->'home'->>0, '') AS home_player,
              COALESCE(ep.raw_payload->'away'->>0, '') AS away_player,
              COALESCE(e.tournament_name, '') AS tournament_name,
              jsonb_object_agg(
                  CASE
                      WHEN lower(trim(o.outcome_name)) = lower(trim(ep.raw_payload->'home'->>0)) THEN '1'
                      ELSE '2'
                  END,
                  jsonb_build_object(
                      'odds', o.odds::double precision,
                      'previous_odds', COALESCE((
                          SELECT history_row.odds
                          FROM tennis_event_odds_history AS history_row
                          WHERE history_row.outcome_id = o.id
                            AND history_row.odds <> o.odds
                          ORDER BY history_row.observed_at DESC
                          LIMIT 1
                      ), o.previous_odds)::double precision,
                      'updated_at', o.updated_at,
                      'history', COALESCE((
                          SELECT jsonb_agg(
                              jsonb_build_object(
                                  'odds', history_row.odds::double precision,
                                  'updated_at', history_row.observed_at
                              ) ORDER BY history_row.observed_at DESC
                          )
                          FROM (
                              SELECT odds, observed_at
                              FROM tennis_event_odds_history
                              WHERE outcome_id = o.id
                              ORDER BY observed_at DESC
                              LIMIT 5
                          ) AS history_row
                      ), '[]'::jsonb)
                  )
              ) AS odds
          FROM tennis_event_provider_ids AS ep
          JOIN tennis_events AS e ON e.id = ep.event_id
          JOIN tennis_event_markets AS m ON m.event_provider_id = ep.id
          JOIN tennis_event_outcomes AS o ON o.market_id = m.id
          WHERE ep.provider = 'lvbet'
            AND e.scheduled_at >= now()
            AND m.market_name = 'Zwycięzca meczu'
            AND m.market_type_name = 'match winner'
            AND o.display_status = 'open'
            AND o.odds > 1
            AND lower(trim(o.outcome_name)) IN (
                lower(trim(ep.raw_payload->'home'->>0)),
                lower(trim(ep.raw_payload->'away'->>0))
            )
          GROUP BY e.id, e.scheduled_at, ep.raw_payload, e.tournament_name
          HAVING COUNT(DISTINCT o.outcome_name) = 2
          ORDER BY e.scheduled_at
          LIMIT 500
        `,
      ]);

      const efortuna = (efortunaRows as unknown as OddsEvent[]).filter(
        (row) => row.home_player && row.away_player,
      );
      const lvbet = (lvbetRows as unknown as OddsEvent[]).filter(
        (row) => row.home_player && row.away_player,
      );

      return json({
        generated_at: new Date().toISOString(),
        efortuna: { count: efortuna.length, events: efortuna },
        lvbet: { count: lvbet.length, events: lvbet },
      });
    } catch (error) {
      console.error("PREDYKTOR public odds API query failed", error);
      return json({ error: "odds_unavailable" }, 503);
    }
  },
};
