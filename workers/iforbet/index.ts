import { Client } from "pg";
import { fetchViaNextProxy, reportProxyResponse } from "./proxy-transport";
import {
  normalizeFixture,
  normalizeName,
  parseCategories,
  parseDetailedEvent,
  parseEventList,
  parseMarkets,
  type IForBetFixture,
  type IForBetMarket,
  type Row,
} from "./normalization";

interface Env {
  EGRESS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  HYPERDRIVE: { connectionString: string };
  PROVIDER_MODE: string;
  WRITE_ENABLED?: string;
  SYNC_TOKEN?: string;
  GITHUB_CONFIG_TOKEN?: string;
}

const API = "https://www.iforbet.pl";
const DEFAULT_HORIZON_HOURS = 48;
const MAX_BATCH_SIZE = 5;
const MIN_UPSTREAM_INTERVAL_MS = 350;
const MAX_ATTEMPTS = 30;
const RETRYABLE_STATUSES = new Set([403, 407, 408, 425, 429, 500, 502, 503, 504]);
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

let lastUpstreamAt = 0;
let upstreamQueue: Promise<void> = Promise.resolve();

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function horizonHours(value: string | null): number {
  if (value === null) return DEFAULT_HORIZON_HOURS;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 72) {
    throw new Error("horizon_hours must be an integer from 1 to 72");
  }
  return parsed;
}

function retryDelay(response: Response | null, attempt: number): number {
  const retryAfter = response?.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.min(30_000, Math.max(0, seconds * 1000));
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.min(30_000, Math.max(0, date - Date.now()));
  }
  if (response?.status === 403 || response?.status === 407) return 250;
  if (response?.status === 429) return Math.min(15_000, 3_000 * attempt);
  return Math.min(10_000, 1_000 * attempt);
}

