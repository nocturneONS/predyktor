import { connectProviderDatabase } from "../shared/provider-db-role";
import { Client } from "pg";
import { attempt, clip, interesting, walk } from "../shared/football-probe";
import {
  collectGroupIds,
  isUpcomingFixture,
  isAllowedLvbetCompetition,
  matchRejectionReasons,
  normalizeMatch,
  parseMarkets,
  parseMatches,
  parseSportsGroups,
  type LvbetFixture,
  type LvbetMarket,
} from "./normalization";
import { syncFixtures } from "./sync";
import { mergeMarketCatalogueSummaries } from "../shared/market-catalogue";
import { marketCatalogueOptionsFromEnv } from "../shared/market-catalogue";

interface Env {
  HYPERDRIVE: { connectionString: string };
  DEPLOYMENT_ENV?: string;
  PROVIDER_DB_ROLE?: string;
  PROVIDER_MODE: string;
  WRITE_ENABLED?: string;
  SYNC_TOKEN?: string;
  TOTAL_GAMES_MIN_ODDS?: string;
  TOTAL_GAMES_MAX_ODDS?: string;
}

const API = "https://offer.lvbet.pl";
const SPORT_GROUP_ID = "4";
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const MIN_UPSTREAM_INTERVAL_MS = 150;
let lastUpstreamAt = 0;
let upstreamQueue: Promise<void> = Promise.resolve();

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function providerJson(path: string, stage: string): Promise<any> {
  const previous = upstreamQueue;
  let release!: () => void;
  upstreamQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    let lastError: unknown;
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const waitMs = Math.max(0, MIN_UPSTREAM_INTERVAL_MS - (Date.now() - lastUpstreamAt));
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const started = Date.now();
      try {
        const response = await fetch(API + path, {
          headers: {
            Accept: "application/json",
            "User-Agent": USER_AGENT,
            Origin: "https://lvbet.pl",
            Referer: "https://lvbet.pl/",
          },
          redirect: "follow",
          signal: AbortSignal.timeout(20000),
        });
        lastUpstreamAt = Date.now();
        const raw = await response.text();
        console.log(JSON.stringify({
          event: "lvbet_upstream_request",
          stage,
          path,
          status: response.status,
          attempt,
          max_attempts: maxAttempts,
          ok: response.ok,
          elapsed_ms: Date.now() - started,
          content_type: response.headers.get("content-type"),
          cf_ray: response.headers.get("cf-ray"),
          body_preview: response.ok ? undefined : raw.slice(0, 400),
        }));
        if (!response.ok) {
          const error = new Error(`LVBet HTTP ${response.status} stage=${stage} path=${path} cf_ray=${response.headers.get("cf-ray") ?? "n/a"} body=${raw.slice(0, 250)}`);
          lastError = error;
          if (![429, 500, 502, 503, 504].includes(response.status) || attempt === maxAttempts) throw error;
        } else {
          try { return JSON.parse(raw); }
          catch { throw new Error(`LVBet returned invalid JSON stage=${stage} path=${path}`); }
        }
      } catch (error) {
        lastUpstreamAt = Date.now();
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({
          event: "lvbet_upstream_exception",
          stage,
          path,
          attempt,
          max_attempts: maxAttempts,
          error: message,
        }));
        const retryable = /HTTP (429|500|502|503|504)/.test(message)
          || error instanceof Error && (error.name === "TimeoutError" || error.name === "TypeError");
        if (!retryable || attempt === maxAttempts) throw error;
      }
      const delayMs = 3_000 * attempt;
      console.warn(JSON.stringify({ event: "lvbet_retry_scheduled", stage, path,
        attempt, next_attempt: attempt + 1, delay_ms: delayMs }));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  } finally {
    release();
  }
}

function horizonHours(value: string | null): number {
  if (value === null) return 168;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 168) throw new Error("horizon_hours must be an integer from 1 to 168");
  return parsed;
}

