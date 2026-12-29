import { connectProviderDatabase } from "../shared/provider-db-role";
import { Client } from "pg";
import { footballRoutes } from "../shared/football-routes";
import { nbaRoutes } from "../shared/nba-routes";
import { cs2Routes } from "../shared/cs2-routes";
import { f1Routes } from "../shared/f1-routes";
import { betclicF1 } from "./f1";
import { betclicCs2 } from "./cs2";
import { betclicNba } from "./nba";
import { betclicFootball } from "./football";
import { cs2Page, outrightPage, leaguePage, FOOTBALL_PAGE, footballDetail, footballPage } from "./client";
import {
  discoverMatches, fetchMatchMarkets, type BetclicEnv,
} from "./client";
import {
  normalizeBetclicMarkets,
  inferCompetitionCategory,
  type BetclicMatch,
  type BetclicMarket,
  type BetclicMarketQueryResult,
} from "./normalization";
import { syncFixtures } from "./sync";
import { marketCatalogueOptionsFromEnv } from "../shared/market-catalogue";
import { mergeMarketCatalogueSummaries } from "../shared/market-catalogue";

interface Env extends BetclicEnv {
  HYPERDRIVE?: { connectionString: string };
  DEPLOYMENT_ENV?: string;
  PROVIDER_DB_ROLE?: string;
  PROVIDER_MODE?: string;
  WRITE_ENABLED?: string;
  BETCLIC_DIAGNOSTICS?: string;
  SYNC_TOKEN?: string;
  TOTAL_GAMES_MIN_ODDS?: string;
  TOTAL_GAMES_MAX_ODDS?: string;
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
  const supplied = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!expected || supplied.length !== expected.length) return false;
  let diff = 0;
  for (let index = 0; index < expected.length; index++) diff |= expected.charCodeAt(index) ^ supplied.charCodeAt(index);
  return diff === 0;
}