async function providerJson(env: Env, path: string, stage: string): Promise<any> {
  const previous = upstreamQueue;
  let release!: () => void;
  upstreamQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    let lastError: unknown;
    const attemptedProxyIds = new Set<string>();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const waitMs = Math.max(0, MIN_UPSTREAM_INTERVAL_MS - (Date.now() - lastUpstreamAt));
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const started = Date.now();
      let response: Response | null = null;
      let proxyId: string | null = null;
      try {
        const proxied = await fetchViaNextProxy(env.GITHUB_CONFIG_TOKEN ?? "", API + path, {
          headers: {
            Accept: "application/json, text/plain, */*",
            "User-Agent": USER_AGENT,
            Origin: API,
            Referer: API + "/",
            "Cache-Control": "no-cache",
          },
          redirect: "follow",
          signal: AbortSignal.timeout(20_000),
        }, attemptedProxyIds);
        response = proxied.response;
        proxyId = proxied.proxyId;
        lastUpstreamAt = Date.now();
        const raw = await response.text();
        await reportProxyResponse(proxyId, response.status);
        console.log(JSON.stringify({
          event: "iforbet_upstream_request",
          stage,
          path,
          status: response.status,
          proxy_id: proxyId,
          attempt,
          max_attempts: MAX_ATTEMPTS,
          elapsed_ms: Date.now() - started,
          content_type: response.headers.get("content-type"),
          retry_after: response.headers.get("retry-after"),
          server: response.headers.get("server"),
          cf_ray: response.headers.get("cf-ray"),
          body_preview: raw.slice(0, 1200),
        }));
        if (!response.ok) {
          const error = new Error("iForBet HTTP " + response.status + " stage=" + stage + " path=" + path
            + " proxy_id=" + proxyId
            + " content_type=" + (response.headers.get("content-type") ?? "unknown")
            + " body=" + raw.slice(0, 500));
          lastError = error;
          if (!RETRYABLE_STATUSES.has(response.status) || attempt === MAX_ATTEMPTS) throw error;
        } else {
          let payload: any;
          try { payload = JSON.parse(raw); }
          catch { throw new Error("iForBet returned invalid JSON stage=" + stage + " path=" + path); }
          if (payload?.code !== 200 || payload?.error === true) {
            throw new Error("iForBet API returned application error stage=" + stage + " path=" + path);
          }
          return payload;
        }
      } catch (error) {
        lastUpstreamAt = Date.now();
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        const retryable = /HTTP (403|407|408|425|429|500|502|503|504)/.test(message)
          || /proxy transport failed/.test(message)
          || error instanceof Error && (error.name === "TimeoutError" || error.name === "TypeError");
        console.error(JSON.stringify({
          event: "iforbet_upstream_exception",
          stage,
          path,
          proxy_id: proxyId,
          attempt,
          error: message,
        }));
        if (!retryable || attempt === MAX_ATTEMPTS) throw error;
      }
      const delayMs = retryDelay(response, attempt);
      console.warn(JSON.stringify({
        event: "iforbet_retry_scheduled",
        stage,
        proxy_id: proxyId,
        attempt,
        next_attempt: attempt + 1,
        delay_ms: delayMs,
      }));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  } finally {
    release();
  }
}
async function discoverFixtures(env: Env, hours: number) {
  const started = Date.now();
  const catalogPayload = await providerJson(env, "/rest/market/categories", "category_catalog");
  const categories = parseCategories(catalogPayload);
  if (!categories.length) throw new Error("iForBet tennis tour categories were not found");

  const now = Date.now();
  const horizonMs = hours * 60 * 60 * 1000;
  const discovered = new Map<string, IForBetFixture>();
  let categoryRequests = 0;
  let rawEvents = 0;
  let rejectedEvents = 0;

  // ATP, WTA, Challenger and WTA 125 are discovered independently.
  // ITF, UTR, table tennis, doubles and outright markets are excluded by normalization.
  for (const category of categories) {
    const path = "/rest/market/categories/multi/" + encodeURIComponent(category.id) + "/events?gamesClass=major";
    const payload = await providerJson(env, path, "events:" + category.normalizedName);
    const events = parseEventList(payload);
    categoryRequests++;
    rawEvents += events.length;
    for (const event of events) {
      const fixture = normalizeFixture(event, now, horizonMs);
      if (!fixture || fixture.categoryId !== category.id) {
        rejectedEvents++;
        continue;
      }
      discovered.set(fixture.id, fixture);
    }
  }

  const fixtures = [...discovered.values()].sort((a, b) =>
    Date.parse(a.startDatetime) - Date.parse(b.startDatetime)
  );
  const stats = {
    categories: categories.map((item) => item.normalizedName),
    category_ids: categories.map((item) => item.id),
    category_requests: categoryRequests,
    raw_events: rawEvents,
    eligible_singles: fixtures.length,
    rejected_events: rejectedEvents,
    horizon_hours: hours,
    elapsed_ms: Date.now() - started,
  };
  console.log(JSON.stringify({ event: "iforbet_discovery_completed", ...stats }));
  return { fixtures, stats };
}

async function fetchEventDetail(env: Env, eventId: string): Promise<Row> {
  const payload = await providerJson(env, "/rest/market/events/" + encodeURIComponent(eventId), "event_detail:" + eventId);
  return parseDetailedEvent(payload, eventId);
}

