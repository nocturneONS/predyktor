import { connectProviderDatabase } from "../shared/provider-db-role";
import { Client } from "pg";
import {
  normalizeFixture,
  isValidSyncEventRef,
  parseDetailedEvent,
  parseEventList,
  parseMarkets,
  parseTournamentCatalog,
  wholeHourIso,
  sortTournamentIds,
  type Row,
  type SuperbetFixture,
  type TournamentRef,
} from "./normalization";
import { syncFixtures } from "./sync";
import { parseMatch, pickLeagues, readPrices, type League } from "./football";
import { saveFootballOdds, validFootballRefs, type FootballMatch, type FootballRead } from "../shared/football";
import { mergeMarketCatalogueSummaries } from "../shared/market-catalogue";
import { marketCatalogueOptionsFromEnv } from "../shared/market-catalogue";

interface Env {
  HYPERDRIVE: { connectionString: string };
  DEPLOYMENT_ENV?: string;
  PROVIDER_DB_ROLE?: string;
  PROVIDER_MODE: string;
  WRITE_ENABLED?: string;
  SYNC_TOKEN?: string;
  SUPERBET_CLIENT_ID?: string;
  TOTAL_GAMES_MIN_ODDS?: string;
  TOTAL_GAMES_MAX_ODDS?: string;
}

const API = "https://production-superbet-offer-pl.freetls.fastly.net";
const SPORT_ID = "2";
const DEFAULT_HORIZON_HOURS = 168;
const MAX_BATCH_SIZE = 3;
const MIN_UPSTREAM_INTERVAL_MS = 350;
const MAX_ATTEMPTS = 4;
const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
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
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 168) {
    throw new Error("horizon_hours must be an integer from 1 to 168");
  }
  return parsed;
}

async function providerJson(env: Env, path: string, stage: string): Promise<any> {
  const previous = upstreamQueue;
  let release!: () => void;
  upstreamQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const waitMs = Math.max(0, MIN_UPSTREAM_INTERVAL_MS - (Date.now() - lastUpstreamAt));
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const started = Date.now();
      try {
        const headers = new Headers({
          Accept: "application/json",
          "User-Agent": USER_AGENT,
          Origin: "https://superbet.pl",
          Referer: "https://superbet.pl/",
        });
        if (env.SUPERBET_CLIENT_ID) headers.set("x-client-id", env.SUPERBET_CLIENT_ID);
        const response = await fetch(API + path, {
          headers,
          redirect: "follow",
          signal: AbortSignal.timeout(20_000),
        });
        lastUpstreamAt = Date.now();
        const raw = await response.text();
        console.log(JSON.stringify({
          event: "superbet_upstream_request",
          stage,
          path,
          status: response.status,
          attempt,
          max_attempts: MAX_ATTEMPTS,
          elapsed_ms: Date.now() - started,
          content_type: response.headers.get("content-type"),
          age: response.headers.get("age"),
          x_cache: response.headers.get("x-cache"),
          body_preview: response.ok ? undefined : raw.slice(0, 300),
        }));
        if (!response.ok) {
          const error = new Error("Superbet HTTP " + response.status + " stage=" + stage + " path=" + path + " body=" + raw.slice(0, 250));
          lastError = error;
          if (!RETRYABLE_STATUSES.has(response.status) || attempt === MAX_ATTEMPTS) throw error;
        } else {
          try { return JSON.parse(raw); }
          catch { throw new Error("Superbet returned invalid JSON stage=" + stage + " path=" + path); }
        }
      } catch (error) {
        lastUpstreamAt = Date.now();
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        const retryable = /HTTP (408|425|429|500|502|503|504)/.test(message)
          || error instanceof Error && (error.name === "TimeoutError" || error.name === "TypeError");
        console.error(JSON.stringify({ event: "superbet_upstream_exception", stage, path, attempt, error: message }));
        if (!retryable || attempt === MAX_ATTEMPTS) throw error;
      }
      const base = Math.min(20_000, 1_500 * 2 ** (attempt - 1));
      const delayMs = Math.round(base * (0.75 + Math.random() * 0.5));
      console.warn(JSON.stringify({ event: "superbet_retry_scheduled", stage, attempt, next_attempt: attempt + 1, delay_ms: delayMs }));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  } finally {
    release();
  }
}

