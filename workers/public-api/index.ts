import { neon } from "@neondatabase/serverless";
import { filterApprovedMarkets, marketCatalogueOptionsFromEnv, type MarketCatalogueOptions } from "../shared/market-catalogue";

interface Env {
  NEON_DATABASE_URL?: string;
  TOTAL_GAMES_MIN_ODDS?: string;
  TOTAL_GAMES_MAX_ODDS?: string;
  PUBLIC_SNAPSHOTS?: R2Bucket;
}

interface OddsEvent {
  event_id: string;
  event_start: string;
  event_name: string;
  tournament_name: string;
  competition_label: string;
  tour?: string;
  category_id?: number;
  category_name?: string;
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
  "access-control-allow-headers": "Content-Type, If-None-Match",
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

async function servePublicSnapshot(request: Request, env: Env, path: string): Promise<Response> {
  const bucket = env.PUBLIC_SNAPSHOTS;
  if (!bucket) return json({ error: "snapshot_storage_not_configured" }, 503);

  try {
    const manifestObject = await bucket.get("current/manifest.json");
    if (!manifestObject) return json({ error: "snapshot_not_published" }, 503);
    const manifestText = await manifestObject.text();
    const manifest = JSON.parse(manifestText) as {
      schema_version?: number;
      files?: { catalogue?: string; odds?: string };
    };

    let object: R2ObjectBody | null = null;
    let cacheControl = "public, max-age=5, stale-while-revalidate=15";
    if (path === "/snapshot/manifest") {
      object = await bucket.get("current/manifest.json");
    } else {
      const key = path === "/snapshot/odds/catalogue" ? manifest.files?.catalogue
        : path === "/snapshot/odds" ? manifest.files?.odds : undefined;
      if (!key || !key.startsWith("snapshots/") || key.includes("..")) {
        return json({ error: "snapshot_manifest_invalid" }, 502);
      }
      object = await bucket.get(key);
      cacheControl = "public, max-age=10, stale-while-revalidate=60";
    }
    if (!object) return json({ error: "snapshot_object_missing" }, 503);

    const etag = object.httpEtag;
    const requestedEtags = (request.headers.get("if-none-match") ?? "").split(",").map(value => value.trim());
    if (etag && (requestedEtags.includes(etag) || requestedEtags.includes("*"))) {
      return new Response(null, { status: 304, headers: { ...CORS_HEADERS, etag, "cache-control": cacheControl } });
    }
    return new Response(object.body, {
      headers: {
        ...CORS_HEADERS,
        "content-type": "application/json; charset=utf-8",
        "cache-control": cacheControl,
        ...(etag ? { etag } : {}),
      },
    });
  } catch (error) {
    console.error("PREDYKTOR snapshot read failed", error);
    return json({ error: "snapshot_read_failed" }, 503);
  }
}

function inferAllowedTour(event: Pick<OddsEvent, "tournament_name" | "competition_label">): { tour: string; category_id: number } | null {
  const normalize = (value: unknown) => String(value ?? "").normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
  const tournament = normalize(event.tournament_name);
  const label = normalize(event.competition_label);
  if (/(exhibition|exhib|legends|showmatch|friendly|ultimate tennis showdown)/.test(tournament + " " + label)) return null;
  let tour: string | null = null;
  if (tournament.includes("challenger") || tournament.startsWith("m atp chall")) tour = "CHALLENGER";
  else if (tournament.includes("wta 125") || tournament.startsWith("k wta")) tour = "WTA_125";
  else if (/^wta( |$)/.test(tournament)) tour = "WTA";
  else if (/^atp( |$)/.test(tournament)) tour = "ATP";
  else if (label.includes("challenger")) tour = "CHALLENGER";
  else if (["wta 125", "wta 125 x", "wta 125x", "wta125", "wta 125 k"].includes(label)) tour = "WTA_125";
  else if (label === "wta") tour = "WTA";
  else if (label === "atp") tour = "ATP";
  if (!tour) {
    const combined = tournament + " " + label;
    if (/\bwta finals?\b/.test(combined)) tour = "WTA";
    else if (/\batp finals?\b/.test(combined)) tour = "ATP";
    else if (/\b(australian open|roland garros|french open|wimbledon|us open)\b/.test(combined)) {
      tour = label.includes("wta") ? "WTA" : "ATP";
    }
  }
  if (!tour) return null;
  const category_id = tour === "CHALLENGER" ? 210 : tour === "WTA_125" ? 1238 : tour === "WTA" ? 399 : 396;
  return { tour, category_id };
}

function normalizePlayerName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function normalizeSuperbetWinnerOutcomeName(value: unknown): string {
  return normalizePlayerName(value).replace(/\s+wygra\s*$/, "").trim();
}

function sameCanonicalPlayer(observedName: unknown, canonicalName: unknown): boolean {
  const observed = normalizePlayerName(observedName).split(" ").filter(Boolean);
  const canonical = normalizePlayerName(canonicalName).split(" ").filter(Boolean);
  const full = observed.filter((token) => token.length > 1);
  const initials = observed.filter((token) => token.length === 1);
  // Provider feeds may abbreviate a canonical multi-part name (e.g. "Victor
  // Pagotto" for "Remondy Pagotto Victor Hugo"). Require at least two pieces
  // of evidence, and require every supplied token/initial to match uniquely.
  if (!canonical.length || !full.length || full.length + initials.length < 2) return false;
  const unmatched = [...canonical];
  for (const token of full) {
    const index = unmatched.indexOf(token);
    if (index < 0) return false;
    unmatched.splice(index, 1);
  }
  for (const initial of initials) {
    const index = unmatched.findIndex((token) => token.startsWith(initial));
    if (index < 0) return false;
    unmatched.splice(index, 1);
  }
  return true;
}

export function orientOddsToCanonicalPlayers(
  row: Pick<OddsEvent, "home_player" | "away_player" | "odds">,
  canonical: { home_player: string; away_player: string },
): OddsEvent["odds"] | null {
  const direct = sameCanonicalPlayer(row.home_player, canonical.home_player)
    && sameCanonicalPlayer(row.away_player, canonical.away_player);
  if (direct) return row.odds;
  const reversed = sameCanonicalPlayer(row.home_player, canonical.away_player)
    && sameCanonicalPlayer(row.away_player, canonical.home_player);
  if (!reversed) return null;
  return { "1": row.odds["2"], "2": row.odds["1"] };
}

function normalizeProviderRows(rows: OddsEvent[]): OddsEvent[] {
  return rows.flatMap((row) => {
    if (!row.home_player || !row.away_player) return [];
    const classification = inferAllowedTour(row);
    return classification ? [{ ...row, ...classification, category_name: classification.tour }] : [];
  });
}

export function buildOddsCatalogue(rows: Array<Record<string, any>>, options: MarketCatalogueOptions = {}): Array<Record<string, any>> {
  const events = new Map<string, any>();
  for (const row of rows as Array<Record<string, any>>) {
    const eventId = String(row.event_id);
    let event = events.get(eventId);
    if (!event) {
      const classification = inferAllowedTour({
        tournament_name: String(row.tournament_name ?? ''),
        competition_label: String(row.competition_label ?? ''),
      });
      if (!classification) continue;
      event = {
        event_id: eventId,
        event_start: row.event_start,
        event_name: String(row.home_player ?? '') + ' - ' + String(row.away_player ?? ''),
        home_player: String(row.home_player ?? ''),
        away_player: String(row.away_player ?? ''),
        participants: [String(row.home_player ?? ''), String(row.away_player ?? '')],
        tournament_name: String(row.tournament_name ?? ''),
        competition_label: String(row.competition_label ?? ''),
        ...classification,
        category_name: classification.tour,
        bookmakers: {},
      };
      events.set(eventId, event);
    }
    // The catalogue is database-first: a base event row may intentionally
    // have no provider mapping yet. Keep the event, but do not invent a bookmaker.
    if (row.provider == null || String(row.provider).trim() === "") continue;
    const provider = String(row.provider);
    const specifiers = row.specifiers && typeof row.specifiers === "object" ? row.specifiers as Record<string, unknown> : {};
    const sourceKind = String(row.source_market_kind ?? "").toLowerCase();
    const marketDescriptor = `${sourceKind} ${String(row.market_name ?? "")} ${String(row.market_type_name ?? "")}`.toLocaleLowerCase("pl-PL");
    // Historical rows can retain an approval marker from an older classifier; do not
    // leak player-specific totals into the public match-total market.
    const playerSpecific = sourceKind.includes("player_total")
      || sourceKind.includes("player total")
      || marketDescriptor.includes("zakłady specjalne na zawodników")
      || ["gracz 1", "gracz 2", "player 1", "player 2", "zawodnik 1", "zawodnik 2"].some(part => marketDescriptor.includes(part))
      || specifiers.player != null;
    if (String(row.market_kind ?? "") === "total_games" && playerSpecific) continue;
    const bookmaker = event.bookmakers[provider] ?? (event.bookmakers[provider] = { markets: [] });
    if (row.provider_market_id == null) continue;
    let market = bookmaker.markets.find((item: any) => item.id === String(row.provider_market_id));
    if (!market) {
      market = {
        id: String(row.provider_market_id),
        market_type_id: row.market_type_id == null ? null : String(row.market_type_id),
        name: String(row.market_name ?? row.market_type_name ?? 'Market'),
        label: row.market_type_name == null ? null : String(row.market_type_name),
        kind: row.market_kind == null ? null : String(row.market_kind),
        source_market_kind: row.source_market_kind == null ? null : String(row.source_market_kind),
        specifiers: row.specifiers && typeof row.specifiers === 'object' ? row.specifiers : {},
        outcomes: [],
      };
      bookmaker.markets.push(market);
    }
    if (row.provider_outcome_id != null) {
      market.outcomes.push({
        id: String(row.provider_outcome_id),
        name: String(row.outcome_name ?? ''),
        odds: row.odds == null ? null : Number(row.odds),
        previous_odds: row.previous_odds == null ? null : Number(row.previous_odds),
        status: row.display_status == null ? null : String(row.display_status),
        updated_at: row.updated_at ?? null,
      });
    }
  }
  const output = [...events.values()].map((event) => {
    for (const [, bookmaker] of Object.entries(event.bookmakers) as Array<[string, any]>) {
      bookmaker.markets = filterApprovedMarkets(bookmaker.markets, options);
    }
    return event;
  }).sort((a, b) => new Date(a.event_start).getTime() - new Date(b.event_start).getTime());

  return output;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ service: "predyktor-public-api", status: "ok", snapshots_enabled: Boolean(env.PUBLIC_SNAPSHOTS) });
    }
    if (request.method === "GET" && ["/snapshot/manifest", "/snapshot/odds", "/snapshot/odds/catalogue"].includes(url.pathname)) {
      return servePublicSnapshot(request, env, url.pathname);
    }
    if (request.method !== "GET" || !["/odds", "/odds/catalogue"].includes(url.pathname)) {
      return json({ error: "not_found" }, 404);
    }
    if (!env.NEON_DATABASE_URL) {
      return json({ error: "database_not_configured" }, 503);
    }

    try {
      const sql = neon(env.NEON_DATABASE_URL);
      if (url.pathname === "/odds/catalogue") {
        const rows = await sql`
          SELECT
            e.id::text AS event_id,
            e.scheduled_at AS event_start,
            COALESCE(e.tournament_name, '') AS tournament_name,
            COALESCE(e.competition_label, '') AS competition_label,
            pa.display_name AS home_player,
            pb.display_name AS away_player,
            ep.provider,
            ep.provider_event_id,
            m.id::text AS market_id,
            m.provider_market_id,
            m.market_type_id,
            m.market_name,
            m.market_type_name,
            m.approved_market_kind AS market_kind,
            m.market_kind AS source_market_kind,
            m.specifiers,
            o.provider_outcome_id,
            o.outcome_name,
            o.odds::double precision AS odds,
            o.previous_odds::double precision AS previous_odds,
            o.display_status,
            o.updated_at
          FROM tennis_events e
          JOIN tennis_players pa ON pa.id = e.player_a_id
          JOIN tennis_players pb ON pb.id = e.player_b_id
          LEFT JOIN tennis_event_provider_ids ep
            ON ep.event_id = e.id
            AND ep.provider IN ('efortuna','lvbet','superbet','betclic','sts')
          LEFT JOIN tennis_event_markets m ON m.event_provider_id = ep.id AND m.approved_market_kind IN ('match_winner','total_sets','correct_score','total_games')
          LEFT JOIN tennis_event_outcomes o ON o.market_id = m.id AND o.approved_selection = true
          WHERE e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
            AND e.scheduled_at <= now() + interval '7 days'
            AND (
              (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date <
                (now() AT TIME ZONE 'Europe/Warsaw')::date
              OR COALESCE(e.status, 'scheduled') NOT IN ('started','live','in_play','inplay','in_progress','running','finished','completed','ended','settled')
            )
          UNION ALL
          SELECT
            e.id::text AS event_id,
            e.scheduled_at AS event_start,
            COALESCE(e.tournament_name, be.tournament_name, '') AS tournament_name,
            COALESCE(e.competition_label, '') AS competition_label,
            pa.display_name AS home_player,
            pb.display_name AS away_player,
            'betfan'::text AS provider,
            be.event_id::text AS provider_event_id,
            m.game_id::text AS market_id,
            m.game_id::text AS provider_market_id,
            m.game_type AS market_type_id,
            m.game_name AS market_name,
            m.game_name AS market_type_name,
            m.approved_market_kind AS market_kind,
            m.game_type AS source_market_kind,
            jsonb_build_object('line', m.argument) AS specifiers,
            o.outcome_id::text AS provider_outcome_id,
            o.outcome_name,
            oc.odds::double precision AS odds,
            NULL::double precision AS previous_odds,
            o.outcome_status AS display_status,
            COALESCE(oc.observed_at, o.updated_at) AS updated_at
          FROM betfan_catalog_events be
          JOIN tennis_event_provider_ids ep
            ON ep.provider = 'betfan' AND ep.provider_event_id = be.event_id::text
          JOIN tennis_events e ON e.id = ep.event_id
          JOIN tennis_players pa ON pa.id = e.player_a_id
          JOIN tennis_players pb ON pb.id = e.player_b_id
          LEFT JOIN betfan_catalog_markets m ON m.event_id = be.event_id AND m.approved_market_kind IN ('match_winner','total_sets','correct_score','total_games')
          LEFT JOIN betfan_catalog_outcomes o ON o.game_id = m.game_id AND o.approved_selection = true
          LEFT JOIN betfan_catalog_odds_current oc ON oc.outcome_id = o.outcome_id
          WHERE e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
            AND e.scheduled_at <= now() + interval '7 days'
            AND (
              (e.scheduled_at AT TIME ZONE 'Europe/Warsaw')::date <
                (now() AT TIME ZONE 'Europe/Warsaw')::date
              OR COALESCE(e.status, 'scheduled') NOT IN ('started','live','in_play','inplay','in_progress','running','finished','completed','ended','settled')
            )
          ORDER BY event_start, provider, market_name, provider_market_id
        `;
        const output = buildOddsCatalogue(rows as Array<Record<string, any>>, marketCatalogueOptionsFromEnv(env));
        console.info(JSON.stringify({
          event: "catalogue_response",
          row_count: rows.length,
          event_count: output.length,
          provider_events: output.reduce((sum, item) => sum + Object.keys(item.bookmakers ?? {}).length, 0),
        }));
        return json({ generated_at: new Date().toISOString(), count: output.length, events: output });
      }
      const [betfanRows, efortunaRows, lvbetRows, superbetRows, betclicRows] = await Promise.all([
        sql`
          SELECT
              ep.event_id::text AS event_id,
              e.scheduled_at AS event_start,
              COALESCE(be.event_name, '') AS event_name,
              COALESCE(be.team1, '') AS home_player,
              COALESCE(be.team2, '') AS away_player,
              COALESCE(e.tournament_name, be.tournament_name, '') AS tournament_name,
              COALESCE(e.competition_label, '') AS competition_label,
              jsonb_object_agg(
                  CASE WHEN lower(trim(bo.outcome_name)) = lower(trim(be.team1)) THEN '1' ELSE '2' END,
                  jsonb_build_object(
                      'odds', boc.odds::double precision,
                      'previous_odds', (
                          SELECT h.odds::double precision
                          FROM betfan_catalog_odds_history h
                          WHERE h.outcome_id = bo.outcome_id AND h.odds <> boc.odds
                          ORDER BY h.observed_at DESC LIMIT 1
                      ),
                      'updated_at', boc.observed_at,
                      'history', COALESCE((
                          SELECT jsonb_agg(
                              jsonb_build_object('odds', history_row.odds::double precision, 'updated_at', history_row.observed_at)
                              ORDER BY history_row.observed_at DESC
                          )
                          FROM (
                              SELECT odds, observed_at
                              FROM (
                                  SELECT odds, observed_at,
                                         lag(odds) OVER (ORDER BY observed_at) AS prior_observed_odds
                                  FROM betfan_catalog_odds_history
                                  WHERE outcome_id = bo.outcome_id
                              ) ordered_history
                              WHERE prior_observed_odds IS DISTINCT FROM odds
                          ) history_row
                      ), '[]'::jsonb)
                  )
              ) AS odds
          FROM tennis_event_provider_ids ep
          JOIN tennis_events e ON e.id = ep.event_id
          JOIN betfan_catalog_events be ON be.event_id::text = ep.provider_event_id
          JOIN betfan_catalog_markets bm ON bm.event_id = be.event_id
          JOIN betfan_catalog_outcomes bo ON bo.game_id = bm.game_id AND bo.approved_selection = true
          JOIN betfan_catalog_odds_current boc ON boc.outcome_id = bo.outcome_id
          WHERE ep.provider = 'betfan'
            AND bm.approved_market_kind = 'match_winner'
            AND e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
            AND e.scheduled_at <= now() + interval '7 days'
            AND lower(trim(bm.game_name)) = 'zwycięzca'
            AND bm.game_type = '6'
            AND bo.outcome_status = '100'
            AND boc.odds > 1
            AND lower(trim(bo.outcome_name)) IN (lower(trim(be.team1)), lower(trim(be.team2)))
          GROUP BY ep.event_id, e.scheduled_at, be.event_name, be.team1, be.team2,
                   e.tournament_name, be.tournament_name, e.competition_label
          HAVING COUNT(DISTINCT lower(trim(bo.outcome_name))) = 2
          ORDER BY e.scheduled_at
          LIMIT 500
        `,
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
               COALESCE(e.competition_label, '') AS competition_label,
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
                          ) AS history_row
                      ), '[]'::jsonb)
                  )
              ) AS odds
          FROM tennis_event_provider_ids ep
          JOIN tennis_events e ON e.id = ep.event_id
          JOIN tennis_event_markets m ON m.event_provider_id = ep.id
          JOIN tennis_event_outcomes o ON o.market_id = m.id AND o.approved_selection = true
          WHERE ep.provider = 'efortuna'
            AND m.approved_market_kind = 'match_winner'
            AND e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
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
               COALESCE(e.competition_label, '') AS competition_label,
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
                          ) AS history_row
                      ), '[]'::jsonb)
                  )
              ) AS odds
          FROM tennis_event_provider_ids AS ep
          JOIN tennis_events AS e ON e.id = ep.event_id
          JOIN tennis_event_markets AS m ON m.event_provider_id = ep.id
          JOIN tennis_event_outcomes AS o ON o.market_id = m.id AND o.approved_selection = true
          WHERE ep.provider = 'lvbet'
            AND m.approved_market_kind = 'match_winner'
            AND e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
            AND m.market_name = 'Zwycięzca meczu'
            AND m.market_type_name = 'match winner'
            AND o.display_status = 'open'
            AND o.odds > 1
            AND regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '') IN (
                lower(trim(ep.raw_payload->'home'->>0)),
                lower(trim(ep.raw_payload->'away'->>0))
            )
          GROUP BY e.id, e.scheduled_at, ep.raw_payload, e.tournament_name
          HAVING COUNT(DISTINCT o.outcome_name) = 2
          ORDER BY e.scheduled_at
          LIMIT 500
        `,
        sql`
          WITH candidate_markets AS (
            SELECT
                e.id AS event_id,
                e.scheduled_at AS event_start,
                COALESCE(btrim(split_part(ep.raw_payload->>'event_name', '·', 1)), '') AS home_player,
                COALESCE(btrim(split_part(ep.raw_payload->>'event_name', '·', 2)), '') AS away_player,
                COALESCE(e.tournament_name, '') AS tournament_name,
               COALESCE(e.competition_label, '') AS competition_label,
                m.id AS market_id,
                ROW_NUMBER() OVER (
                    PARTITION BY e.id
                    ORDER BY
                      CASE
                        WHEN lower(concat_ws(' ', m.market_name, m.market_type_name))
                          ~ '(match winner|winner of (the )?match|zwyci[eę]zca|wynik meczu)'
                        THEN 0 ELSE 1
                      END,
                      m.updated_at DESC
                ) AS market_rank
            FROM tennis_event_provider_ids AS ep
            JOIN tennis_events AS e ON e.id = ep.event_id
            JOIN tennis_event_markets AS m ON m.event_provider_id = ep.id
            WHERE ep.provider = 'superbet'
            AND m.approved_market_kind = 'match_winner'
              AND e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
              AND e.scheduled_at <= now() + interval '7 days'
              AND (
                lower(trim(m.market_name)) IN ('zwycięzca', 'zwyciezca', 'winner')
                OR lower(trim(m.market_type_name)) IN ('zwycięzca', 'zwyciezca', 'winner')
                OR lower(concat_ws(' ', m.market_name, m.market_type_name))
                  ~ '(match winner|winner of (the )?match|zwyci[eę]zca meczu|wynik meczu|zwyci[eę]zca spotkania)'
              )
          )
          SELECT
              c.event_id::text AS event_id,
              c.event_start,
              c.home_player || ' - ' || c.away_player AS event_name,
              c.home_player,
              c.away_player,
              c.tournament_name,
              c.competition_label,
              jsonb_object_agg(
                  CASE
                      WHEN regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '') = lower(trim(c.home_player)) THEN '1'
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
                          ) AS history_row
                      ), '[]'::jsonb)
                  )
              ) AS odds
          FROM candidate_markets AS c
          JOIN tennis_event_outcomes AS o ON o.market_id = c.market_id AND o.approved_selection = true
          WHERE c.market_rank = 1
            AND c.home_player <> ''
            AND c.away_player <> ''
            AND o.display_status = '1'
            AND o.odds > 1
            AND regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '') IN (
                lower(trim(c.home_player)),
                lower(trim(c.away_player))
            )
          GROUP BY c.event_id, c.event_start, c.home_player, c.away_player, c.tournament_name, c.competition_label
          HAVING COUNT(DISTINCT regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '')) = 2
          ORDER BY c.event_start
          LIMIT 500
        `,
        sql`
          SELECT
              e.id::text AS event_id,
              e.scheduled_at AS event_start,
              COALESCE(ep.raw_payload->>'home', '') || ' - ' ||
                COALESCE(ep.raw_payload->>'away', '') AS event_name,
              COALESCE(ep.raw_payload->>'home', '') AS home_player,
              COALESCE(ep.raw_payload->>'away', '') AS away_player,
              COALESCE(e.tournament_name, '') AS tournament_name,
               COALESCE(e.competition_label, '') AS competition_label,
              jsonb_object_agg(
                  CASE
                      WHEN lower(trim(o.outcome_name)) = lower(trim(ep.raw_payload->>'home')) THEN '1'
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
                          ) AS history_row
                      ), '[]'::jsonb)
                  )
              ) AS odds
          FROM tennis_event_provider_ids AS ep
          JOIN tennis_events AS e ON e.id = ep.event_id
          JOIN tennis_event_markets AS m ON m.event_provider_id = ep.id
          JOIN tennis_event_outcomes AS o ON o.market_id = m.id AND o.approved_selection = true
          WHERE ep.provider = 'betclic'
            AND m.approved_market_kind = 'match_winner'
            AND e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
            AND e.scheduled_at <= now() + interval '7 days'
            AND m.market_type_id = 'match_winner'
            AND m.market_kind = 'winner'
            AND o.display_status = 'active'
            AND o.odds > 1
            AND regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '') IN (
                lower(trim(ep.raw_payload->>'home')),
                lower(trim(ep.raw_payload->>'away'))
            )
          GROUP BY e.id, e.scheduled_at, ep.raw_payload, e.tournament_name
          HAVING COUNT(DISTINCT regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '')) = 2
          ORDER BY e.scheduled_at
          LIMIT 500
        `,
      ]);

      const iforbetRows = await sql`
        SELECT
            e.id::text AS event_id,
            e.scheduled_at AS event_start,
            COALESCE(ep.raw_payload->'participants'->0->>'name', '') || ' - ' ||
              COALESCE(ep.raw_payload->'participants'->1->>'name', '') AS event_name,
            COALESCE(ep.raw_payload->'participants'->0->>'name', '') AS home_player,
            COALESCE(ep.raw_payload->'participants'->1->>'name', '') AS away_player,
            COALESCE(e.tournament_name, '') AS tournament_name,
               COALESCE(e.competition_label, '') AS competition_label,
            jsonb_object_agg(
                CASE
                    WHEN lower(trim(o.outcome_name)) =
                      lower(trim(ep.raw_payload->'participants'->0->>'name')) THEN '1'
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
                        ) AS history_row
                    ), '[]'::jsonb)
                )
            ) AS odds
        FROM tennis_event_provider_ids AS ep
        JOIN tennis_events AS e ON e.id = ep.event_id
        JOIN tennis_event_markets AS m ON m.event_provider_id = ep.id
        JOIN tennis_event_outcomes AS o ON o.market_id = m.id
        WHERE ep.provider = 'iforbet'
          AND e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
          AND m.market_type_id = '6'
          AND m.market_name = 'Zwycięzca'
          AND o.display_status = '100'
          AND o.odds > 1
          AND regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '') IN (
              lower(trim(ep.raw_payload->'participants'->0->>'name')),
              lower(trim(ep.raw_payload->'participants'->1->>'name'))
          )
        GROUP BY e.id, e.scheduled_at, ep.raw_payload, e.tournament_name
        HAVING COUNT(DISTINCT regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '')) = 2
        ORDER BY e.scheduled_at
        LIMIT 500
      `.catch((error) => {
        console.error("PREDYKTOR public iForBet odds query failed", error);
        return [];
      });


      const stsRows = await sql`
        SELECT
            e.id::text AS event_id,
            e.scheduled_at AS event_start,
            COALESCE(ep.raw_payload->'H'->>'n', '') || ' - ' ||
              COALESCE(ep.raw_payload->'A'->>'n', '') AS event_name,
            COALESCE(ep.raw_payload->'H'->>'n', '') AS home_player,
            COALESCE(ep.raw_payload->'A'->>'n', '') AS away_player,
            COALESCE(e.tournament_name, '') AS tournament_name,
               COALESCE(e.competition_label, '') AS competition_label,
            jsonb_object_agg(
                CASE WHEN lower(trim(o.outcome_name)) = lower(trim(ep.raw_payload->'H'->>'n')) THEN '1' ELSE '2' END,
                jsonb_build_object(
                    'odds', o.odds::double precision,
                    'previous_odds', COALESCE((
                        SELECT h.odds FROM tennis_event_odds_history h
                        WHERE h.outcome_id = o.id AND h.odds <> o.odds
                        ORDER BY h.observed_at DESC LIMIT 1
                    ), o.previous_odds)::double precision,
                    'updated_at', o.updated_at,
                    'history', COALESCE((
                        SELECT jsonb_agg(jsonb_build_object('odds', h.odds::double precision, 'updated_at', h.observed_at) ORDER BY h.observed_at DESC)
                        FROM (SELECT odds, observed_at FROM tennis_event_odds_history WHERE outcome_id = o.id ORDER BY observed_at DESC) h
                    ), '[]'::jsonb)
                )
            ) AS odds
        FROM tennis_event_provider_ids ep
        JOIN tennis_events e ON e.id = ep.event_id
        JOIN tennis_event_markets m ON m.event_provider_id = ep.id
        JOIN tennis_event_outcomes o ON o.market_id = m.id AND o.approved_selection = true
        WHERE ep.provider = 'sts'
            AND m.approved_market_kind = 'match_winner'
          AND e.scheduled_at >= (
              (date_trunc('day', now() AT TIME ZONE 'Europe/Warsaw') - interval '1 day')
              AT TIME ZONE 'Europe/Warsaw'
            )
          AND m.market_type_id = '259'
          AND o.display_status = '1'
          AND o.odds > 1
          AND regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '') IN (
              lower(trim(ep.raw_payload->'H'->>'n')),
              lower(trim(ep.raw_payload->'A'->>'n'))
          )
        GROUP BY e.id, e.scheduled_at, ep.raw_payload, e.tournament_name
        HAVING COUNT(DISTINCT regexp_replace(lower(trim(o.outcome_name)), '[[:space:]]+wygra$', '')) = 2
        ORDER BY e.scheduled_at
        LIMIT 500
      `.catch((error) => {
        console.error("PREDYKTOR public STS odds query failed", error);
        return [];
      });

      // Canonicalize all provider offers by tennis_events.id. Provider payload names
      // are intentionally not exposed as display names: the central player registry
      // is the single source of truth for the dashboard.
      type ProviderOddsRow = OddsEvent & { provider: string };
      const providerRows: ProviderOddsRow[] = [
        ...normalizeProviderRows(betfanRows as unknown as OddsEvent[]).map((row) => ({ ...row, provider: "betfan" })),
        ...normalizeProviderRows(efortunaRows as unknown as OddsEvent[]).map((row) => ({ ...row, provider: "efortuna" })),
        ...normalizeProviderRows(lvbetRows as unknown as OddsEvent[]).map((row) => ({ ...row, provider: "lvbet" })),
        ...normalizeProviderRows(superbetRows as unknown as OddsEvent[]).map((row) => ({ ...row, provider: "superbet" })),
        ...normalizeProviderRows(betclicRows as unknown as OddsEvent[]).map((row) => ({ ...row, provider: "betclic" })),
        ...normalizeProviderRows(iforbetRows as unknown as OddsEvent[]).map((row) => ({ ...row, provider: "iforbet" })),
        ...normalizeProviderRows(stsRows as unknown as OddsEvent[]).map((row) => ({ ...row, provider: "sts" })),
      ].filter((row) => {
        const start = Date.parse(String(row.event_start));
        const now = Date.now();
        return Number.isFinite(start) && start <= now + 7 * 24 * 60 * 60 * 1000;
      });

      const eventIds = [...new Set(providerRows.map((row) => row.event_id).filter(Boolean))];
      const canonicalEvents = eventIds.length
        ? await sql`
            SELECT
              e.id::text AS event_id,
              e.scheduled_at AS event_start,
              e.tournament_name,
              e.competition_label,
              e.player_a_id::text AS player_a_id,
              e.player_b_id::text AS player_b_id,
              pa.display_name AS home_player,
              pb.display_name AS away_player
            FROM tennis_events e
            JOIN tennis_players pa ON pa.id = e.player_a_id
            JOIN tennis_players pb ON pb.id = e.player_b_id
            WHERE e.id = ANY(${eventIds}::uuid[])
          `
        : [];

      const canonicalById = new Map(
        (canonicalEvents as Array<Record<string, unknown>>).map((row) => [String(row.event_id), row]),
      );
      const grouped = new Map<string, {
        event_id: string;
        event_start: string;
        event_name: string;
        tournament_name: string;
        competition_label: string;
        tour?: string;
        category_id?: number;
        category_name?: string;
        home_player: string;
        away_player: string;
        player_a_id: string;
        player_b_id: string;
        bookmakers: Record<string, { odds: ProviderOddsRow["odds"] }>;
      }>();

      for (const row of providerRows) {
        const canonical = canonicalById.get(row.event_id);
        if (!canonical) continue;
        const homePlayer = String(canonical.home_player ?? "");
        const awayPlayer = String(canonical.away_player ?? "");
        if (!homePlayer || !awayPlayer) continue;
        let event = grouped.get(row.event_id);
        if (!event) {
          event = {
            event_id: row.event_id,
            event_start: String(canonical.event_start ?? row.event_start),
            event_name: homePlayer + " - " + awayPlayer,
            tournament_name: String(canonical.tournament_name ?? row.tournament_name ?? ""),
            competition_label: String(canonical.competition_label ?? row.competition_label ?? ""),
            ...(row.tour ? { tour: row.tour } : {}),
            ...(row.category_id ? { category_id: row.category_id } : {}),
            ...(row.category_name ? { category_name: row.category_name } : {}),
            home_player: homePlayer,
            away_player: awayPlayer,
            player_a_id: String(canonical.player_a_id),
            player_b_id: String(canonical.player_b_id),
            bookmakers: {},
          };
          grouped.set(row.event_id, event);
        }
        // Provider side 1/2 is not guaranteed to match canonical player_a/player_b.
        // Re-orient the quote pair by player identity before exposing it to the frontend.
        const canonicalOdds = orientOddsToCanonicalPlayers(row, { home_player: homePlayer, away_player: awayPlayer });
        if (!canonicalOdds || !canonicalOdds["1"] || !canonicalOdds["2"]) {
          console.warn(JSON.stringify({
            event: "odds_provider_orientation_unresolved",
            provider: row.provider,
            event_id: row.event_id,
            provider_home: row.home_player,
            provider_away: row.away_player,
            canonical_home: homePlayer,
            canonical_away: awayPlayer,
          }));
          continue;
        }
        // Keep every bookmaker's two-sided market and odds history independent.
        event.bookmakers[row.provider] = { odds: canonicalOdds };
      }

      const events = [...grouped.values()].sort(
        (a, b) => new Date(a.event_start).getTime() - new Date(b.event_start).getTime(),
      );

      return json({
        generated_at: new Date().toISOString(),
        count: events.length,
        events,
      });
    } catch (error) {
      console.error("PREDYKTOR public odds API query failed", error);
      return json({ error: "odds_unavailable" }, 503);
    }
  },
};
// PREDYKTOR catalogue diagnostic patch marker: 2026-12-07
// The diagnostic log records only aggregate counts, never database rows or credentials.
