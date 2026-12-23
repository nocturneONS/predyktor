import { connectProviderDatabase } from "../shared/provider-db-role";
import { Client } from "pg";
import { attempt, clip, interesting, walk } from "../shared/football-probe";
import { startDate, syncFixtures } from "./sync";
import { mergeMarketCatalogueSummaries } from "../shared/market-catalogue";
import { marketCatalogueOptionsFromEnv } from "../shared/market-catalogue";

interface Env {
  HYPERDRIVE: { connectionString: string };
  DEPLOYMENT_ENV?: string;
  PROVIDER_DB_ROLE?: string;
  EGRESS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  PROVIDER_MODE: string;
  WRITE_ENABLED?: string;
  SYNC_TOKEN?: string;
  TOTAL_GAMES_MIN_ODDS?: string;
  TOTAL_GAMES_MAX_ODDS?: string;
}

const API = "https://api.efortuna.pl";
const SPORT_ID = "ufo:sprt:0x";
const CATEGORIES = new Set(["atp", "wta", "wta-125-x", "atp-challenger"]);

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

let lastProviderRequestAt = 0;
let providerRequestQueue: Promise<void> = Promise.resolve();
// Keep upstream calls sequential and bound retries so a single fixture cannot hold a batch open for minutes.
const PROVIDER_MIN_INTERVAL_MS = 250;
const PROVIDER_MAX_ATTEMPTS = 4;
const PROVIDER_RETRY_DELAY_MS = 5_000;
const RETRYABLE_STATUSES = new Set([403, 429, 500, 502, 503, 504]);

async function providerJson(env: Env, path: string, stage: string): Promise<any> {
  const previous = providerRequestQueue;
  let release!: () => void;
  providerRequestQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    let lastError: unknown;
    for (let attempt = 1; attempt <= PROVIDER_MAX_ATTEMPTS; attempt++) {
      const waitMs = Math.max(0, PROVIDER_MIN_INTERVAL_MS - (Date.now() - lastProviderRequestAt));
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const startedAt = Date.now();
      try {
        const response = await env.EGRESS.fetch(API + path, {
          headers: {
            Accept: "application/json",
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36",
            Origin: "https://www.efortuna.pl",
            Referer: "https://www.efortuna.pl/",
          },
          signal: AbortSignal.timeout(15000),
        });
        lastProviderRequestAt = Date.now();
        const raw = await response.text();
        console.log(JSON.stringify({
          event: "efortuna_upstream_request", stage, path, status: response.status,
          attempt, max_attempts: PROVIDER_MAX_ATTEMPTS, ok: response.ok,
          elapsed_ms: Date.now() - startedAt, cf_ray: response.headers.get("cf-ray"),
          content_type: response.headers.get("content-type"),
          body_preview: response.ok ? undefined : raw.slice(0, 500),
        }));
        if (response.ok) {
          try { return JSON.parse(raw); }
          catch { throw new Error(`eFortuna returned invalid JSON at stage=${stage} path=${path}`); }
        }
        const error = new Error(`eFortuna HTTP ${response.status} at stage=${stage} path=${path} cf_ray=${response.headers.get("cf-ray")} body=${raw.slice(0, 300)}`);
        lastError = error;
        if (!RETRYABLE_STATUSES.has(response.status) || attempt === PROVIDER_MAX_ATTEMPTS) throw error;
      } catch (error) {
        lastProviderRequestAt = Date.now();
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ event: "efortuna_upstream_exception", stage, path,
          attempt, max_attempts: PROVIDER_MAX_ATTEMPTS, elapsed_ms: Date.now() - startedAt, error: message }));
        const retryable = /HTTP (403|429|500|502|503|504)/.test(message)
          || error instanceof Error && (error.name === "TimeoutError" || error.name === "TypeError");
        if (!retryable || attempt === PROVIDER_MAX_ATTEMPTS) throw error;
      }
      const delayMs = PROVIDER_RETRY_DELAY_MS * attempt;
      console.warn(JSON.stringify({ event: "efortuna_retry_scheduled", stage, path, attempt,
        next_attempt: attempt + 1, delay_ms: delayMs }));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  } finally {
    release();
  }
}

