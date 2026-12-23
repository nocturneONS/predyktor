import { connectProviderDatabase } from "../shared/provider-db-role";
import { Client } from "pg";
import { attempt, clip, interesting, walk } from "../shared/football-probe";
import { syncFixtures, type BetfanSyncRow } from "./sync";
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

const API = "https://betfan.pl";
const CATEGORIES = [
  { name: "ATP", id: 396 },
  { name: "WTA", id: 399 },
  { name: "WTA_125", id: 1238 },
  { name: "CHALLENGER", id: 210 },
] as const;
const MIN_REQUEST_INTERVAL_MS = 250;
const MAX_EVENT_HORIZON_MS = 168 * 60 * 60 * 1000;
let requestQueue: Promise<void> = Promise.resolve();
let lastRequestAt = 0;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function eventPayloadWithoutMarkets(event: Record<string, any>): Record<string, any> {
  const payload = { ...event };
  delete payload.games;
  return payload;
}

export function shouldRecordOddsHistory(previousOdds: number | null, currentOdds: number | null): boolean {
  return currentOdds !== null && Number.isFinite(currentOdds) && currentOdds > 1
    && (previousOdds === null || !Number.isFinite(previousOdds) || previousOdds !== currentOdds);
}

export function normalizeOdds(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1.01 ? parsed : null;
}

export function normalizeName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function participants(event: any): string[] {
  const rows = Array.isArray(event?.participants) ? event.participants : [];
  const names = rows.map((item: any) => typeof item === "string" ? item.trim() :
    String(item?.participantName ?? item?.name ?? item?.competitorName ?? item?.title ?? "").trim()
  ).filter(Boolean);
  if (names.length >= 2) return names.slice(0, 2);
  const eventName = String(event?.eventName ?? event?.name ?? "");
  const parts = eventName.split(/\s+(?:-|–|—|vs\.?|v\.?|:|\/)\s+/i);
  return parts.length === 2 ? parts.map((part) => part.trim()) : [];
}

export function collectEvents(payload: any): any[] {
  const found = new Map<string, any>();
  const visited = new Set<any>();
  const walk = (value: any): void => {
    if (!value || typeof value !== "object" || visited.has(value)) return;
    visited.add(value);
    if (!Array.isArray(value) && value.eventId !== undefined && value.eventId !== null) {
      found.set(String(value.eventId), value);
      return;
    }
    for (const child of Array.isArray(value) ? value : Object.values(value)) walk(child);
  };
  walk(payload?.data);
  if (!found.size) walk(payload);
  return [...found.values()];
}

export function eventStart(event: any): Date | null {
  const raw = event?.eventStart ?? event?.startDate ?? event?.startTime;
  if (raw === null || raw === undefined || raw === "") return null;
  const numeric = typeof raw === "number" || /^\d+(?:\.\d+)?$/.test(String(raw).trim());
  const parsed = numeric
    ? new Date(Number(raw) > 10_000_000_000 ? Number(raw) : Number(raw) * 1000)
    : new Date(String(raw));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function warsawDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function warsawTodayAndTomorrow(): Set<string> {
  const today = warsawDate(new Date());
  const [year, month, day] = today.split("-").map(Number);
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1));
  return new Set([today, tomorrow.toISOString().slice(0, 10)]);
}

export function isExcludedTournament(value: unknown): boolean {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const label = typeof value === "string" ? value : String(row.name ?? row.label ?? row.title ?? row.tournamentName ?? row.competitionName ?? "");
  return /(^|\b)(itf|futures?|utr|exhibition|legends?|friendly|showmatch)(\b|$)/i.test(label);
}
export function isDoubles(event: any, names = participants(event)): boolean {
  const label = String(event?.eventName ?? event?.name ?? "");
  return label.includes("/") || names.some((name) => name.includes("/"));
}

export function isLive(event: any): boolean {
  if ([true, 1, "1", "true", "yes"].includes(event?.isLive)) return true;
  const values = ["status", "eventStatus", "event_status", "state", "eventState", "event_state"]
    .map((key) => String(event?.[key] ?? "").toLowerCase().replace(/[_-]/g, " "));
  return values.some((value) => ["live", "inplay", "in play", "started", "trwa", "na zywo", "na żywo"]
    .some((token) => value.includes(token)));
}

export function shouldIncludeEventDate(start: Date | null, targetDates: Set<string>): boolean {
  return start === null || targetDates.has(warsawDate(start));
}

export function isWithinFutureHorizon(start: Date | null, now = Date.now()): boolean {
  if (!start) return false;
  const timestamp = start.getTime();
  return Number.isFinite(timestamp) && timestamp > now && timestamp <= now + MAX_EVENT_HORIZON_MS;
}