async function discoverFixtures(env: Env, hours: number) {
  const started = Date.now();
  const catalogPayload = await providerJson(env, "/v2/pl-PL/sport/" + SPORT_ID + "/tournaments", "tournament_catalog");
  const catalog = parseTournamentCatalog(catalogPayload);
  const tournamentById = new Map(catalog.tournaments.map((item) => [item.id, item]));
  const tournamentIds = sortTournamentIds(catalog.tournaments.map((item) => item.id));
  const now = Date.now();
  // Superbet requires startDate/endDate to be aligned to whole-hour precision.
  // Widen the API query window, then keep the exact horizon in normalizeFixture.
  const startDate = wholeHourIso(now - 30 * 60 * 1000, "floor");
  const endDate = wholeHourIso(now + hours * 60 * 60 * 1000, "ceil");
  const discovered = new Map<string, SuperbetFixture>();
  let eventListRequests = 0;
  let rawEvents = 0;
  let rejectedEvents = 0;

  // Keep query strings bounded; the active tournament catalog can expand during large events.
  for (let offset = 0; offset < tournamentIds.length; offset += 15) {
    const ids = tournamentIds.slice(offset, offset + 15);
    const query = new URLSearchParams({
      startDate,
      endDate,
      index: "active-prematch",
      sports: SPORT_ID,
      tournaments: ids.join(","),
    });
    const payload = await providerJson(env, "/v3/pl-PL/events?" + query.toString(), "event_list:" + (offset / 15 + 1));
    const events = parseEventList(payload);
    eventListRequests++;
    rawEvents += events.length;
    for (const event of events) {
      const fixture = normalizeFixture(event, tournamentById, now, hours * 60 * 60 * 1000);
      if (!fixture) { rejectedEvents++; continue; }
      discovered.set(fixture.id, fixture);
    }
  }

  const fixtures = [...discovered.values()].sort((a, b) => Date.parse(a.startDatetime) - Date.parse(b.startDatetime));
  const stats = {
    sport_id: SPORT_ID,
    categories: [...new Set(catalog.tournaments.map((item) => item.categoryName))].sort(),
    tournaments: catalog.tournaments.length,
    event_list_requests: eventListRequests,
    raw_events: rawEvents,
    eligible_singles: fixtures.length,
    rejected_events: rejectedEvents,
    horizon_hours: hours,
    start_date: startDate,
    end_date: endDate,
    elapsed_ms: Date.now() - started,
  };
  console.log(JSON.stringify({ event: "superbet_discovery_completed", ...stats }));
  return { fixtures, stats };
}

async function fetchEventDetail(env: Env, eventId: string): Promise<Row> {
  const query = new URLSearchParams({ events: eventId, includeOnly: "fixture,markets" });
  const payload = await providerJson(env, "/v3/pl-PL/events?" + query.toString(), "event_detail:" + eventId);
  return parseDetailedEvent(payload, eventId);
}

