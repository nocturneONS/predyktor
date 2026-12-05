import { Client } from "pg";
import {
  discoverMatches, fetchMatchMarkets, type BetclicEnv,
} from "./client";
import {
  normalizeBetclicMarkets,
  type BetclicMatch,
  type BetclicMarket,
  type BetclicMarketQueryResult,
} from "./normalization";
import { syncFixtures } from "./sync";

interface Env extends BetclicEnv {
  HYPERDRIVE?: { connectionString: string };
  PROVIDER_MODE?: string;
  WRITE_ENABLED?: string;
  BETCLIC_ENABLED?: string;
  BETCLIC_DIAGNOSTICS?: string;
  SYNC_TOKEN?: string;
}

type Row = Record<string, any>;
const SERVICE = "predyktor-betclic-ingest";
const MAX_EVENTS = 5;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function obj(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

function auth(request: Request, env: Env): boolean {
  const expected = env.SYNC_TOKEN ?? "";
  const supplied = (request.headers.get("authorization") ?? "").replace(/^Bearer\\s+/i, "");
  if (!expected || supplied.length !== expected.length) return false;
  let diff = 0;
  for (let index = 0; index < expected.length; index++) diff |= expected.charCodeAt(index) ^ supplied.charCodeAt(index);
  return diff === 0;
}

function inferCategory(value: string | null): string {
  const name = String(value ?? "").toLowerCase();
  if (name.includes("challenger")) return "CHALLENGER";
  if (name.includes("wta 125") || name.includes("125")) return "WTA_125";
  if (name.startsWith("wta") || name.includes(" wta ")) return "WTA";
  if (name.startsWith("atp") || name.includes(" atp ")) return "ATP";
  if (name.includes("itf")) return "ITF";
  return "TENNIS";
}

function publicFixture(fixture: BetclicMatch): Row {
  return {
    event_id: fixture.id,
    start: fixture.startDatetime,
    name: fixture.name,
    home: fixture.home,
    away: fixture.away,
    category_name: inferCategory(fixture.competitionName),
    tournament_id: fixture.competitionId,
    tournament_name: fixture.competitionName,
    is_live: fixture.isLive,
  };
}

async function previewFixtures(env: Env, fixtures: BetclicMatch[]): Promise<Row[]> {
  const previews: Row[] = [];
  for (const fixture of fixtures) {
    const queries = await fetchMatchMarkets(env, fixture.id, true);
    let mergedMarkets: BetclicMarket[] = [];
    let mergeError: string | null = null;
    try {
      mergedMarkets = normalizeBetclicMarkets(queries as BetclicMarketQueryResult[]);
    } catch (error) {
      mergeError = error instanceof Error ? error.message : String(error);
    }
    previews.push({
      ...publicFixture(fixture),
      market_queries: queries.map(query => ({
        market_code: query.marketCode,
        error: query.error ?? null,
        diagnostics: query.diagnostics ?? null,
        markets: query.markets.length,
        outcomes: query.markets.reduce((count, market) => count + market.outcomes.length, 0),
        sample: query.markets.map(market => ({
          name: market.name,
          market_type_id: market.marketTypeId,
          kind: market.kind,
          outcomes: market.outcomes.map(outcome => ({ name: outcome.name, odds: outcome.odds, status: outcome.status })),
        })),
      })),
      merged_market_count: mergedMarkets.length,
      merged_outcome_count: mergedMarkets.reduce((count, market) => count + market.outcomes.length, 0),
      merged_markets: mergedMarkets.map(market => ({
        id: market.id,
        market_type_id: market.marketTypeId,
        name: market.name,
        kind: market.kind,
        specifiers: market.specifiers,
        outcomes: market.outcomes.map(outcome => ({ id: outcome.id, name: outcome.name, odds: outcome.odds, status: outcome.status })),
      })),
      merge_error: mergeError,
      writes_performed: false,
    });
  }
  return previews;
}

async function fetchSyncFixtures(env: Env, fixtures: BetclicMatch[]): Promise<Array<{ fixture: BetclicMatch; markets: BetclicMarket[] }>> {
  const result: Array<{ fixture: BetclicMatch; markets: BetclicMarket[] }> = [];
  for (const fixture of fixtures) {
    const queries = await fetchMatchMarkets(env, fixture.id, true);
    const markets = normalizeBetclicMarkets(queries as BetclicMarketQueryResult[]);
    if (!markets.length) throw new Error("Betclic returned no normalized markets for event " + fixture.id);
    result.push({ fixture, markets });
  }
  return result;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      const writesEnabled = env.BETCLIC_ENABLED === "true" && env.PROVIDER_MODE === "write" && env.WRITE_ENABLED === "true";
      return json({
        service: SERVICE,
        provider: "betclic",
        integration_version: "pl-v1",
        status: "ok",
        locale: env.BETCLIC_LOCALE || "pl",
        regulation: "PL",
        regulator_zone: "PL",
        app_version: env.BETCLIC_APP_VERSION || "10.8.1-0",
        enabled: env.BETCLIC_ENABLED === "true",
        write_enabled: writesEnabled,
        gateway_vpc_configured: Boolean(env.EGRESS),
        database_configured: Boolean(env.HYPERDRIVE?.connectionString),
        sync_token_configured: Boolean(env.SYNC_TOKEN),
        diagnostics_enabled: env.BETCLIC_DIAGNOSTICS === "true",
        endpoints: ["/health", "/discover", "/preview", "/sync"],
      });
    }

    if (url.pathname === "/transport" && request.method === "GET" && env.BETCLIC_DIAGNOSTICS === "true") {
      const started = Date.now();
      try {
        const response = await env.EGRESS.fetch("https://offering.begmedia.com/", {
          method: "GET",
          headers: {
            accept: "*/*",
            "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
            origin: "https://www.betclic.pl",
            referer: "https://www.betclic.pl/",
            "accept-language": "pl-PL",
          },
          signal: AbortSignal.timeout(10_000),
        });
        const body = await response.text();
        return json({
          provider: "betclic",
          transport_probe: true,
          host_reachable: true,
          status: response.status,
          ok: response.ok,
          elapsed_ms: Date.now() - started,
          headers: Object.fromEntries(["content-type", "server", "via", "x-cache", "x-amz-cf-pop", "x-correlation-id"].map(name => [name, response.headers.get(name)])),
          body_preview: body.slice(0, 400),
        });
      } catch (error) {
        return json({ provider: "betclic", transport_probe: true, host_reachable: false, error: error instanceof Error ? error.message : String(error), elapsed_ms: Date.now() - started }, 502);
      }
    }

    if (url.pathname === "/discover" && request.method === "GET") {
      try {
        const horizon = Number(url.searchParams.get("horizon_hours") ?? 48);
        const discovered = await discoverMatches(env, horizon);
        return json({
          provider: "betclic",
          discovered: discovered.matches.length,
          eligible_singles: discovered.matches.length,
          raw_match_count: discovered.rawMatchCount,
          source_total: discovered.sourceTotal,
          pages: discovered.pages,
          events: discovered.matches.map(publicFixture),
        });
      } catch (error) {
        return json({ provider: "betclic", error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    if (url.pathname === "/preview" && request.method === "GET") {
      try {
        const includePast = url.searchParams.get("include_past") === "true";
        const horizon = Number(url.searchParams.get("horizon_hours") ?? 168);
        const rawId = url.searchParams.get("event_id");
        const rawIds = url.searchParams.get("event_ids");
        const requestedIds = rawId ? [rawId] : (rawIds ?? "").split(",").map(value => value.trim()).filter(Boolean);
        const discovered = await discoverMatches(env, horizon, includePast);
        const selected = requestedIds.length
          ? discovered.matches.filter(fixture => requestedIds.includes(fixture.id))
          : discovered.matches.slice(0, Math.max(1, Math.min(5, Number(url.searchParams.get("limit") ?? 1))));
        if (requestedIds.length && selected.length !== requestedIds.length) {
          return json({ provider: "betclic", error: "requested_event_not_found_in_feed", requested_event_ids: requestedIds, writes_performed: false }, 404);
        }
        const events = await previewFixtures(env, selected);
        return json({
          provider: "betclic",
          preview_only: true,
          include_past: includePast,
          discovered: discovered.matches.length,
          raw_match_count: discovered.rawMatchCount,
          events,
          writes_performed: false,
        });
      } catch (error) {
        return json({ provider: "betclic", error: error instanceof Error ? error.message : String(error), writes_performed: false }, 502);
      }
    }

    if (url.pathname === "/sync" && request.method === "POST") {
      const writesEnabled = env.BETCLIC_ENABLED === "true" && env.PROVIDER_MODE === "write" && env.WRITE_ENABLED === "true";
      if (!writesEnabled) return json({ provider: "betclic", error: "writes_disabled" }, 403);
      if (!auth(request, env)) return json({ provider: "betclic", error: "unauthorized" }, 401);
      if (!env.HYPERDRIVE?.connectionString) return json({ provider: "betclic", error: "database_not_configured" }, 503);

      let body: Row;
      try { body = obj(await request.json()); } catch { return json({ provider: "betclic", error: "invalid_json" }, 400); }
      const eventIds = Array.isArray(body.event_ids) ? body.event_ids.map(String) : [];
      if (!eventIds.length || eventIds.length > MAX_EVENTS || eventIds.some(id => !/^\\d{6,20}$/.test(id))) {
        return json({ provider: "betclic", error: "event_ids_must_contain_1_to_5_valid_ids" }, 400);
      }

      const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
      try {
        await client.connect();
        const lock = await client.query("SELECT pg_try_advisory_lock(20261205, 74) AS locked");
        if (!lock.rows[0]?.locked) return json({ provider: "betclic", skipped: "sync_lock_busy" }, 409);
        try {
          const discovered = await discoverMatches(env, 48);
          const fixtures = eventIds.map(id => discovered.matches.find(fixture => fixture.id === id)).filter((fixture): fixture is BetclicMatch => Boolean(fixture));
          if (fixtures.length !== eventIds.length) {
            return json({ provider: "betclic", error: "one_or_more_events_are_not_upcoming_prematch_fixtures", discovered: fixtures.length, requested: eventIds.length }, 409);
          }
          const details = await fetchSyncFixtures(env, fixtures);
          const results = await syncFixtures(client, details);
          return json({
            provider: "betclic",
            events_saved: results.length,
            markets_saved: results.reduce((sum, item) => sum + Number(item.markets_saved || 0), 0),
            outcomes_saved: results.reduce((sum, item) => sum + Number(item.outcomes_saved || 0), 0),
            odds_changed: results.reduce((sum, item) => sum + Number(item.odds_changed || 0), 0),
            results,
            prediction_tables_touched: false,
          });
        } finally {
          await client.query("SELECT pg_advisory_unlock(20261205, 74)");
        }
      } catch (error) {
        return json({ provider: "betclic", error: error instanceof Error ? error.message : String(error) }, 502);
      } finally {
        await client.end().catch(() => undefined);
      }
    }

    return json({ error: "not_found", service: SERVICE }, 404);
  },
  async scheduled(): Promise<void> {
    // The central odds orchestrator is the only scheduler.
  },
};