function field(event: any, ...keys: string[]): string | null {
  for (const key of keys) {
    let value = event?.[key];
    if (value && typeof value === "object") value = value.name ?? value.label ?? value.title;
    if (value !== null && value !== undefined && String(value).trim()) return String(value).trim();
  }
  return null;
}

async function providerJson(path: string, stage: string): Promise<any> {
  const previous = requestQueue;
  let release!: () => void;
  requestQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    let lastError: unknown;
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const wait = Math.max(0, MIN_REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt));
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      const started = Date.now();
      try {
        const response = await fetch(API + path, {
          headers: {
            Accept: "application/json",
            "Accept-Encoding": "gzip",
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36",
            Referer: "https://betfan.pl/",
          },
          signal: AbortSignal.timeout(15000),
        });
        lastRequestAt = Date.now();
        const raw = await response.text();
        console.log(JSON.stringify({
          event: "betfan_upstream_request", stage, path, status: response.status,
          attempt, max_attempts: maxAttempts, ok: response.ok, elapsed_ms: Date.now() - started,
          cf_ray: response.headers.get("cf-ray"),
          body_preview: response.ok ? undefined : raw.slice(0, 400),
        }));
        if (!response.ok) {
          const error = new Error(`BETFAN HTTP ${response.status} stage=${stage} path=${path} cf_ray=${response.headers.get("cf-ray") ?? "n/a"} body=${raw.slice(0, 250)}`);
          lastError = error;
          if (![429, 500, 502, 503, 504].includes(response.status) || attempt === maxAttempts) throw error;
        } else {
          const payload = JSON.parse(raw);
          if (!payload || typeof payload !== "object" || payload.isError) {
            throw new Error(`BETFAN invalid API response stage=${stage} path=${path}`);
          }
          return payload;
        }
      } catch (error) {
        lastRequestAt = Date.now();
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ event: "betfan_upstream_exception", stage, path,
          attempt, max_attempts: maxAttempts, elapsed_ms: Date.now() - started, error: message }));
        const retryable = /HTTP (429|500|502|503|504)/.test(message)
          || error instanceof Error && (error.name === "TimeoutError" || error.name === "TypeError");
        if (!retryable || attempt === maxAttempts) throw error;
      }
      const delayMs = 3_000 * attempt;
      console.warn(JSON.stringify({ event: "betfan_retry_scheduled", stage, path,
        attempt, next_attempt: attempt + 1, delay_ms: delayMs }));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  } finally {
    release();
  }
}