async function discoverFixtures(hours: number, diagnosticNames: string[] = []) {
  const dateTo = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
  const path = "/client-api/v5/matches/?" + new URLSearchParams({
    is_live: "false",
    date_to: dateTo,
    sports_groups_ids: SPORT_GROUP_ID,
    lang: "pl",
  }).toString();
  const payload = await providerJson(path, "matches_discovery");
  const rawMatches = parseMatches(payload);
  const now = Date.now();
  const fixtures: LvbetFixture[] = [];
  let rejected = 0;
  let withoutMarkets = 0;
  const rejectionReasons: Record<string, number> = {};
  const diagnosticCandidates: Array<Record<string, unknown>> = [];
  const normalizedTargets = diagnosticNames.map((name) => name.toLowerCase()).filter(Boolean);
  for (const raw of rawMatches) {
    const reasons = matchRejectionReasons(raw, now, hours * 60 * 60 * 1000);
    const fixture = normalizeMatch(raw);
    const namesText = [...(Array.isArray(raw.home) ? raw.home : []), ...(Array.isArray(raw.away) ? raw.away : [])]
      .map((value: any) => typeof value === "string" ? value : String(value?.name ?? value?.label ?? ""))
      .join(" ");
    const isDiagnosticCandidate = normalizedTargets.length > 0 &&
      normalizedTargets.some((target) => namesText.toLowerCase().includes(target));
    if (isDiagnosticCandidate && diagnosticCandidates.length < 20) {
      diagnosticCandidates.push({
        match_id: String(raw.match_id ?? ""),
        name: namesText,
        date: String(raw.date ?? ""),
        state: {
          is_pre: raw.state?.is_pre ?? null,
          is_live: raw.state?.is_live ?? null,
          status: raw.state?.status ?? null,
          markets_count: raw.state?.markets_count ?? null,
        },
        sports_groups_ids: Array.isArray(raw.sports_groups_ids) ? raw.sports_groups_ids : null,
        rejection_reasons: reasons,
      });
    }
    if (!fixture || reasons.length > 0) {
      rejected++;
      for (const reason of reasons.length ? reasons : ["normalization_rejected_without_reason"]) {
        rejectionReasons[reason] = (rejectionReasons[reason] ?? 0) + 1;
      }
      continue;
    }
    if (Number(raw.state?.markets_count ?? 0) <= 0) {
      // The match remains eligible; a missing market catalogue is not a match filter.
      withoutMarkets++;
      rejectionReasons.without_markets = (rejectionReasons.without_markets ?? 0) + 1;
    }
    fixtures.push(fixture);
  }
  fixtures.sort((a, b) => Date.parse(a.startDatetime) - Date.parse(b.startDatetime));
  const groupNames = await fetchGroupNames(fixtures);
  const supportedFixtures = fixtures.filter((fixture) =>
    isAllowedLvbetCompetition(
      groupNames.get(fixture.categoryId ?? "") ?? "",
      groupNames.get(fixture.tournamentId ?? "") ?? "",
    ),
  );
  const unsupportedTour = fixtures.length - supportedFixtures.length;
  if (unsupportedTour > 0) rejectionReasons.unsupported_tour = unsupportedTour;
  const stats = {
    raw_matches: rawMatches.length,
    eligible_singles: supportedFixtures.length,
    rejected_or_not_upcoming: rejected,
    without_markets: withoutMarkets,
    unsupported_tour: unsupportedTour,
    rejection_reasons: rejectionReasons,
    horizon_hours: hours,
    date_to: dateTo,
  };
  console.log(JSON.stringify({
    event: "lvbet_discovery_completed",
    ...stats,
    diagnostic_candidates: diagnosticCandidates,
  }));
  return { fixtures: supportedFixtures, groupNames, stats, diagnosticCandidates };
}

async function fetchGroupNames(fixtures: LvbetFixture[]): Promise<Map<string, string>> {
  const ids = collectGroupIds(fixtures);
  const names = new Map<string, string>();
  for (let offset = 0; offset < ids.length; offset += 20) {
    const batch = ids.slice(offset, offset + 20);
    const query = new URLSearchParams({ sports_groups_ids: batch.join(","), lang: "pl" });
    try {
      const payload = await providerJson("/client-api/v5/sports-groups/?" + query.toString(), `sports_groups:${offset / 20 + 1}`);
      for (const [id, name] of parseSportsGroups(payload)) names.set(id, name);
    } catch (error) {
      console.warn(JSON.stringify({ event: "lvbet_group_metadata_unavailable", offset, error: error instanceof Error ? error.message : String(error) }));
    }
  }
  return names;
}

async function fetchMarkets(matchId: string): Promise<LvbetMarket[]> {
  const query = new URLSearchParams({ matches_ids: matchId, lang: "pl" });
  const payload = await providerJson("/client-api/v5/markets/search/?" + query.toString(), `markets:${matchId}`);
  return parseMarkets(payload, matchId);
}

async function fetchAllMarkets(fixtures: LvbetFixture[], limit = fixtures.length) {
  const marketsByFixture = new Map<string, LvbetMarket[]>();
  const stats = { requested: 0, succeeded: 0, failed: 0, markets: 0, outcomes: 0 };
  const errors: Array<{ match_id: string; error: string }> = [];
  for (const fixture of fixtures.slice(0, limit)) {
    stats.requested++;
    try {
      const markets = await fetchMarkets(fixture.id);
      marketsByFixture.set(fixture.id, markets);
      stats.succeeded++;
      stats.markets += markets.length;
      stats.outcomes += markets.reduce((total, market) => total + market.outcomes.length, 0);
    } catch (error) {
      stats.failed++;
      const message = error instanceof Error ? error.message : String(error);
      errors.push({ match_id: fixture.id, error: message });
      console.error(JSON.stringify({ event: "lvbet_market_fetch_failed", match_id: fixture.id, error: message }));
      // Keep the eligible fixture in the persistence batch if market retrieval fails.
      marketsByFixture.set(fixture.id, []);
    }
  }
  return { marketsByFixture, stats, errors };
}