function publicFixture(fixture: BetclicMatch): Row {
  return {
    event_id: fixture.id,
    start: fixture.startDatetime,
    name: fixture.name,
    home: fixture.home,
    away: fixture.away,
    category_name: inferCompetitionCategory(fixture.competitionName),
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

async function fetchSyncFixtures(env: Env, fixtures: BetclicMatch[]): Promise<{ fixtures: Array<{ fixture: BetclicMatch; markets: BetclicMarket[] }>; market_fetch_errors: number }> {
  const result: Array<{ fixture: BetclicMatch; markets: BetclicMarket[] }> = [];
  let marketFetchErrors = 0;
  for (const fixture of fixtures) {
    try {
      const queries = await fetchMatchMarkets(env, fixture.id, true);
      const failedQueries = queries.filter((query) => Boolean(query.error));
      marketFetchErrors += failedQueries.length;
      const markets = normalizeBetclicMarkets(queries.filter((query) => !query.error) as BetclicMarketQueryResult[]);
      result.push({ fixture, markets });
    } catch (error) {
      marketFetchErrors++;
      console.error(JSON.stringify({ event: "betclic_market_fetch_failed", event_id: fixture.id, error: error instanceof Error ? error.message : String(error) }));
      result.push({ fixture, markets: [] });
    }
  }
  return { fixtures: result, market_fetch_errors: marketFetchErrors };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const football = await footballRoutes(request, url, env, betclicFootball((offset) => footballPage(env, offset), FOOTBALL_PAGE, (id, code) => footballDetail(env, id, code)));
    if (football) return football;
    const nba = await nbaRoutes(request, url, env, (league) => betclicNba((offset) => leaguePage(env, offset, league), FOOTBALL_PAGE, (id, code) => footballDetail(env, id, code, true), league));
    if (nba) return nba;
    const cs2 = await cs2Routes(request, url, env, betclicCs2((offset) => cs2Page(env, offset), FOOTBALL_PAGE, (id, code) => footballDetail(env, id, code, true)));
    if (cs2) return cs2;
    const f1 = await f1Routes(request, url, env, betclicF1((offset) => outrightPage(env, "formula_1", offset), FOOTBALL_PAGE, (id, code) => footballDetail(env, id, code, true)));
    if (f1) return f1;

    if (url.pathname === "/health" && request.method === "GET") {
      const writesEnabled = env.PROVIDER_MODE === "write" && env.WRITE_ENABLED === "true";
      return json({
        service: SERVICE,
        provider: "betclic",
        integration_version: "pl-v1",
        status: "ok",
        locale: env.BETCLIC_LOCALE || "pl",
        regulation: "PL",
        regulator_zone: "PL",
        app_version: env.BETCLIC_APP_VERSION || "10.8.1-0",
        enabled: writesEnabled,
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
        const horizon = Number(url.searchParams.get("horizon_hours") ?? "168");
        const pageOffset = Number(url.searchParams.get("page_offset") ?? "0");
        const discovered = await discoverMatches(env, horizon, false, pageOffset);
        const discoveryDiagnostics = {
          source_total: discovered.sourceTotal,
          page_size: 20,
          page_step: 10,
          last_page_raw_count: discovered.lastPageRawCount,
          parsed_match_count: discovered.parsedMatchCount,
          allowed_tour_count: discovered.allowedTourCount,
          prematch_count: discovered.prematchCount,
          pages: discovered.pages,
          page_offset: pageOffset,
        };
        console.log(JSON.stringify({ event: "betclic_discovery_summary", ...discoveryDiagnostics }));
        return json({
          provider: "betclic",
          discovered: discovered.matches.length,
          eligible_singles: discovered.matches.length,
          raw_match_count: discovered.rawMatchCount,
          parsed_match_count: discovered.parsedMatchCount,
          allowed_tour_count: discovered.allowedTourCount,
          prematch_count: discovered.prematchCount,
          source_total: discovered.sourceTotal,
          page_size: 20,
          page_step: 10,
          last_page_raw_count: discovered.lastPageRawCount,
          pages: discovered.pages,
          page_offset: pageOffset,
          has_more: discovered.hasMore,
          next_offset: discovered.nextOffset,
          events: discovered.matches.map(publicFixture),
        });
      } catch (error) {
        return json({ provider: "betclic", error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    if (url.pathname === "/preview" && request.method === "GET") {
      try {
        const includePast = url.searchParams.get("include_past") === "true";
        const horizon = Number(url.searchParams.get("horizon_hours") ?? "168");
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
      const writesEnabled = env.PROVIDER_MODE === "write" && env.WRITE_ENABLED === "true";
      if (!writesEnabled) return json({ provider: "betclic", error: "writes_disabled" }, 403);
      if (!auth(request, env)) return json({ provider: "betclic", error: "unauthorized" }, 401);
      if (!env.HYPERDRIVE?.connectionString) return json({ provider: "betclic", error: "database_not_configured" }, 503);

      let body: Row;
      try { body = obj(await request.json()); } catch { return json({ provider: "betclic", error: "invalid_json" }, 400); }
      const eventIds = Array.isArray(body.event_ids) ? body.event_ids.map(String) : [];
      if (!eventIds.length || eventIds.length > MAX_EVENTS || eventIds.some(id => !/^[0-9]{6,20}$/.test(id))) {
        return json({ provider: "betclic", error: "event_ids_must_contain_1_to_5_valid_ids" }, 400);
      }

      const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
      try {
        await connectProviderDatabase(client, env, "predyktor_betclic_ingest");
        const discovered = await discoverMatches(env, 168);
        const fixtures = eventIds.map(id => discovered.matches.find(fixture => fixture.id === id)).filter((fixture): fixture is BetclicMatch => Boolean(fixture));
        if (fixtures.length !== eventIds.length) {
          return json({ provider: "betclic", error: "one_or_more_events_are_not_upcoming_prematch_fixtures", discovered: fixtures.length, requested: eventIds.length }, 409);
        }
        const fetched = await fetchSyncFixtures(env, fixtures);
        const details = fetched.fixtures;
        let results: Awaited<ReturnType<typeof syncFixtures>>;
        try {
          results = await syncFixtures(client, details, [20261205, 74], marketCatalogueOptionsFromEnv(env));
        } catch (error) {
          if (error instanceof Error && error.message === "sync_lock_busy") return json({ provider: "betclic", skipped: "sync_lock_busy" }, 409);
          throw error;
        }
        const verificationIds = results.map((item) => String(item.provider_event_id));
        const verification = verificationIds.length
          ? await client.query(
              `SELECT p.provider_event_id,p.event_id,
                      COUNT(DISTINCT m.id)::int AS markets,
                      COUNT(DISTINCT m.id) FILTER (WHERE m.approved_market_kind IS NOT NULL)::int AS approved_markets,
                      COUNT(DISTINCT m.id) FILTER (WHERE m.approved_market_kind IS NULL)::int AS unapproved_markets,
                      COUNT(DISTINCT m.id) FILTER (WHERE m.specifiers ? 'line')::int AS line_markets,
                      COUNT(DISTINCT o.id)::int AS outcomes,
                      COUNT(DISTINCT o.id) FILTER (WHERE o.approved_selection)::int AS approved_outcomes,
                      COUNT(DISTINCT o.id) FILTER (WHERE NOT o.approved_selection)::int AS unapproved_outcomes,
                      COUNT(DISTINCT o.id) FILTER (WHERE o.odds IS NOT NULL)::int AS priced_outcomes,
                      COUNT(DISTINCT h.id)::int AS odds_history_rows
                 FROM tennis_event_provider_ids p
                 LEFT JOIN tennis_event_markets m ON m.event_provider_id=p.id
                 LEFT JOIN tennis_event_outcomes o ON o.market_id=m.id
                 LEFT JOIN tennis_event_odds_history h ON h.outcome_id=o.id
                WHERE p.provider='betclic' AND p.provider_event_id = ANY($1::text[])
                GROUP BY p.provider_event_id,p.event_id`,
              [verificationIds],
            )
          : { rows: [] };
        const persistedById = new Map(verification.rows.map((row: Row) => [String(row.provider_event_id), row]));
        const persistedVerification = results.map((item) => {
          const persisted = persistedById.get(String(item.provider_event_id));
          const markets = Number(persisted?.markets ?? 0);
          const outcomes = Number(persisted?.outcomes ?? 0);
          const matchesReportedCounts = Boolean(persisted)
            && markets >= Number(item.markets_saved ?? 0)
            && outcomes >= Number(item.outcomes_saved ?? 0);
          return {
            provider_event_id: String(item.provider_event_id),
            found: Boolean(persisted),
            markets,
            approved_markets: Number(persisted?.approved_markets ?? 0),
            unapproved_markets: Number(persisted?.unapproved_markets ?? 0),
            line_markets: Number(persisted?.line_markets ?? 0),
            outcomes,
            approved_outcomes: Number(persisted?.approved_outcomes ?? 0),
            unapproved_outcomes: Number(persisted?.unapproved_outcomes ?? 0),
            priced_outcomes: Number(persisted?.priced_outcomes ?? 0),
            odds_history_rows: Number(persisted?.odds_history_rows ?? 0),
            matches_reported_counts: matchesReportedCounts,
          };
        });
        const persistence_verified = results.length === eventIds.length
          && persistedVerification.length === results.length
          && persistedVerification.every((item) => item.matches_reported_counts);
        return json({
          provider: "betclic",
          events_saved: results.length,
          markets_saved: results.reduce((sum, item) => sum + Number(item.markets_saved || 0), 0),
          approved_markets_saved: results.reduce((sum, item) => sum + Number(item.approved_markets_saved || 0), 0),
          unapproved_markets_saved: results.reduce((sum, item) => sum + Number(item.unapproved_markets_saved || 0), 0),
          line_markets_saved: results.reduce((sum, item) => sum + Number(item.line_markets_saved || 0), 0),
          outcomes_saved: results.reduce((sum, item) => sum + Number(item.outcomes_saved || 0), 0),
          approved_outcomes_saved: results.reduce((sum, item) => sum + Number(item.approved_outcomes_saved || 0), 0),
          unapproved_outcomes_saved: results.reduce((sum, item) => sum + Number(item.unapproved_outcomes_saved || 0), 0),
          odds_changed: results.reduce((sum, item) => sum + Number(item.odds_changed || 0), 0),
          market_fetch_errors: fetched.market_fetch_errors,
          market_diagnostics: mergeMarketCatalogueSummaries(results.map((item) => item.market_diagnostics)),
          persistence_verified,
          persisted_verification: persistedVerification,
          results,
          prediction_tables_touched: false,
        });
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