async function discoverCatalog() {
  const stats: Record<string, number> = {
    categories: 0, listed_events: 0, date_events: 0, doubles_skipped: 0,
    started_or_live_skipped: 0, excluded_tournaments: 0, events_eligible: 0, category_failures: 0,
  };
  const eligible: any[] = [];
  for (const category of CATEGORIES) {
    try {
      const payload = await providerJson(`/api/v1/market/categories/${category.id}/events`, `category:${category.name}`);
      const events = collectEvents(payload);
      stats.categories++;
      stats.listed_events += events.length;
      console.log(JSON.stringify({ event: "betfan_category_discovered", category: category.name, category_id: category.id, events: events.length }));
      for (const listed of events) {
        const id = Number(listed.eventId);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        const names = participants(listed);
        if (names.length !== 2 || isDoubles(listed, names)) { stats.doubles_skipped++; continue; }
        const listedTournament = field(listed, "tournamentName", "tournament", "leagueName", "league", "competitionName", "parentName");
        if (isExcludedTournament(listedTournament)) { stats.excluded_tournaments++; continue; }
        const start = eventStart(listed);
        stats.date_events++;
        if (!isWithinFutureHorizon(start) || isLive(listed)) {
          stats.started_or_live_skipped++;
          continue;
        }
        eligible.push({ category_id: category.id, category_name: category.name, listed, names, start });
        stats.events_eligible++;
      }
    } catch (error) {
      stats.category_failures++;
      console.error(JSON.stringify({ event: "betfan_category_failed", category: category.name, error: error instanceof Error ? error.message : String(error) }));
      if (/HTTP (403|429)/.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  }
  const unique = new Map<number, any>();
  for (const row of eligible) if (!unique.has(Number(row.listed.eventId))) unique.set(Number(row.listed.eventId), row);
  return { events: [...unique.values()], stats };
}

async function fetchDetails(discovered: any[]) {
  const details: any[] = [];
  const stats = { requested: 0, fetched: 0, failed: 0, missing_event: 0, listing_fallback: 0, started_or_live_skipped: 0, excluded_tournaments: 0 };
  for (const [index, item] of discovered.entries()) {
    const eventId = Number(item.listed.eventId);
    stats.requested++;
    console.log(JSON.stringify({ event: "betfan_detail_progress", index: index + 1, total: discovered.length, event_id: eventId }));
    const names = Array.isArray(item.names) ? item.names.map((name: unknown) => String(name)) : [];
    const start = item.start instanceof Date ? item.start : eventStart(item.listed);
    const tournament = field(item.listed, "tournamentName", "tournament", "leagueName", "league", "competitionName", "parentName");
    const location = field(item.listed, "categoryName", "category_name");
    const pushListingFallback = () => {
      if (names.length !== 2 || isDoubles(item.listed, names) || !isWithinFutureHorizon(start) || isLive(item.listed)) {
        stats.started_or_live_skipped++;
        return;
      }
      details.push({
        eventId,
        categoryId: item.category_id,
        event: { eventName: field(item.listed, "eventName", "name") ?? names.join(" - "), games: [], listing_fallback: true },
        names,
        start,
        eventDate: start ? warsawDate(start) : null,
        tournament,
        location,
        listing_fallback: true,
      });
      stats.listing_fallback++;
    };
    try {
      const payload = await providerJson(`/api/v1/market/events/${eventId}`, `event_detail:${eventId}`);
      const event = payload?.data?.event;
      if (!event || typeof event !== "object") {
        stats.missing_event++;
        pushListingFallback();
        continue;
      }
      const detailedNames = participants(event).length ? participants(event) : names;
      const detailedTournament = field(event, "tournamentName", "tournament", "leagueName", "league", "competitionName", "parentName") ?? tournament;
      if (isExcludedTournament(detailedTournament)) { stats.excluded_tournaments++; continue; }
      if (isDoubles(event, detailedNames) || detailedNames.length !== 2) {
        stats.started_or_live_skipped++;
        continue;
      }
      const detailedStart = eventStart(event) ?? start;
      if (!isWithinFutureHorizon(detailedStart) || isLive(event) || isLive(item.listed)) {
        stats.started_or_live_skipped++;
        continue;
      }
      const eventDate = detailedStart ? warsawDate(detailedStart) : null;
      details.push({
        eventId, categoryId: item.category_id, event, names: detailedNames, start: detailedStart,
        eventDate, tournament: detailedTournament,
        location: field(event, "categoryName", "category_name") ?? location,
      });
      stats.fetched++;
    } catch (error) {
      stats.failed++;
      console.error(JSON.stringify({ event: "betfan_detail_failed", event_id: eventId, error: error instanceof Error ? error.message : String(error) }));
      // The listing already proves this is an eligible match; persist the event with an empty market set.
      pushListingFallback();
    }
  }
  return { details, stats };
}

async function databaseHealth(env: Env) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await connectProviderDatabase(client, env, "predyktor_betfan_ingest");
    const result = await client.query("SELECT current_database() AS database, now() AS server_time");
    return { connected: true, ...result.rows[0] };
  } finally { await client.end(); }
}

async function persistCatalog(env: Env, rows: any[]) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await connectProviderDatabase(client, env, "predyktor_betfan_ingest");
    const fixtures: BetfanSyncRow[] = rows.map((row) => ({
      eventId: row.eventId,
      categoryId: row.categoryId,
      categoryName: CATEGORIES.find((item) => item.id === Number(row.categoryId))?.name ?? null,
      names: row.names as [string, string],
      start: row.start,
      tournament: row.tournament ?? null,
      location: row.location ?? null,
      event: row.event ?? {},
    }));
    return await syncFixtures(client, fixtures, marketCatalogueOptionsFromEnv(env));
  } finally {
    await client.end();
  }
}

function authorized(request: Request, env: Env): boolean {
  return Boolean(env.SYNC_TOKEN) &&
    request.headers.get("authorization") === `Bearer ${env.SYNC_TOKEN}`;
}

export async function run(env: Env, write: boolean) {
  const discovered = await discoverCatalog();
  const detailed = await fetchDetails(discovered.events);
  const totals = {
    ...detailed.stats,
    events_discovered: discovered.events.length,
    categories: discovered.stats,
    database_write: write,
    source_of_truth: "tennis_event_*",
    prediction_tables_touched: false,
  };
  if (!write) return { ...totals, preview: detailed.details.map((row) => ({
    event_id: row.eventId, category_id: row.categoryId, event_name: row.event.eventName ?? row.names.join(" - "),
    event_date: row.eventDate, markets: Array.isArray(row.event.games) ? row.event.games.length : 0,
    outcomes: (row.event.games ?? []).reduce((n: number, game: any) => n + (game.outcomes?.length ?? 0), 0),
  })) };
  const saved = await persistCatalog(env, detailed.details);
  return { ...totals, saved };
}

