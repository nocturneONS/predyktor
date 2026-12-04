import { Client } from "pg";
import { planSyncFixtures, syncFixtures } from "./sync";

interface Env {
  HYPERDRIVE: { connectionString: string };
  PROVIDER_MODE: string;
  WRITE_ENABLED?: string;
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
// Provider requests are strictly sequential, with bounded retries for transient blocks and upstream failures.
const PROVIDER_MIN_INTERVAL_MS = 250;
const PROVIDER_MAX_ATTEMPTS = 3;
const RETRYABLE_STATUSES = new Set([403, 429, 500, 502, 503, 504]);

async function providerJson(path: string, stage: string): Promise<any> {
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
        const response = await fetch(API + path, {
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
        const error = new Error(`eFortuna HTTP ${response.status} at stage=${stage} path=${path} cf_ray=${response.headers.get("cf-ray") ?? "n/a"} body=${raw.slice(0, 300)}`);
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
      const backoffMs = attempt === 1 ? 2000 : 5000;
      console.warn(JSON.stringify({ event: "efortuna_retry_scheduled", stage, path, attempt,
        next_attempt: attempt + 1, delay_ms: backoffMs }));
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  } finally {
    release();
  }
}

async function discover(timeFilters: string[]) {
  const fixtures = new Map<string, any>();
  const stats = {
    catalogues: 0, tournamentsSeen: 0, tournamentsQueried: 0,
    tournamentsWithoutMatchFeature: 0, tournamentsMissingFilterMetadata: 0,
    tournamentsFilterMismatch: 0, tournamentsMissingId: 0, doublesTournamentsSkipped: 0,
    fixturesSeen: 0, fixturesSkipped: 0,
    categories: Object.fromEntries([...CATEGORIES].map((category) => [category, {
      tournaments_seen: 0, tournaments_queried: 0, fixtures_seen: 0, fixtures_eligible: 0,
    }])),
    by_filter: {} as Record<string, { tournaments_seen: number; tournaments_queried: number; fixtures_seen: number; fixtures_eligible: number }>,
  };

  for (const filter of timeFilters) {
    const filterStats = { tournaments_seen: 0, tournaments_queried: 0, fixtures_seen: 0, fixtures_eligible: 0 };
    const catalogue = await providerJson(
      `/offer/structure/api/v1_0/sport/${SPORT_ID}` +
      `/tournaments?categories=true&timeFilter=${encodeURIComponent(filter)}`,
      `catalogue:${filter}`,
    );
    stats.catalogues++;
    for (const tournament of catalogue.tournaments ?? []) {
      stats.tournamentsSeen++;
      filterStats.tournaments_seen++;
      const category = String(tournament.categorySeoName ?? "").toLowerCase();
      if (!CATEGORIES.has(category)) continue;
      stats.categories[category].tournaments_seen++;
      if (!(tournament.features ?? []).includes("MATCHES")) {
        stats.tournamentsWithoutMatchFeature++;
        continue;
      }
      // The catalogue endpoint already receives timeFilter. Do not silently drop
      // catalogue entries because optional per-tournament filter metadata is absent.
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
      const matches = await providerJson(
        `/offer/structure/api/v1_0/tournament/${encodeURIComponent(String(tournament.id)).replaceAll("%3A", ":")}` +
        `/matches?timeFilter=${encodeURIComponent(filter)}`,
        `matches:${filter}:${category}:${String(tournament.id)}`,
      );
      for (const fixture of matches.fixtures ?? []) {
        stats.fixturesSeen++;
        filterStats.fixtures_seen++;
        stats.categories[category].fixtures_seen++;
        const participants = fixture.participants ?? [];
        const fixtureName = String(fixture.name ?? "");
        if (
          !fixture.id || fixture.kind !== "PREMATCH" || fixture.status !== "ACTIVE" ||
          fixture.hasMarkets !== true || participants.length !== 2 || fixtureName.includes("/")
        ) {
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
  console.log(JSON.stringify({ event: "efortuna_discovery_completed", ...stats, unique_fixtures: fixtures.size }));
  return { fixtures: [...fixtures.values()], stats };
}


async function fetchMarkets(fixtureId: string): Promise<any[]> {
  const payload = await providerJson(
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

async function previewMarkets(fixtures: any[]) {
  const rows = [];
  const stats = { fixtures_requested: fixtures.length, fixtures_with_markets: 0, markets_total: 0, outcomes_total: 0, fixtures_failed: 0 };
  // Requests are deliberately sequential and paced; do not silently truncate the audit.
  for (const fixture of fixtures) {
    try {
      const markets = await fetchMarkets(String(fixture.id));
      const outcomes = markets.reduce((sum, market) => sum + (Array.isArray(market.outcomes) ? market.outcomes.length : 0), 0);
      if (markets.length) stats.fixtures_with_markets++;
      stats.markets_total += markets.length;
      stats.outcomes_total += outcomes;
      rows.push({ fixture_id: String(fixture.id), fixture_name: fixture.name ?? null, markets_count: markets.length, outcomes_count: outcomes, markets });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stats.fixtures_failed++;
      console.error(JSON.stringify({ event: "efortuna_markets_failed", stage: "markets", fixture_id: String(fixture.id), error: message }));
      // A provider block/rate limit is a hard stop: do not continue generating requests.
      if (/HTTP (403|429)/.test(message)) throw error;
      rows.push({ fixture_id: String(fixture.id), fixture_name: fixture.name ?? null, error: message });
    }
  }
  return { stats, fixtures: rows, truncated: false };
}

async function databaseHealth(env: Env) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await client.connect();
    const result = await client.query("SELECT current_database() AS database, now() AS server_time");
    return { connected: true, ...result.rows[0] };
  } finally {
    await client.end();
  }
}

export async function runScheduledSync(env: Env, timeFilters: string[] = ["today", "tomorrow"]): Promise<Record<string, unknown>> {
  if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") {
    throw new Error("eFortuna production writes are disabled");
  }
  const discovered = await discover(timeFilters);
  const fixtures = discovered.fixtures;
  const marketsByFixture = new Map<string, any[]>();
  for (const [index, fixture] of fixtures.entries()) {
    console.log(JSON.stringify({ event: "efortuna_markets_progress", index: index + 1, total: fixtures.length, fixture_id: String(fixture.id) }));
    marketsByFixture.set(String(fixture.id), await fetchMarkets(String(fixture.id)));
  }
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await client.connect();
    await client.query("SELECT pg_advisory_lock(20261203, 1)");
    let saved;
    try {
      saved = await syncFixtures(client, fixtures, marketsByFixture);
    } finally {
      await client.query("SELECT pg_advisory_unlock(20261203, 1)");
    }
    const totals = saved.reduce((acc, row) => ({
      fixtures: acc.fixtures + 1,
      markets_saved: acc.markets_saved + row.markets_saved,
      outcomes_saved: acc.outcomes_saved + row.outcomes_saved,
      odds_changed: acc.odds_changed + row.odds_changed,
    }), { fixtures: 0, markets_saved: 0, outcomes_saved: 0, odds_changed: 0 });
    const result = { discovery: discovered.stats, totals };
    console.log(JSON.stringify({ event: "scheduled_sync_completed", ...result }));
    return result;
  } finally {
    await client.end();
  }
}

async function authorizeGitHubRun(request: Request): Promise<{ runId: string } | Response> {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  const runId = request.headers.get("x-github-run-id") ?? "";
  if (!token || !/^\d+$/.test(runId)) return json({ error: "unauthorized" }, 401);

  const response = await fetch(`https://api.github.com/repos/nocturneONS/predyktor/actions/runs/${runId}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "PREDYKTOR-eFortuna-Worker",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return json({ error: "github_run_validation_failed", status: response.status }, 401);
  const run = await response.json() as any;
  const valid = run?.repository?.full_name === "nocturneONS/predyktor"
    && [".github/workflows/predyktor-provider-refresh.yml", ".github/workflows/efortuna-worker-test.yml"].includes(String(run?.path))
    && [440529798, 440551451].includes(Number(run?.workflow_id))
    && run?.head_branch === "main"
    && run?.status === "in_progress"
    && ["workflow_dispatch", "schedule"].includes(run?.event);
  if (!valid) return json({ error: "github_run_not_authorized" }, 403);
  return { runId };
}

export default {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduledSync(env));
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/health") {
        const db = await databaseHealth(env);
        return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, database: db });
      }
      if (env.PROVIDER_MODE === "write" && ["/probe-tournament", "/probe-markets", "/discover", "/preview", "/dry-run"].includes(url.pathname)) {
        return json({ error: "diagnostics_disabled_in_production" }, 403);
      }
      if (url.pathname === "/probe-tournament") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const tournamentId = url.searchParams.get("tournament_id") ?? "";
        const filter = url.searchParams.get("time_filter") ?? "today";
        if (!/^ufo:tour:[A-Za-z0-9-]+$/.test(tournamentId)) {
          return json({ error: "invalid_tournament_id", expected_prefix: "ufo:tour:" }, 400);
        }
        if (!["today", "tomorrow", "all"].includes(filter)) {
          return json({ error: "invalid_time_filter", allowed: ["today", "tomorrow", "all"] }, 400);
        }
        const path = `/offer/structure/api/v1_0/tournament/${encodeURIComponent(tournamentId).replaceAll("%3A", ":")}/matches?timeFilter=${encodeURIComponent(filter)}`;
        const startedAt = Date.now();
        const upstream = await fetch(API + path, {
          headers: {
            Accept: "application/json",
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36",
            Origin: "https://www.efortuna.pl",
            Referer: "https://www.efortuna.pl/",
          },
          signal: AbortSignal.timeout(15000),
        });
        const rawBody = await upstream.text();
        let body: unknown = rawBody;
        try { body = JSON.parse(rawBody); } catch { /* retain provider text response */ }
        const result = {
          service: "predyktor-efortuna-ingest",
          probe: "single_tournament_matches",
          tournament_id: tournamentId,
          time_filter: filter,
          upstream_status: upstream.status,
          upstream_ok: upstream.ok,
          elapsed_ms: Date.now() - startedAt,
          cf_ray: upstream.headers.get("cf-ray"),
          content_type: upstream.headers.get("content-type"),
          body,
        };
        return json(result, upstream.ok ? 200 : 502);
      }
      if (url.pathname === "/probe-markets") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const fixtureId = url.searchParams.get("fixture_id") ?? "";
        if (!/^ufo:mtch:[A-Za-z0-9-]+$/.test(fixtureId)) {
          return json({ error: "invalid_fixture_id", expected_prefix: "ufo:mtch:" }, 400);
        }
        const path = `/offer/markets/api/v1_0/fixture/${encodeURIComponent(fixtureId).replaceAll("%3A", ":")}/markets`;
        const startedAt = Date.now();
        const upstream = await fetch(API + path, {
          headers: {
            Accept: "application/json",
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36",
            Origin: "https://www.efortuna.pl",
            Referer: "https://www.efortuna.pl/",
          },
          signal: AbortSignal.timeout(15000),
        });
        const rawBody = await upstream.text();
        let body: unknown = rawBody;
        try { body = JSON.parse(rawBody); } catch { /* retain provider text response */ }
        return json({
          service: "predyktor-efortuna-ingest",
          probe: "single_fixture_markets",
          fixture_id: fixtureId,
          upstream_status: upstream.status,
          upstream_ok: upstream.ok,
          elapsed_ms: Date.now() - startedAt,
          cf_ray: upstream.headers.get("cf-ray"),
          content_type: upstream.headers.get("content-type"),
          body,
        }, upstream.ok ? 200 : 502);
      }
      if (url.pathname === "/discover") {
        const raw = url.searchParams.get("time_filters") ?? "today,tomorrow";
        const filters = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
        if (!filters.length || filters.some((v) => !["today", "tomorrow"].includes(v))) {
          return json({ error: "time_filters accepts today and/or tomorrow" }, 400);
        }
        const result = await discover(filters);
        return json({
          service: "predyktor-efortuna-ingest",
          mode: env.PROVIDER_MODE,
          write_enabled: false,
          fixtures_discovered: result.fixtures.length,
          discovery: result.stats,
          fixtures: result.fixtures,
        });
      }
      if (url.pathname === "/preview") {
        const raw = url.searchParams.get("time_filters") ?? "today,tomorrow";
        const filters = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
        if (!filters.length || filters.some((v) => !["today", "tomorrow"].includes(v))) {
          return json({ error: "time_filters accepts today and/or tomorrow" }, 400);
        }
        const discovered = await discover(filters);
        const preview = await previewMarkets(discovered.fixtures);
        return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, write_enabled: false, discovery: discovered.stats, ...preview });
      }
      if (url.pathname === "/dry-run") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const raw = url.searchParams.get("time_filters") ?? "today,tomorrow";
        const filters = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
        if (!filters.length || filters.some((v) => !["today", "tomorrow"].includes(v))) {
          return json({ error: "time_filters accepts today and/or tomorrow" }, 400);
        }
        const discovered = await discover(filters);
        const fixtures = discovered.fixtures;
        const marketsByFixture = new Map<string, any[]>();
        for (const [index, fixture] of fixtures.entries()) {
          console.log(JSON.stringify({ event: "efortuna_markets_progress", index: index + 1, total: fixtures.length, fixture_id: String(fixture.id) }));
          marketsByFixture.set(String(fixture.id), await fetchMarkets(String(fixture.id)));
        }
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        try {
          await client.connect();
          await client.query("BEGIN READ ONLY");
          try {
            const plans = await planSyncFixtures(client, fixtures, marketsByFixture);
            await client.query("COMMIT");
            const totals = plans.reduce((acc, row) => ({
              fixtures: acc.fixtures + 1,
              markets_insert: acc.markets_insert + row.markets.insert,
              markets_update: acc.markets_update + row.markets.update,
              outcomes_insert: acc.outcomes_insert + row.outcomes.insert,
              outcomes_update: acc.outcomes_update + row.outcomes.update,
              odds_history_insert: acc.odds_history_insert + row.odds_history_rows_to_insert,
            }), { fixtures: 0, markets_insert: 0, markets_update: 0, outcomes_insert: 0, outcomes_update: 0, odds_history_insert: 0 });
            return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, write_enabled: false, dry_run: true, database_access: "read_only", discovery: discovered.stats, totals, plans, truncated: false });
          } catch (error) {
            await client.query("ROLLBACK");
            throw error;
          }
        } finally {
          await client.end();
        }
      }
      if (url.pathname === "/sync") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        const authorization = await authorizeGitHubRun(request);
        if (authorization instanceof Response) return authorization;
        if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") {
          return json({ error: "production_writes_disabled" }, 503);
        }
        const body = await request.json().catch(() => ({})) as { time_filters?: unknown };
        const filters = Array.isArray(body.time_filters) ? body.time_filters : ["today", "tomorrow"];
        if (!filters.length || filters.some((filter) => !["today", "tomorrow"].includes(String(filter)))) {
          return json({ error: "time_filters accepts today and/or tomorrow" }, 400);
        }
        const result = await runScheduledSync(env, filters.map(String));
        return json({ service: "predyktor-efortuna-ingest", status: "completed", github_run_id: authorization.runId, ...result });
      }
      return json({ error: "not_found", endpoints: ["/health", "/probe-tournament", "/probe-markets", "/discover", "/preview", "/dry-run", "/sync"] }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  },
};