// eFortuna zwraca 404 "Structure with id <sport> not found", gdy w danym oknie (np. jutro) nie ma
// w ofercie żadnego turnieju tej dyscypliny (np. przerwa między sezonami). To pusty katalog, nie awaria.
export function isEmptyCatalogueError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /eFortuna HTTP 404 at stage=catalogue:/.test(message) && /Structure with id \S+ not found/.test(message);
}

async function catalogueOrEmpty(env: Env, path: string, stage: string): Promise<{ tournaments: any[]; empty?: boolean }> {
  try { return await providerJson(env, path, stage); }
  catch (error) {
    if (!isEmptyCatalogueError(error)) throw error;
    console.warn(JSON.stringify({ event: "efortuna_empty_catalogue", stage }));
    return { tournaments: [], empty: true };
  }
}

export function isFuturePrematchFixture(fixture: Record<string, any>, now = Date.now()): boolean {
  try {
    const start = startDate(fixture.startDatetime).getTime();
    return Number.isFinite(start) && start > now && start <= now + 168 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

export function isSinglesFixture(fixture: Record<string, any>): boolean {
  const participants = Array.isArray(fixture.participants) ? fixture.participants : [];
  const participantNames = participants.map((participant: any) => typeof participant === "string"
    ? participant
    : String(participant?.participantName ?? participant?.name ?? participant?.displayName ?? participant?.title ?? ""));
  return participants.length === 2
    && participantNames.every((name: string) => name.trim().length > 0)
    && !String(fixture.name ?? "").includes("/")
    && !participantNames.some((name: string) => name.includes("/"));
}

export function paginateTournamentPage<T>(items: T[], offset: number, limit: number) {
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0;
  const safeLimit = Number.isFinite(limit) ? Math.min(12, Math.max(1, Math.trunc(limit))) : 10;
  const end = safeOffset + safeLimit;
  const hasMore = end < items.length;
  return {
    items: items.slice(safeOffset, end),
    offset: safeOffset,
    limit: safeLimit,
    hasMore,
    nextOffset: hasMore ? end : null,
  };
}

async function discover(env: Env, timeFilters: string[], offset = 0, limit = 10) {
  const fixtures = new Map<string, any>();
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0;
  const safeLimit = Number.isFinite(limit) ? Math.min(12, Math.max(1, Math.trunc(limit))) : 10;
  let hasMore = false;
  const stats = {
    catalogues: 0, tournamentsSeen: 0, tournamentsQueried: 0,
    tournamentsWithoutMatchFeature: 0, tournamentsMissingFilterMetadata: 0,
    tournamentsFilterMismatch: 0, tournamentsMissingId: 0, doublesTournamentsSkipped: 0,
    fixturesSeen: 0, fixturesSkipped: 0, startedOrPastSkipped: 0,
    categories: Object.fromEntries([...CATEGORIES].map((category) => [category, {
      tournaments_seen: 0, tournaments_queried: 0, fixtures_seen: 0, fixtures_eligible: 0,
    }])),
    by_filter: {} as Record<string, { tournaments_seen: number; tournaments_queried: number; fixtures_seen: number; fixtures_eligible: number; total_tournaments: number; offset: number; limit: number; has_more: boolean }>,
  };

  // Process only the requested page. The orchestrator calls this endpoint repeatedly,
  // keeping each Worker invocation below Cloudflare's subrequest ceiling.
  for (const filter of [...new Set(timeFilters)]) {
    const filterStats = {
      tournaments_seen: 0, tournaments_queried: 0, fixtures_seen: 0, fixtures_eligible: 0,
      total_tournaments: 0, offset: safeOffset, limit: safeLimit, has_more: false,
    };
    const catalogue = await catalogueOrEmpty(env,
      `/offer/structure/api/v1_0/sport/${SPORT_ID}/tournaments?categories=true&timeFilter=${encodeURIComponent(filter)}`,
      `catalogue:${filter}`,
    );
    stats.catalogues++;
    const tournaments: any[] = Array.isArray(catalogue.tournaments) ? catalogue.tournaments as any[] : [];
    filterStats.total_tournaments = tournaments.length;
    const page = paginateTournamentPage(tournaments, safeOffset, safeLimit);
    filterStats.has_more = page.hasMore;
    hasMore ||= page.hasMore;

    for (const tournament of page.items) {
      stats.tournamentsSeen++;
      filterStats.tournaments_seen++;
      const category = String(tournament.categorySeoName ?? "").toLowerCase();
      if (!CATEGORIES.has(category)) continue;
      stats.categories[category].tournaments_seen++;
      if (!(tournament.features ?? []).includes("MATCHES")) {
        stats.tournamentsWithoutMatchFeature++;
        continue;
      }
      if (!Array.isArray(tournament.filters)) stats.tournamentsMissingFilterMetadata++;
      else if (!tournament.filters.includes(filter)) stats.tournamentsFilterMismatch++;
      const slug = String(tournament.seoName ?? "").toLowerCase();
      const name = String(tournament.name ?? "").toLowerCase();
      if ([slug, name].some((v) => v.includes("debel") || v.includes("doubles"))) {
        stats.doublesTournamentsSkipped++;
        continue;
      }
      if (!tournament.id) { stats.tournamentsMissingId++; continue; }
      stats.tournamentsQueried++;
      filterStats.tournaments_queried++;
      stats.categories[category].tournaments_queried++;
      console.log(JSON.stringify({ event: "efortuna_tournament_discovered", filter, category, tournament_id: String(tournament.id), tournament_name: tournament.name ?? null }));
      const matches = await providerJson(env,
        `/offer/structure/api/v1_0/tournament/${encodeURIComponent(String(tournament.id)).replaceAll("%3A", ":")}/matches?timeFilter=${encodeURIComponent(filter)}`,
        `matches:${filter}:${category}:${String(tournament.id)}`,
      );
      for (const fixture of matches.fixtures ?? []) {
        stats.fixturesSeen++;
        filterStats.fixtures_seen++;
        stats.categories[category].fixtures_seen++;
        if (!fixture.id || fixture.kind !== "PREMATCH" || fixture.status !== "ACTIVE" ||
            !isSinglesFixture(fixture)) {
          stats.fixturesSkipped++;
          continue;
        }
        if (!isFuturePrematchFixture(fixture)) {
          stats.startedOrPastSkipped++;
          stats.fixturesSkipped++;
          continue;
        }
        fixtures.set(String(fixture.id), fixture);
        filterStats.fixtures_eligible++;
        stats.categories[category].fixtures_eligible++;
      }
    }
    stats.by_filter[filter] = filterStats;
    console.log(JSON.stringify({ event: "efortuna_discovery_filter_completed", filter, ...filterStats }));
  }
  console.log(JSON.stringify({ event: "efortuna_discovery_page_completed", offset: safeOffset, limit: safeLimit, has_more: hasMore, ...stats, unique_fixtures: fixtures.size }));
  return {
    fixtures: [...fixtures.values()],
    stats,
    pagination: { offset: safeOffset, limit: safeLimit, has_more: hasMore, next_offset: hasMore ? safeOffset + safeLimit : null },
  };
}

async function fetchMarkets(env: Env, fixtureId: string): Promise<any[]> {
  const payload = await providerJson(env,
    `/offer/markets/api/v1_0/fixture/${encodeURIComponent(fixtureId).replaceAll("%3A", ":")}/markets`,
    `markets:${fixtureId}`,
  );
  if (Array.isArray(payload)) return payload.filter((row) => row && typeof row === "object" && row.kind === "PREMATCH");
  if (payload && typeof payload === "object") {
    for (const key of ["markets", "items", "data"]) {
      if (Array.isArray(payload[key])) return payload[key].filter((row: any) => row && typeof row === "object" && row.kind === "PREMATCH");
    }
  }
  throw new Error(`Unexpected eFortuna markets response for ${fixtureId}`);
}

async function previewMarkets(env: Env, fixtures: any[]) {
  const rows = [];
  const stats = { fixtures_requested: fixtures.length, fixtures_with_markets: 0, markets_total: 0, outcomes_total: 0, fixtures_failed: 0 };
  for (const fixture of fixtures) {
    try {
      const markets = await fetchMarkets(env,String(fixture.id));
      const outcomes = markets.reduce((sum, market) => sum + (Array.isArray(market.outcomes) ? market.outcomes.length : 0), 0);
      if (markets.length) stats.fixtures_with_markets++;
      stats.markets_total += markets.length;
      stats.outcomes_total += outcomes;
      rows.push({ fixture_id: String(fixture.id), fixture_name: fixture.name ?? null, markets_count: markets.length, outcomes_count: outcomes, markets });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stats.fixtures_failed++;
      console.error(JSON.stringify({ event: "efortuna_markets_failed", stage: "markets", fixture_id: String(fixture.id), error: message }));
      if (/HTTP (403|429)/.test(message)) throw error;
      rows.push({ fixture_id: String(fixture.id), fixture_name: fixture.name ?? null, error: message });
    }
  }
  return { stats, fixtures: rows, truncated: false };
}

function authorized(request: Request, env: Env): boolean {
  return Boolean(env.SYNC_TOKEN) &&
    request.headers.get("authorization") === `Bearer ${env.SYNC_TOKEN}`;
}

async function databaseHealth(env: Env) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await connectProviderDatabase(client, env, "predyktor_efortuna_ingest");
    const result = await client.query("SELECT current_database() AS database, now() AS server_time");
    return { connected: true, ...result.rows[0] };
  } finally {
    await client.end();
  }
}