async function closeDatabaseClient(client: Client, context: string): Promise<void> {
  try {
    await client.end();
  } catch (error) {
    console.warn(JSON.stringify({
      event: "superbet_database_connection_close_failed",
      context,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

async function databaseHealth(env: Env) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  let stage = "connect";
  try {
    await connectProviderDatabase(client, env, "predyktor_superbet_ingest");
    stage = "query";
    const result = await client.query("SELECT current_database() AS database, now() AS server_time");
    return { connected: true, ...result.rows[0] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ event: "superbet_database_health_failed", stage, error: message }));
    throw new Error("Superbet database health " + stage + " failed: " + message);
  } finally {
    await closeDatabaseClient(client, "health");
  }
}

function authorized(request: Request, env: Env): boolean {
  return Boolean(env.SYNC_TOKEN) && request.headers.get("authorization") === "Bearer " + env.SYNC_TOKEN;
}

function validateRefs(value: unknown): Array<Row> {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH_SIZE) {
    throw new Error("events must contain 1 to " + MAX_BATCH_SIZE + " event references");
  }
  return value.map((row, index) => {
    if (!isValidSyncEventRef(row)) throw new Error("invalid_event_reference at index " + index);
    return {
      event_id: String(row.event_id).trim(),
      category_id: String(row.category_id).trim(),
      tournament_id: String(row.tournament_id).trim(),
      category_name: String(row.category_name).trim().toLowerCase(),
      tournament_name: String(row.tournament_name).trim(),
    };
  });
}

async function syncBatch(env: Env, refs: Row[]) {
  const started = Date.now();
  const details: Array<{ fixture: SuperbetFixture; markets: ReturnType<typeof parseMarkets> }> = [];
  const tournamentById = new Map<string, TournamentRef>();
  for (const ref of refs) {
    tournamentById.set(ref.tournament_id, {
      id: ref.tournament_id,
      categoryId: ref.category_id,
      categoryName: ref.category_name,
      name: ref.tournament_name,
    });
  }

  for (const ref of refs) {
    const eventId = String(ref.event_id);
    const event = await fetchEventDetail(env, eventId);
    const fixture = normalizeFixture(event, tournamentById, Date.now(), 168 * 60 * 60 * 1000);
    if (!fixture) throw new Error("Superbet event " + eventId + " failed tennis prematch validation");
    details.push({ fixture, markets: parseMarkets(event, eventId) });
  }

  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await connectProviderDatabase(client, env, "predyktor_superbet_ingest");
    let synced: Row[];
    try {
      synced = await syncFixtures(client, details, [20261204, 44], marketCatalogueOptionsFromEnv(env));
    } catch (error) {
      if (error instanceof Error && error.message === "sync_lock_busy") {
        return { provider: "superbet", skipped: "another_superbet_sync_is_running", batch: { requested: refs.length } };
      }
      throw error;
    }
    const totals = synced.reduce((result, row) => ({
      events_saved: result.events_saved + 1,
      markets_saved: result.markets_saved + Number(row.markets_saved ?? 0),
      outcomes_saved: result.outcomes_saved + Number(row.outcomes_saved ?? 0),
      odds_changed: result.odds_changed + Number(row.odds_changed ?? 0),
    }), { events_saved: 0, markets_saved: 0, outcomes_saved: 0, odds_changed: 0 });
    const result = {
      provider: "superbet",
      batch: { requested: refs.length, detailed: details.length },
      market_fetch: {
        fixtures_requested: details.length,
        fixtures_succeeded: details.length,
        markets: details.reduce((sum, item) => sum + item.markets.length, 0),
        outcomes: details.reduce((sum, item) => sum + item.markets.reduce((n, market) => n + market.outcomes.length, 0), 0),
      },
      persistence: totals,
      market_diagnostics: mergeMarketCatalogueSummaries(synced.map((row) => row.market_diagnostics)),
      elapsed_ms: Date.now() - started,
    };
    console.log(JSON.stringify({ event: "superbet_sync_completed", ...result }));
    return result;
  } finally {
    await closeDatabaseClient(client, "sync");
  }
}

const FOOTBALL_SPORT_ID = "5";

/** Piłka: ten sam interfejs i kolejka zapytań co tenis, inne ligi i rynki. */
async function discoverFootball(env: Env, hours: number) {
  const now = Date.now(); const horizonMs = hours * 60 * 60 * 1000;
  const { leagues, ambiguous, seen } = pickLeagues(await providerJson(env, "/v2/pl-PL/sport/" + FOOTBALL_SPORT_ID + "/tournaments", "football_catalog"));
  let events: Row[] = [];
  if (leagues.length) {
    const query = new URLSearchParams({
      startDate: wholeHourIso(now, "floor"), endDate: wholeHourIso(now + horizonMs, "ceil"), index: "active-prematch",
      sports: FOOTBALL_SPORT_ID, tournaments: sortTournamentIds(leagues.map((l) => l.tournamentId)).join(","),
    });
    events = parseEventList(await providerJson(env, "/v3/pl-PL/events?" + query.toString(), "football_list"));
  }
  const byId = new Map<string, League>(leagues.map((l) => [l.tournamentId, l]));
  const matches = events.map((e) => parseMatch(e, byId, now, horizonMs)).filter((m): m is FootballMatch => m !== null);
  const stats = { leagues: leagues.map((l) => l.code + ": " + l.name), ambiguous, raw_events: events.length, matches: matches.length };
  console.log(JSON.stringify({ event: "superbet_football_discovery", ...stats, seen }));
  return { stats, seen, matches };
}