async function databaseHealth(env: Env) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await connectProviderDatabase(client, env, "predyktor_lvbet_ingest");
    const result = await client.query("SELECT current_database() AS database, now() AS server_time");
    return { connected: true, ...result.rows[0] };
  } finally {
    await client.end();
  }
}

async function runCycle(env: Env, hours: number, offset: number, limit: number) {
  if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") {
    throw new Error("LVBet writes are disabled by PROVIDER_MODE / WRITE_ENABLED");
  }
  const started = Date.now();
  const discovered = await discoverFixtures(hours);
  const batchFixtures = discovered.fixtures.slice(offset, offset + limit);
  if (!batchFixtures.length) {
    return {
      provider: "lvbet",
      discovery: discovered.stats,
      batch: { offset, limit, total_fixtures: discovered.fixtures.length, selected: 0 },
      market_fetch: { requested: 0, succeeded: 0, failed: 0, markets: 0, outcomes: 0 },
      persistence: { events_saved: 0, markets_saved: 0, outcomes_saved: 0, odds_changed: 0 },
      elapsed_ms: Date.now() - started,
    };
  }
  const groupNames = discovered.groupNames;
  const marketResult = await fetchAllMarkets(batchFixtures);
  const fixturesToSync = batchFixtures;
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await connectProviderDatabase(client, env, "predyktor_lvbet_ingest");
    let synced: Awaited<ReturnType<typeof syncFixtures>>;
    try {
      synced = await syncFixtures(client, fixturesToSync, marketResult.marketsByFixture, groupNames, [20261204, 42], marketCatalogueOptionsFromEnv(env));
    } catch (error) {
      if (error instanceof Error && error.message === "sync_lock_busy") {
        return { skipped: "another_lvbet_sync_is_running", discovery: discovered.stats, markets: marketResult.stats };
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
      provider: "lvbet",
      discovery: discovered.stats,
      batch: { offset, limit, total_fixtures: discovered.fixtures.length, selected: batchFixtures.length },
      market_fetch: marketResult.stats,
      persistence: totals,
      market_diagnostics: mergeMarketCatalogueSummaries(synced.map((row) => row.market_diagnostics)),
      market_fetch_errors: marketResult.errors.length,
      elapsed_ms: Date.now() - started,
    };
    console.log(JSON.stringify({ event: "lvbet_sync_completed", ...result }));
    return result;
  } finally {
    await client.end();
  }
}

function authorized(request: Request, env: Env): boolean {
  const token = env.SYNC_TOKEN;
  if (!token) return false;
  return request.headers.get("authorization") === `Bearer ${token}`;
}