async function probeFootball(_env: Env) {
  const raw = async (path: string) => {
    const r = await fetch(API + path, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36", Referer: "https://betfan.pl/" }, signal: AbortSignal.timeout(15000) });
    const t = await r.text(); let body: unknown = null; try { body = JSON.parse(t); } catch { /* nie JSON */ }
    return { status: r.status, length: t.length, start: clip(t, 300), body };
  };
  const out: Record<string, unknown> = {}; let tree: unknown = null;
  for (const path of ["/api/v1/market/categories", "/api/v1/market/categories/1", "/api/v1/market/categories/1/events", "/api/v1/market/sports", "/api/v1/market/categories/tree", "/api/v1/market/categories/396"]) {
    const r = await attempt(() => raw(path));
    if ("error" in r) { out[path] = r; continue; }
    const found = walk(r.body, 60); if (found.length > 3 && !tree) tree = r.body;
    out[path] = { status: r.status, length: r.length, start: r.start, found, events: collectEvents(r.body).slice(0, 3).map((e) => clip(eventPayloadWithoutMarkets(e), 500)) };
  }
  return out;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
    try {
      if (url.pathname === "/football/probe" && request.method === "GET") return json(await probeFootball(env));
    if (url.pathname === "/health") return json({ service: "predyktor-betfan-ingest", mode: env.PROVIDER_MODE, database: await databaseHealth(env) });
      if (url.pathname === "/discover") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const discovered = await discoverCatalog();
        if (discovered.stats.categories !== CATEGORIES.length || discovered.stats.category_failures > 0) {
          return json({ error: "incomplete_category_catalog", discovery: discovered.stats }, 503);
        }
        return json({
          service: "predyktor-betfan-ingest",
          mode: env.PROVIDER_MODE,
          events: discovered.events.map((row) => ({
            event_id: Number(row.listed.eventId),
            category_id: row.category_id,
            category_name: row.category_name,
            names: row.names,
            start: row.start ? row.start.toISOString() : null,
          })),
          discovery: discovered.stats,
        });
      }
      if (url.pathname === "/dry-run") {
        if (env.PROVIDER_MODE === "write") return json({ error: "diagnostics_disabled_in_production" }, 403);
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        return json({ service: "predyktor-betfan-ingest", mode: env.PROVIDER_MODE, write_enabled: false, ...(await run(env, false)) });
      }
      if (url.pathname === "/odds-sync") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
        if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") return json({ error: "writes_disabled" }, 503);
        const body = await request.json() as { events?: any[] };
        const events = body?.events;
        if (!Array.isArray(events) || events.length < 1 || events.length > 5) {
          return json({ error: "events must be an array containing 1 to 5 events" }, 400);
        }
        for (const event of events) {
          if (!event || !Number.isSafeInteger(Number(event.event_id)) || Number(event.event_id) <= 0 ||
              ![396, 399, 1238, 210].includes(Number(event.category_id)) ||
              !Array.isArray(event.names) || event.names.length !== 2 ||
              event.names.some((name: unknown) => typeof name !== "string" || !name.trim()) ||
              (event.start !== null && event.start !== undefined && Number.isNaN(Date.parse(String(event.start))))) {
            return json({ error: "invalid_event_reference", event_id: event?.event_id ?? null }, 400);
          }
        }
        const started = Date.now();
        const items = events.map((ref) => ({
          category_id: Number(ref.category_id),
          category_name: String(ref.category_name ?? ""),
          listed: { eventId: Number(ref.event_id) },
          names: ref.names.map((name: unknown) => String(name)),
          start: ref.start ? new Date(String(ref.start)) : null,
        }));
        const detailed = await fetchDetails(items);
        if (detailed.details.length !== events.length) {
          return json({ error: "incomplete_eligible_event_set", batch: { requested: events.length, detailed: detailed.details.length }, detail_fetch: detailed.stats }, 502);
        }
        const saved = await persistCatalog(env, detailed.details);
        return json({
          service: "predyktor-betfan-ingest",
          mode: "write",
          scope: "shared_provider_schema",
          source_of_truth: "betfan_catalog_*",
          batch: { requested: events.length, detailed: detailed.details.length },
          detail_fetch: detailed.stats,
          shared_persistence: saved,
          api_errors: detailed.stats.failed + detailed.stats.missing_event,
          prediction_tables_touched: false,
          elapsed_ms: Date.now() - started,
        });
      }
      return json({ error: "not_found", endpoints: ["/health", "/discover", "/dry-run", "/odds-sync"] }, 404);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({
        event: "betfan_request_failed",
        request_id: requestId,
        path: url.pathname,
        method: request.method,
        error: detail,
        stack: error instanceof Error ? error.stack : undefined,
      }));
      return json({ error: detail, request_id: requestId }, detail === "sync_lock_busy" ? 409 : 502);
    }
  },
};
