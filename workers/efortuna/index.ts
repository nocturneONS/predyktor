import { Client } from "pg";
import { planSyncFixtures, syncFixtures } from "./sync";

interface Env {
  HYPERDRIVE: { connectionString: string };
  PROVIDER_MODE: string;
  WRITE_ENABLED?: string;
  INGEST_TOKEN?: string;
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

async function providerJson(path: string): Promise<any> {
  const response = await fetch(API + path, {
    headers: {
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36",
      Origin: "https://www.efortuna.pl",
      Referer: "https://www.efortuna.pl/",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`eFortuna HTTP ${response.status} for ${path}`);
  return response.json();
}

async function discover(timeFilters: string[]) {
  const fixtures = new Map<string, any>();
  const stats = {
    catalogues: 0, tournamentsSeen: 0, tournamentsQueried: 0,
    tournamentsWithoutMatchFeature: 0, doublesTournamentsSkipped: 0,
    fixturesSeen: 0, fixturesSkipped: 0,
  };

  for (const filter of timeFilters) {
    const catalogue = await providerJson(
      `/offer/structure/api/v1_0/sport/${SPORT_ID}` +
      `/tournaments?categories=true&timeFilter=${encodeURIComponent(filter)}`,
    );
    stats.catalogues++;
    for (const tournament of catalogue.tournaments ?? []) {
      stats.tournamentsSeen++;
      if (!CATEGORIES.has(tournament.categorySeoName)) continue;
      if (!(tournament.features ?? []).includes("MATCHES")) {
        stats.tournamentsWithoutMatchFeature++;
        continue;
      }
      if (!(tournament.filters ?? []).includes(filter)) continue;
      const slug = String(tournament.seoName ?? "").toLowerCase();
      const name = String(tournament.name ?? "").toLowerCase();
      if ([slug, name].some((v) => v.includes("debel") || v.includes("doubles"))) {
        stats.doublesTournamentsSkipped++;
        continue;
      }
      if (!tournament.id) continue;
      stats.tournamentsQueried++;
      const matches = await providerJson(
        `/offer/structure/api/v1_0/tournament/${encodeURIComponent(String(tournament.id)).replaceAll("%3A", ":")}` +
        `/matches?timeFilter=${encodeURIComponent(filter)}`,
      );
      for (const fixture of matches.fixtures ?? []) {
        stats.fixturesSeen++;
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
      }
    }
  }
  return { fixtures: [...fixtures.values()], stats };
}


async function fetchMarkets(fixtureId: string): Promise<any[]> {
  const payload = await providerJson(
    `/offer/markets/api/v1_0/fixture/${encodeURIComponent(fixtureId).replaceAll("%3A", ":")}/markets`,
  );
  if (Array.isArray(payload)) return payload.filter((row) => row && typeof row === "object");
  if (payload && typeof payload === "object") {
    for (const key of ["markets", "items", "data"]) {
      if (Array.isArray(payload[key])) return payload[key].filter((row: any) => row && typeof row === "object");
    }
  }
  throw new Error(`Unexpected eFortuna markets response for ${fixtureId}`);
}

async function previewMarkets(fixtures: any[]) {
  const rows = [];
  const stats = { fixtures_requested: fixtures.length, fixtures_with_markets: 0, markets_total: 0, outcomes_total: 0, fixtures_failed: 0 };
  // Keep provider load bounded; preview remains read-only and intentionally sequential.
  for (const fixture of fixtures.slice(0, 40)) {
    try {
      const markets = await fetchMarkets(String(fixture.id));
      const outcomes = markets.reduce((sum, market) => sum + (Array.isArray(market.outcomes) ? market.outcomes.length : 0), 0);
      if (markets.length) stats.fixtures_with_markets++;
      stats.markets_total += markets.length;
      stats.outcomes_total += outcomes;
      rows.push({ fixture_id: String(fixture.id), fixture_name: fixture.name ?? null, markets_count: markets.length, outcomes_count: outcomes, markets });
    } catch (error) {
      stats.fixtures_failed++;
      rows.push({ fixture_id: String(fixture.id), fixture_name: fixture.name ?? null, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { stats, fixtures: rows, truncated: fixtures.length > 40 };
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

async function runScheduledSync(env: Env): Promise<void> {
  if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") {
    console.log(JSON.stringify({ event: "scheduled_sync_skipped", mode: env.PROVIDER_MODE, write_enabled: env.WRITE_ENABLED === "true" }));
    return;
  }
  const discovered = await discover(["today", "tomorrow"]);
  const fixtures = discovered.fixtures.slice(0, 40);
  const marketsByFixture = new Map<string, any[]>();
  for (const fixture of fixtures) {
    marketsByFixture.set(String(fixture.id), await fetchMarkets(String(fixture.id)));
  }
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await client.connect();
    const saved = await syncFixtures(client, fixtures, marketsByFixture);
    const totals = saved.reduce((acc, row) => ({
      fixtures: acc.fixtures + 1,
      markets_saved: acc.markets_saved + row.markets_saved,
      outcomes_saved: acc.outcomes_saved + row.outcomes_saved,
      odds_changed: acc.odds_changed + row.odds_changed,
    }), { fixtures: 0, markets_saved: 0, outcomes_saved: 0, odds_changed: 0 });
    console.log(JSON.stringify({ event: "scheduled_sync_completed", discovery: discovered.stats, totals }));
  } finally {
    await client.end();
  }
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
        const fixtures = discovered.fixtures.slice(0, 40);
        const marketsByFixture = new Map<string, any[]>();
        for (const fixture of fixtures) {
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
            return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, write_enabled: false, dry_run: true, database_access: "read_only", discovery: discovered.stats, totals, plans, truncated: discovered.fixtures.length > 40 });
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
        if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true" || !env.INGEST_TOKEN) {
          return json({ error: "writes_disabled", mode: env.PROVIDER_MODE, write_enabled: false }, 403);
        }
        if (request.headers.get("authorization") !== `Bearer ${env.INGEST_TOKEN}`) {
          return json({ error: "unauthorized" }, 401);
        }
        const raw = url.searchParams.get("time_filters") ?? "today,tomorrow";
        const filters = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
        if (!filters.length || filters.some((v) => !["today", "tomorrow"].includes(v))) {
          return json({ error: "time_filters accepts today and/or tomorrow" }, 400);
        }
        const discovered = await discover(filters);
        const fixtures = discovered.fixtures.slice(0, 40);
        const marketsByFixture = new Map<string, any[]>();
        for (const fixture of fixtures) {
          marketsByFixture.set(String(fixture.id), await fetchMarkets(String(fixture.id)));
        }
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        try {
          await client.connect();
          const saved = await syncFixtures(client, fixtures, marketsByFixture);
          return json({
            service: "predyktor-efortuna-ingest",
            mode: env.PROVIDER_MODE,
            write_enabled: true,
            discovery: discovered.stats,
            fixtures_processed: saved.length,
            totals: saved.reduce((acc, row) => ({
              markets_saved: acc.markets_saved + row.markets_saved,
              outcomes_saved: acc.outcomes_saved + row.outcomes_saved,
              odds_changed: acc.odds_changed + row.odds_changed,
            }), { markets_saved: 0, outcomes_saved: 0, odds_changed: 0 }),
            results: saved,
          });
        } finally {
          await client.end();
        }
      }
      return json({ error: "not_found", endpoints: ["/health", "/probe-tournament", "/probe-markets", "/discover", "/preview", "/dry-run", "/sync"] }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  },
};