async function syncBatch(env: Env, fixtures: any[]) {
  const started = Date.now();
  const marketsByFixture = new Map<string, any[]>();
  const stats = { requested: fixtures.length, fetched: 0, without_markets: 0, failed: 0, identity_unmatched: 0, markets: 0, outcomes: 0 };
  const errors: Array<{ fixture_id: string; error: string }> = [];
  let writeErrors = 0;

  for (const fixture of fixtures) {
    const fixtureId = String(fixture.id);
    try {
      const markets = await fetchMarkets(env, fixtureId);
      stats.fetched++;
      // Persist the fixture even when the bookmaker currently has no approved markets.
      marketsByFixture.set(fixtureId, markets);
      if (!markets.length) stats.without_markets++;
      stats.markets += markets.length;
      stats.outcomes += markets.reduce((total, market) => total + (market.outcomes?.length ?? 0), 0);
    } catch (error) {
      stats.failed++;
      const message = error instanceof Error ? error.message : String(error);
      errors.push({ fixture_id: fixtureId, error: message });
      console.error(JSON.stringify({ event: "efortuna_batch_market_failed", fixture_id: fixtureId, error: message }));
      // A market endpoint failure must not discard an otherwise eligible match.
      marketsByFixture.set(fixtureId, []);
    }
  }

  const fixturesToSync = fixtures;
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  const persisted: any[] = [];
  try {
    await connectProviderDatabase(client, env, "predyktor_efortuna_ingest");
    for (const fixture of fixturesToSync) {
      try {
        persisted.push(...await syncFixtures(client, [fixture], marketsByFixture, marketCatalogueOptionsFromEnv(env)));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const identityMiss = [
          "canonical_event_pair_phrase_not_found",
          "canonical_event_name_context_ambiguous",
          "canonical_event_name_context_provider_collision",
          "provider_event_identity_conflict",
        ].some(prefix => message.startsWith(prefix));
        if (identityMiss) stats.identity_unmatched++;
        else writeErrors++;
        errors.push({ fixture_id: String(fixture.id), error: message });
        const log = JSON.stringify({
          event: identityMiss ? "efortuna_fixture_identity_unmatched" : "efortuna_fixture_persist_failed",
          fixture_id: String(fixture.id),
          error: message,
        });
        if (identityMiss) console.warn(log);
        else console.error(log);
      }
    }
  } finally {
    await client.end();
  }

  const persistence = persisted.reduce((total, row) => ({
    fixtures_saved: total.fixtures_saved + 1,
    markets_saved: total.markets_saved + Number(row.markets_saved ?? 0),
    outcomes_saved: total.outcomes_saved + Number(row.outcomes_saved ?? 0),
    odds_changed: total.odds_changed + Number(row.odds_changed ?? 0),
  }), { fixtures_saved: 0, markets_saved: 0, outcomes_saved: 0, odds_changed: 0 });

  return {
    provider: "efortuna",
    batch: { requested: fixtures.length, selected_for_sync: fixturesToSync.length },
    market_fetch: stats,
    persistence,
    market_diagnostics: mergeMarketCatalogueSummaries(persisted.map((row) => row.market_diagnostics)),
    write_errors: writeErrors,
    errors,
    elapsed_ms: Date.now() - started,
  };
}