async function closeDatabaseClient(client: Client, context: string): Promise<void> {
  try {
    await client.end();
  } catch (error) {
    console.warn(JSON.stringify({
      event: "iforbet_database_connection_close_failed",
      context,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

async function databaseHealth(env: Env) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  let stage = "connect";
  try {
    await client.connect();
    stage = "query";
    const result = await client.query("SELECT current_database() AS database, now() AS server_time");
    return { connected: true, ...result.rows[0] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: "iforbet_database_health_failed", stage, error: message }));
    throw new Error("iForBet database health " + stage + " failed: " + message);
  } finally {
    await closeDatabaseClient(client, "health");
  }
}

function authorized(request: Request, env: Env): boolean {
  return Boolean(env.SYNC_TOKEN) && request.headers.get("authorization") === "Bearer " + env.SYNC_TOKEN;
}

function validateRefs(value: unknown): Row[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH_SIZE) {
    throw new Error("events must contain 1 to " + MAX_BATCH_SIZE + " event references");
  }
  return value.map((row, index) => {
    if (!row || typeof row !== "object") throw new Error("invalid_event_reference at index " + index);
    const id = String(row.event_id ?? "").trim();
    const categoryId = String(row.category_id ?? "").trim();
    const tournamentId = String(row.tournament_id ?? "").trim();
    const categoryName = String(row.category_name ?? "").trim().toLowerCase();
    const tournamentName = String(row.tournament_name ?? "").trim();
    if (!/^\d+$/.test(id) || !/^\d+$/.test(categoryId) || !/^\d+$/.test(tournamentId)
      || !["atp", "wta", "wta 125", "challenger"].includes(categoryName) || !tournamentName) {
      throw new Error("invalid_event_reference at index " + index);
    }
    return {
      event_id: id,
      category_id: categoryId,
      tournament_id: tournamentId,
      category_name: categoryName,
      tournament_name: tournamentName,
    };
  });
}

async function upsertPlayerAlias(client: Client, playerId: string, name: string, normalized: string): Promise<void> {
  await client.query(
    "INSERT INTO tennis_player_aliases(player_id,alias,normalized_alias,provider,alias_type,confidence,status) " +
    "VALUES($1,$2,$3,'iforbet','display_name',0.95,'confirmed') " +
    "ON CONFLICT(player_id,provider,normalized_alias,alias_type) DO NOTHING",
    [playerId, name, normalized],
  );
}

async function resolvePlayer(client: Client, name: string, sourceContext: Row): Promise<string> {
  const normalized = normalizeName(name);
  if (!name || !normalized) throw new Error("iForBet fixture participant has no usable name");
  const aliases = await client.query(
    "SELECT DISTINCT player_id FROM tennis_player_aliases WHERE normalized_alias=$1 AND status='confirmed'",
    [normalized],
  );
  const candidates = [...new Set(aliases.rows.map((row: Row) => String(row.player_id)))];
  let playerId: string;
  if (candidates.length === 1) {
    playerId = candidates[0];
  } else {
    const inserted = await client.query(
      "INSERT INTO tennis_players(display_name,normalized_name,metadata) VALUES($1,$2,$3::jsonb) RETURNING id",
      [name, normalized, JSON.stringify({ provisional_identity: candidates.length > 1, source: "iforbet" })],
    );
    playerId = String(inserted.rows[0].id);
    if (candidates.length > 1) {
      await client.query(
        "INSERT INTO tennis_player_identity_review " +
        "(observed_name,normalized_name,provider,provider_player_id,candidate_player_ids,source_context) " +
        "VALUES($1,$2,'iforbet',NULL,$3::jsonb,$4::jsonb)",
        [name, normalized, JSON.stringify(candidates), JSON.stringify(sourceContext)],
      );
    }
  }
  await upsertPlayerAlias(client, playerId, name, normalized);
  return playerId;
}

const UPSERT_MARKETS_SQL = [
  "WITH input AS (",
  "  SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(",
  "    provider_market_id text, market_type_id text, market_name text,",
  "    market_type_name text, market_kind text, specifiers jsonb, raw_payload jsonb",
  "  )",
  "), upserted AS (",
  "  INSERT INTO tennis_event_markets",
  "    (event_provider_id,provider_market_id,market_type_id,market_name,market_type_name,market_kind,specifiers,raw_payload,updated_at)",
  "  SELECT $1,x.provider_market_id,x.market_type_id,x.market_name,x.market_type_name,x.market_kind,",
  "         COALESCE(x.specifiers,'{}'::jsonb),COALESCE(x.raw_payload,'{}'::jsonb),now()",
  "  FROM input x",
  "  ON CONFLICT(event_provider_id,provider_market_id) DO UPDATE SET",
  "    market_type_id=EXCLUDED.market_type_id,market_name=EXCLUDED.market_name,",
  "    market_type_name=EXCLUDED.market_type_name,market_kind=EXCLUDED.market_kind,",
  "    specifiers=EXCLUDED.specifiers,raw_payload=EXCLUDED.raw_payload,updated_at=now()",
  "  RETURNING id,provider_market_id",
  ")",
  "SELECT id,provider_market_id FROM upserted",
].join("\n");

const UPSERT_OUTCOMES_SQL = [
  "WITH input AS (",
  "  SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(",
  "    market_id bigint, provider_outcome_id text, outcome_name text, odds numeric,",
  "    previous_odds numeric, display_status text, raw_payload jsonb",
  "  )",
  "), existing AS (",
  "  SELECT i.market_id,i.provider_outcome_id,o.odds AS old_odds",
  "  FROM input i",
  "  LEFT JOIN tennis_event_outcomes o",
  "    ON o.market_id=i.market_id AND o.provider_outcome_id=i.provider_outcome_id",
  "), upserted AS (",
  "  INSERT INTO tennis_event_outcomes",
  "    (market_id,provider_outcome_id,outcome_name,odds,previous_odds,display_status,raw_payload,updated_at)",
  "  SELECT market_id,provider_outcome_id,outcome_name,odds,previous_odds,display_status,",
  "         COALESCE(raw_payload,'{}'::jsonb),now()",
  "  FROM input",
  "  ON CONFLICT(market_id,provider_outcome_id) DO UPDATE SET",
  "    outcome_name=EXCLUDED.outcome_name,odds=EXCLUDED.odds,previous_odds=EXCLUDED.previous_odds,",
  "    display_status=EXCLUDED.display_status,raw_payload=EXCLUDED.raw_payload,updated_at=now()",
  "  RETURNING id,market_id,provider_outcome_id,odds",
  "), changed AS (",
  "  SELECT u.id,u.odds",
  "  FROM upserted u",
  "  JOIN existing e ON e.market_id=u.market_id AND e.provider_outcome_id=u.provider_outcome_id",
  "  WHERE u.odds IS NOT NULL AND (e.old_odds IS NULL OR e.old_odds <> u.odds)",
  ")",
  "INSERT INTO tennis_event_odds_history(outcome_id,odds,observed_at)",
  "SELECT id,odds,now() FROM changed",
  "RETURNING outcome_id",
].join("\n");

async function syncFixture(
  client: Client,
  fixture: IForBetFixture,
  markets: IForBetMarket[],
): Promise<Row> {
  if (!fixture?.id || fixture.participants.length !== 2) {
    throw new Error("Only two-participant iForBet prematch singles fixtures are supported");
  }
  const scheduledAt = new Date(fixture.startDatetime);
  if (!Number.isFinite(scheduledAt.getTime()) || scheduledAt.getTime() <= Date.now()) {
    throw new Error("iForBet fixture is no longer prematch");
  }

  const homePlayer = await resolvePlayer(client, fixture.home, fixture.raw);
  const awayPlayer = await resolvePlayer(client, fixture.away, fixture.raw);
  if (homePlayer === awayPlayer) throw new Error("iForBet fixture resolves to the same canonical player twice");
  const [playerA, playerB] = [homePlayer, awayPlayer].sort();

  const existing = await client.query(
    "SELECT event_id FROM tennis_event_provider_ids WHERE provider='iforbet' AND provider_event_id=$1",
    [fixture.id],
  );
  let eventId: string;
  if (existing.rowCount) {
    eventId = String(existing.rows[0].event_id);
  } else {
    const candidates = await client.query(
      "SELECT id FROM tennis_events WHERE player_a_id=$1 AND player_b_id=$2 " +
      "AND scheduled_at BETWEEN $3::timestamptz-interval '12 hours' AND $3::timestamptz+interval '12 hours' " +
      "ORDER BY abs(extract(epoch FROM (scheduled_at-$3::timestamptz))) LIMIT 2",
      [playerA, playerB, scheduledAt],
    );
    if (candidates.rowCount === 1) {
      eventId = String(candidates.rows[0].id);
    } else {
      const created = await client.query(
        "INSERT INTO tennis_events(player_a_id,player_b_id,scheduled_at,tournament_name,competition_label,status,metadata) " +
        "VALUES($1,$2,$3,$4,$5,'scheduled',$6::jsonb) RETURNING id",
        [playerA, playerB, scheduledAt, fixture.tournamentName, fixture.categoryName,
          JSON.stringify({ source: "iforbet", event_name: fixture.name })],
      );
      eventId = String(created.rows[0].id);
    }
  }

  const providerEvent = await client.query(
    "INSERT INTO tennis_event_provider_ids " +
    "(event_id,provider,provider_event_id,provider_category_id,provider_tournament_id,source_url,mapping_method,confidence,is_verified,raw_payload,last_seen_at) " +
    "VALUES($1,'iforbet',$2,$3,$4,$5,'player_pair_time',1.0,false,$6::jsonb,now()) " +
    "ON CONFLICT(provider,provider_event_id) DO UPDATE SET " +
    "last_seen_at=now(),provider_category_id=EXCLUDED.provider_category_id," +
    "provider_tournament_id=EXCLUDED.provider_tournament_id,source_url=EXCLUDED.source_url," +
    "raw_payload=EXCLUDED.raw_payload RETURNING id",
    [eventId, fixture.id, fixture.categoryId, fixture.tournamentId,
      "https://www.iforbet.pl/zaklady-bukmacherskie/" + fixture.categoryId, JSON.stringify(fixture.raw)],
  );
  const providerEventId = String(providerEvent.rows[0].id);

  await client.query(
    "UPDATE tennis_events SET scheduled_at=$1,tournament_name=COALESCE($2,tournament_name)," +
    "competition_label=COALESCE($3,competition_label),updated_at=now() WHERE id=$4",
    [scheduledAt, fixture.tournamentName, fixture.categoryName, eventId],
  );

  const marketRows = markets.map((market) => ({
    provider_market_id: market.id,
    market_type_id: market.marketTypeId,
    market_name: market.name,
    market_type_name: market.name,
    market_kind: market.kind,
    specifiers: market.specifiers,
    raw_payload: market.raw,
  }));
  const savedMarkets = marketRows.length
    ? await client.query(UPSERT_MARKETS_SQL, [providerEventId, JSON.stringify(marketRows)])
    : { rows: [] as Row[] };
  const marketIds = new Map<string, string>(
    savedMarkets.rows.map((row: Row) => [String(row.provider_market_id), String(row.id)] as [string, string]),
  );

  const outcomeRows: Row[] = [];
  for (const market of markets) {
    const marketId = marketIds.get(market.id);
    if (!marketId) throw new Error("iForBet market upsert did not return id for " + market.id);
    for (const outcome of market.outcomes) {
      outcomeRows.push({
        market_id: marketId,
        provider_outcome_id: outcome.id,
        outcome_name: outcome.name,
        odds: outcome.odds !== null && outcome.odds > 1 ? outcome.odds : null,
        previous_odds: null,
        display_status: outcome.status,
        raw_payload: outcome.raw,
      });
    }
  }

  const uniqueOutcomes = [...new Map(
    outcomeRows.map((row) => [String(row.market_id) + ":" + String(row.provider_outcome_id), row]),
  ).values()];
  const history = uniqueOutcomes.length
    ? await client.query(UPSERT_OUTCOMES_SQL, [JSON.stringify(uniqueOutcomes)])
    : { rowCount: 0 };

  return {
    provider: "iforbet",
    provider_event_id: fixture.id,
    event_id: eventId,
    markets_saved: marketRows.length,
    outcomes_saved: uniqueOutcomes.length,
    odds_changed: Number(history.rowCount ?? 0),
  };
}

async function syncBatch(env: Env, refs: Row[]) {
  const started = Date.now();
  const details: Array<{ fixture: IForBetFixture; markets: IForBetMarket[] }> = [];
  let marketFetchErrors = 0;
  for (const ref of refs) {
    const eventId = String(ref.event_id);
    const event = await fetchEventDetail(env, eventId);
    const fixture = normalizeFixture(event, Date.now(), 72 * 60 * 60 * 1000);
    if (!fixture || fixture.categoryId !== String(ref.category_id) ||
        fixture.tournamentId !== String(ref.tournament_id) ||
        fixture.categoryName !== String(ref.category_name).toLowerCase()) {
      marketFetchErrors++;
      throw new Error("iForBet event " + eventId + " failed prematch/category validation");
    }
    const markets = parseMarkets(event);
    if (!markets.length) {
      marketFetchErrors++;
      throw new Error("iForBet event " + eventId + " returned no usable markets");
    }
    details.push({ fixture, markets });
  }

  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await client.connect();
    const lock = await client.query("SELECT pg_try_advisory_lock(20261204, 45) AS locked");
    if (!lock.rows[0]?.locked) {
      return { provider: "iforbet", skipped: "another_iforbet_sync_is_running", batch: { requested: refs.length } };
    }
    try {
      const totals = { events_saved: 0, markets_saved: 0, outcomes_saved: 0, odds_changed: 0 };
      for (const item of details) {
        await client.query("BEGIN");
        try {
          const row = await syncFixture(client, item.fixture, item.markets);
          totals.events_saved++;
          totals.markets_saved += Number(row.markets_saved ?? 0);
          totals.outcomes_saved += Number(row.outcomes_saved ?? 0);
          totals.odds_changed += Number(row.odds_changed ?? 0);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
      }
      const result = {
        provider: "iforbet",
        batch: { requested: refs.length, detailed: details.length },
        market_fetch: {
          fixtures_requested: refs.length,
          fixtures_succeeded: details.length,
          markets: details.reduce((sum, item) => sum + item.markets.length, 0),
          outcomes: details.reduce((sum, item) => sum + item.markets.reduce((n, market) => n + market.outcomes.length, 0), 0),
          errors: marketFetchErrors,
        },
        persistence: totals,
        elapsed_ms: Date.now() - started,
      };
      console.log(JSON.stringify({ event: "iforbet_sync_completed", ...result }));
      return result;
    } finally {
      await client.query("SELECT pg_advisory_unlock(20261204, 45)");
    }
  } finally {
    await closeDatabaseClient(client, "sync");
  }
}

export default {
  async scheduled(): Promise<void> {
    // The central PREDYKTOR odds orchestrator is the only scheduler for provider ingestion.
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
    try {
      if (url.pathname === "/health") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        return json({
          service: "predyktor-iforbet-ingest",
          provider: "iforbet",
          mode: env.PROVIDER_MODE,
          write_enabled: env.WRITE_ENABLED === "true",
          sync_token_configured: Boolean(env.SYNC_TOKEN),
          database: await databaseHealth(env),
        });
      }
      if (url.pathname === "/discover") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const hours = horizonHours(url.searchParams.get("horizon_hours"));
        const result = await discoverFixtures(env, hours);
        return json({
          service: "predyktor-iforbet-ingest",
          ...result.stats,
          events: result.fixtures.map((fixture) => ({
            event_id: fixture.id,
            start: fixture.startDatetime,
            names: fixture.participants,
            home: fixture.home,
            away: fixture.away,
            category_id: fixture.categoryId,
            category_name: fixture.categoryName,
            tournament_id: fixture.tournamentId,
            tournament_name: fixture.tournamentName,
          })),
        });
      }
      if (url.pathname === "/preview") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        if (env.PROVIDER_MODE === "write") return json({ error: "preview_disabled_in_production" }, 403);
        const hours = horizonHours(url.searchParams.get("horizon_hours"));
        const limit = Number(url.searchParams.get("limit") ?? 2);
        if (!Number.isInteger(limit) || limit < 1 || limit > 3) return json({ error: "limit must be 1..3" }, 400);
        const discovered = await discoverFixtures(env, hours);
        const fixtures = [];
        for (const fixture of discovered.fixtures.slice(0, limit)) {
          const event = await fetchEventDetail(env, fixture.id);
          const markets = parseMarkets(event);
          fixtures.push({
            event_id: fixture.id,
            name: fixture.name,
            start: fixture.startDatetime,
            category: fixture.categoryName,
            tournament: fixture.tournamentName,
            markets: markets.length,
            outcomes: markets.reduce((sum, market) => sum + market.outcomes.length, 0),
            sample_markets: markets.slice(0, 5).map((market) => ({
              market_id: market.id,
              market_type_id: market.marketTypeId,
              name: market.name,
              outcomes: market.outcomes.slice(0, 4).map((outcome) => ({
                name: outcome.name,
                odds: outcome.odds,
                status: outcome.status,
              })),
            })),
          });
        }
        return json({ service: "predyktor-iforbet-ingest", discovery: discovered.stats, fixtures });
      }
      if (url.pathname === "/sync") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
        if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") return json({ error: "writes_disabled" }, 503);
        const body = await request.json() as { events?: unknown };
        const refs = validateRefs(body?.events);
        return json({ service: "predyktor-iforbet-ingest", mode: "write", ...(await syncBatch(env, refs)) });
      }
      return json({ service: "predyktor-iforbet-ingest", error: "not_found",
        endpoints: ["/health", "/discover", "/preview", "POST /sync"] }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: "iforbet_request_failed", request_id: requestId, path: url.pathname, error: message }));
      return json({ service: "predyktor-iforbet-ingest", error: message, request_id: requestId }, 502);
    }
  },
};