async function syncFootball(env: Env, refs: FootballMatch[]) {
  const reads: FootballRead[] = []; const errors: string[] = []; const ambiguous: string[] = []; const empty: string[] = [];
  for (const match of refs) {
    try {
      const r = readPrices(await fetchEventDetail(env, match.id), match);
      reads.push({ match, prices: r.prices });
      ambiguous.push(...r.ambiguous.map((p) => match.id + ":" + p));
      // Brak któregoś rynku: zapisujemy nazwy z oferty, żeby poprawić rozpoznawanie.
      if (r.prices.length < 7) empty.push(match.id + " (" + r.prices.length + "/7): " + [...new Set(r.names)].slice(0, 60).join(" | "));
    } catch (error) { errors.push(match.id + ": " + (error instanceof Error ? error.message : String(error)).slice(0, 200)); }
  }
  if (empty.length) console.warn(JSON.stringify({ event: "superbet_football_markets_missing", empty }));
  let saved = { matches: 0, prices: 0, changed: 0 };
  if (reads.length) {
    const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
    try {
      await connectProviderDatabase(client, env, "predyktor_superbet_ingest");
      saved = await saveFootballOdds(client, "superbet", reads);
    } finally { await closeDatabaseClient(client, "football_sync"); }
  }
  return { requested: refs.length, read: reads.length, ...saved, incomplete: empty.length, missing_markets: empty.slice(0, 2), ambiguous, errors };
}

export default {
  async scheduled(): Promise<void> {
    // The central odds orchestrator is the only scheduler for provider ingestion.
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
    try {
      if (url.pathname === "/health") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        return json({
          service: "predyktor-superbet-ingest",
          provider: "superbet",
          mode: env.PROVIDER_MODE,
          write_enabled: env.WRITE_ENABLED === "true",
          sync_token_configured: Boolean(env.SYNC_TOKEN),
          client_id_configured: Boolean(env.SUPERBET_CLIENT_ID),
          database: await databaseHealth(env),
        });
      }
      if (url.pathname === "/discover") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const hours = horizonHours(url.searchParams.get("horizon_hours"));
        const result = await discoverFixtures(env, hours);
        return json({
          service: "predyktor-superbet-ingest",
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
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH_SIZE) {
          return json({ error: "limit must be 1.." + MAX_BATCH_SIZE }, 400);
        }
        const discovered = await discoverFixtures(env, hours);
        const fixtures = [];
        for (const fixture of discovered.fixtures.slice(0, limit)) {
          const event = await fetchEventDetail(env, fixture.id);
          const markets = parseMarkets(event, fixture.id);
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
        return json({ service: "predyktor-superbet-ingest", discovery: discovered.stats, fixtures });
      }
      if (url.pathname === "/sync") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
        if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") return json({ error: "writes_disabled" }, 503);
        const body = await request.json() as { events?: unknown };
        const refs = validateRefs(body?.events);
        const result = await syncBatch(env, refs);
        return json({ service: "predyktor-superbet-ingest", mode: "write", ...result }, "skipped" in result && result.skipped ? 409 : 200);
      }
      if (url.pathname === "/football/discover") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const r = await discoverFootball(env, horizonHours(url.searchParams.get("horizon_hours")));
        return json({ service: "predyktor-superbet-ingest", sport: "football", ...r.stats, seen: r.seen, events: r.matches });
      }
      if (url.pathname === "/football/sync") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
        if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") return json({ error: "writes_disabled" }, 503);
        const body = await request.json() as { matches?: unknown };
        return json({ service: "predyktor-superbet-ingest", sport: "football", ...await syncFootball(env, validFootballRefs(body?.matches)) });
      }
      return json({ service: "predyktor-superbet-ingest", error: "not_found",
        endpoints: ["/health", "/discover", "/preview", "POST /sync", "/football/discover", "POST /football/sync"] }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: "superbet_request_failed", request_id: requestId, path: url.pathname, error: message }));
      return json({ service: "predyktor-superbet-ingest", error: message, request_id: requestId }, 502);
    }
  },
};