async function probeFootball(_env: Env) {
  const groups = await attempt(async () => walk(await providerJson("/client-api/v5/sports-groups/?lang=pl", "probe_groups"), 60));
  const to = new Date(Date.now() + 168 * 3600e3).toISOString();
  const list = await attempt(async () => parseMatches(await providerJson("/client-api/v5/matches/?" + new URLSearchParams({ is_live: "false", date_to: to, sports_groups_ids: "1", lang: "pl" }), "probe_matches")));
  if (!Array.isArray(list)) return { groups, list };
  const ids = [...new Set(list.flatMap((m) => (m.sports_groups_ids ?? []).map(String)))];
  const names = new Map<string, string>();
  for (let i = 0; i < Math.min(ids.length, 600); i += 20) await attempt(async () => { for (const [k, v] of parseSportsGroups(await providerJson("/client-api/v5/sports-groups/?" + new URLSearchParams({ sports_groups_ids: ids.slice(i, i + 20).join(","), lang: "pl" }), "probe_names"))) names.set(k, v); });
  const label = (m: any) => (m.sports_groups_ids ?? []).map((g: unknown) => g + "=" + (names.get(String(g)) ?? "?")).join(" > ");
  const leagues = [...new Set(list.map(label))].filter(interesting);
  const pick = list.find((m) => /Anglia.*Premier League/i.test(label(m))) ?? list.find((m) => interesting(label(m))) ?? list[0];
  const markets = pick ? await attempt(async () => parseMarkets(await providerJson("/client-api/v5/markets/search/?" + new URLSearchParams({ matches_ids: String(pick.match_id), lang: "pl" }), "probe_markets"), "x")) : null;
  return { groups, matches: list.length, group_ids: ids.length, leagues, pick: clip(pick, 1200),
    markets: Array.isArray(markets) ? markets.slice(0, 70).map((x) => [x.name, x.label, x.kind, x.specifiers.line, x.outcomes.slice(0, 4).map((o) => o.name + "@" + o.odds + "/" + o.status).join(" | ")]) : markets, raw_market: Array.isArray(markets) ? clip(markets[0]?.raw, 1200) : null };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/football/probe" && request.method === "GET") return json(await probeFootball(env));
    if (url.pathname === "/health") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        return json({
          service: "predyktor-lvbet-ingest",
          provider: "lvbet",
          mode: env.PROVIDER_MODE,
          write_enabled: env.WRITE_ENABLED === "true",
          sync_token_configured: Boolean(env.SYNC_TOKEN),
          database: await databaseHealth(env),
        });
      }

      if (url.pathname === "/discover") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const diagnosticNames = (url.searchParams.get("diagnostic_names") ?? "")
          .split(",").map((value) => value.trim().slice(0, 80)).filter(Boolean).slice(0, 4);
        const result = await discoverFixtures(horizonHours(url.searchParams.get("horizon_hours")), diagnosticNames);
        return json({ service: "predyktor-lvbet-ingest", ...result.stats,
          diagnostic_candidates: result.diagnosticCandidates,
          fixtures: result.fixtures.map((fixture) => ({
            match_id: fixture.id, date: fixture.startDatetime, home: fixture.home, away: fixture.away,
            category_id: fixture.categoryId, tournament_id: fixture.tournamentId,
            category_name: result.groupNames.get(fixture.categoryId ?? "") ?? null,
            tournament_name: result.groupNames.get(fixture.tournamentId ?? "") ?? null,
            markets_count: Number(fixture.raw.state?.markets_count ?? 0),
          })) });
      }

      if (url.pathname === "/preview") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const hours = horizonHours(url.searchParams.get("horizon_hours"));
        const rawLimit = Number(url.searchParams.get("limit") ?? 5);
        if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 20) return json({ error: "limit must be 1..20" }, 400);
        const discovered = await discoverFixtures(hours);
        const result = await fetchAllMarkets(discovered.fixtures, rawLimit);
        return json({
          service: "predyktor-lvbet-ingest",
          discovery: discovered.stats,
          market_fetch: result.stats,
          errors: result.errors,
          fixtures: discovered.fixtures.slice(0, rawLimit).map((fixture) => ({
            match_id: fixture.id,
            name: fixture.name,
            date: fixture.startDatetime,
            home: fixture.home,
            away: fixture.away,
            markets: (result.marketsByFixture.get(fixture.id) ?? []).map((market) => ({
              market_id: market.id, name: market.name, label: market.label, line: market.specifiers.line,
              selections: market.outcomes.map((outcome) => ({ selection_id: outcome.id, name: outcome.name, odds: outcome.odds, status: outcome.status })),
            })),
          })),
        });
      }

      if (url.pathname === "/probe-markets") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const matchId = url.searchParams.get("match_id") ?? "";
        if (!/^bc:[A-Za-z0-9_-]+$/.test(matchId)) return json({ error: "invalid_match_id" }, 400);
        const markets = await fetchMarkets(matchId);
        return json({
          service: "predyktor-lvbet-ingest",
          match_id: matchId,
          markets_count: markets.length,
          outcomes_count: markets.reduce((total, market) => total + market.outcomes.length, 0),
          markets: markets.map((market) => ({ id: market.id, name: market.name, label: market.label, selections: market.outcomes.length })),
        });
      }

      if (url.pathname === "/sync") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
        const hours = horizonHours(url.searchParams.get("horizon_hours"));
        const rawOffset = Number(url.searchParams.get("offset") ?? 0);
        const rawLimit = Number(url.searchParams.get("limit") ?? 10);
        if (!Number.isInteger(rawOffset) || rawOffset < 0) return json({ error: "offset must be a non-negative integer" }, 400);
        if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 20) return json({ error: "limit must be an integer from 1 to 20" }, 400);
        const result = await runCycle(env, hours, rawOffset, rawLimit);
        return json(result, "skipped" in result && result.skipped ? 409 : 200);
      }

      return json({ service: "predyktor-lvbet-ingest", error: "not_found",
        endpoints: ["/health", "/discover", "/preview", "/probe-markets?match_id=bc:...", "POST /sync"] }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: "lvbet_request_failed", path: url.pathname, error: message }));
      return json({ service: "predyktor-lvbet-ingest", error: message }, 502);
    }
  },
};
