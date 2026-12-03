import { Client } from "pg";

interface Env {
  HYPERDRIVE: { connectionString: string };
  PROVIDER_MODE: string;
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
      "User-Agent": "Mozilla/5.0 (compatible; PREDYKTOR/1.0)",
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/health") {
        const db = await databaseHealth(env);
        return json({ service: "predyktor-efortuna-ingest", mode: env.PROVIDER_MODE, database: db });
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
      return json({ error: "not_found", endpoints: ["/health", "/discover"] }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  },
};