async function probeFootball(env: Env) {
  const get = (path: string) => attempt(async () => {
    const r = await env.EGRESS.fetch(API + path, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36", Origin: "https://www.efortuna.pl", Referer: "https://www.efortuna.pl/" }, signal: AbortSignal.timeout(15000) });
    const t = await r.text(); if (!r.ok) throw new Error(r.status + " " + t.slice(0, 250)); return JSON.parse(t);
  });
  const sports = await get("/offer/structure/api/v1_0/sports");
  const out: Record<string, unknown> = { sports: clip(sports, 1500) };
  for (const filter of ["today", "tomorrow", "week", "all", ""]) {
    const c = await get("/offer/structure/api/v1_0/sport/ufo:sprt:00/tournaments?categories=true" + (filter ? "&timeFilter=" + filter : ""));
    const t = Array.isArray(c?.tournaments) ? c.tournaments : null;
    out["filter:" + filter] = t ? { total: t.length, filters: [...new Set(t.flatMap((x: any) => x.filters ?? []))], names: t.filter((x: any) => interesting(x.categoryName ?? x.categorySeoName) || interesting(x.categorySeoName)).map((x: any) => [x.id, x.categorySeoName, x.seoName, x.name, (x.filters ?? []).join(",")]).slice(0, 60) } : clip(c, 400);
    const pl = t?.find((x: any) => /premier league/i.test(x.name ?? "") && /angl|engl/i.test((x.categoryName ?? "") + (x.categorySeoName ?? "")));
    if (pl && !out.matches) {
      const m = await get("/offer/structure/api/v1_0/tournament/" + pl.id + "/matches" + (filter ? "?timeFilter=" + filter : ""));
      const f = (m?.fixtures ?? [])[0]; out.tournament = clip(pl, 800); out.matches = [m?.fixtures?.length, clip(f ?? m, 1200)];
      if (f) { const k = await get("/offer/markets/api/v1_0/fixture/" + f.id + "/markets"); const rows: any[] = Array.isArray(k) ? k : k?.markets ?? k?.items ?? k?.data ?? [];
        out.markets = rows.slice(0, 80).map((x) => [x.name, x.typeId ?? x.type ?? null, x.kind, (x.outcomes ?? []).slice(0, 4).map((o: any) => (o.name ?? o.longName) + "@" + (o.odds?.decimal ?? o.odds ?? o.price)).join(" | ")]); out.raw_market = clip(rows[0], 1200); }
    }
  }
  return out;
}

export default {
  async scheduled(): Promise<void> {
    // Deliberately idle: GitHub Actions is the sole NeonDB writer.
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/football/probe" && request.method === "GET") return json(await probeFootball(env));
    if (url.pathname === "/health") {
        return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, database_writes: env.WRITE_ENABLED === "true", database: await databaseHealth(env) });
      }
      if (url.pathname === "/probe-tournament") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const tournamentId = url.searchParams.get("tournament_id") ?? "";
        const filter = url.searchParams.get("time_filter") ?? "today";
        if (!/^ufo:tour:[A-Za-z0-9-]+$/.test(tournamentId)) return json({ error: "invalid_tournament_id" }, 400);
        if (!["today", "tomorrow"].includes(filter)) return json({ error: "invalid_time_filter" }, 400);
        const path = "/offer/structure/api/v1_0/tournament/" + encodeURIComponent(tournamentId).replaceAll("%3A", ":") +
          "/matches?timeFilter=" + encodeURIComponent(filter);
        const body = await providerJson(env, path, "matches:" + filter + ":" + tournamentId);
        return json({ service: "predyktor-efortuna-ingest", probe: "single_tournament_matches",
          tournament_id: tournamentId, time_filter: filter, upstream_status: 200, upstream_ok: true, body });
      }
      if (url.pathname === "/probe-markets") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const fixtureId = url.searchParams.get("fixture_id") ?? "";
        if (!/^ufo:mtch:[A-Za-z0-9-]+$/.test(fixtureId)) return json({ error: "invalid_fixture_id" }, 400);
        const path = "/offer/markets/api/v1_0/fixture/" + encodeURIComponent(fixtureId).replaceAll("%3A", ":") + "/markets";
        const body = await providerJson(env,path, "markets:" + fixtureId);
        return json({ service: "predyktor-efortuna-ingest", probe: "single_fixture_markets",
          fixture_id: fixtureId, upstream_status: 200, upstream_ok: true, body });
      }
      if (url.pathname === "/catalogue") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const raw = url.searchParams.get("time_filters") ?? "today,tomorrow";
        const filters = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
        if (!filters.length || filters.some((v) => !["today", "tomorrow"].includes(v))) {
          return json({ error: "time_filters accepts today and/or tomorrow" }, 400);
        }
        const catalogues = [];
        for (const filter of filters) {
          const path = `/offer/structure/api/v1_0/sport/${SPORT_ID}/tournaments?categories=true&timeFilter=${encodeURIComponent(filter)}`;
          const payload = await catalogueOrEmpty(env,path, `catalogue:${filter}`);
          catalogues.push({ time_filter: filter, tournaments: payload.tournaments ?? [] });
        }
        return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, write_enabled: env.WRITE_ENABLED === "true", catalogues });
      }
      if (url.pathname === "/discover") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const raw = url.searchParams.get("time_filters") ?? "today,tomorrow";
        const filters = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
        if (!filters.length || filters.some((v) => !["today", "tomorrow"].includes(v))) {
          return json({ error: "time_filters accepts today and/or tomorrow" }, 400);
        }
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? 10);
        if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 12) {
          return json({ error: "offset must be non-negative and limit must be between 1 and 12" }, 400);
        }
        const result = await discover(env,filters,offset,limit);
        return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, write_enabled: false,
          fixtures_discovered: result.fixtures.length, discovery: result.stats, pagination: result.pagination, fixtures: result.fixtures });
      }
      if (url.pathname === "/preview") {
        const raw = url.searchParams.get("time_filters") ?? "today,tomorrow";
        const filters = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
        if (!filters.length || filters.some((v) => !["today", "tomorrow"].includes(v))) {
          return json({ error: "time_filters accepts today and/or tomorrow" }, 400);
        }
        const discovered = await discover(env,filters,0,10);
        const preview = await previewMarkets(env,discovered.fixtures);
        return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, write_enabled: false, discovery: discovered.stats, ...preview });
      }
      if (url.pathname === "/sync") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
        if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") {
          return json({ error: "writes_disabled" }, 503);
        }
        const body = await request.json() as { fixtures?: any[] };
        const fixtures = body?.fixtures;
        if (!Array.isArray(fixtures) || fixtures.length < 1 || fixtures.length > 5) {
          return json({ error: "fixtures must be an array containing 1 to 5 fixtures" }, 400);
        }
        for (const fixture of fixtures) {
          if (!fixture || !/^ufo:mtch:[A-Za-z0-9-]+$/.test(String(fixture.id ?? "")) ||
              !Array.isArray(fixture.participants) || fixture.participants.length !== 2 ||
              !isFuturePrematchFixture(fixture)) {
            return json({ error: "invalid_fixture_payload", fixture_id: fixture?.id ?? null }, 400);
          }
        }
        return json({ service: "predyktor-efortuna-ingest", mode: "write", ...(await syncBatch(env, fixtures)) });
      }
      return json({ error: "not_found", endpoints: ["/health", "/catalogue", "/probe-tournament", "/probe-markets", "/discover", "/preview", "/sync"] }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  },
};
