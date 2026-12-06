import { Client } from "pg";
import { syncSelectedPredictions } from "./predictions";
import { refreshMappedOutcomes } from "./outcomes";
import { selectUniqueCanonicalEventId } from "./mapping";
import { tryResolveCanonicalPlayer } from "../shared/player-identity";
import { resolveOrCreateCanonicalEvent } from "../shared/canonical-event-db";
// Shared market catalogue recognizes Polish winner labels even when Betfan appends its numeric game type.
import { classifyApprovedMarket, emptyMarketCatalogueSummary, filterApprovedMarkets, marketCatalogueOptionsForFixture, marketCatalogueOptionsFromEnv, mergeMarketCatalogueSummaries, summarizeMarketCatalogue } from "../shared/market-catalogue";

interface Env {
  HYPERDRIVE: { connectionString: string };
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
    await client.connect();
    const result = await client.query("SELECT current_database() AS database, now() AS server_time");
    return { connected: true, ...result.rows[0] };
  } finally { await client.end(); }
}

async function persistCatalog(env: Env, rows: any[]) {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  const marketOptions = marketCatalogueOptionsFromEnv(env);
  const stats = { events_saved: 0, markets_saved: 0, outcomes_saved: 0, current_odds_saved: 0, odds_history_rows: 0, started_prices_cleared: 0, canonical_events_matched: 0, canonical_events_unmatched: 0, canonical_events_ambiguous: 0, canonical_mapping_conflicts: 0, market_diagnostics: emptyMarketCatalogueSummary(marketOptions) };
  try {
    await client.connect();
    for (const row of rows) {
        console.log(JSON.stringify({ event: "betfan_catalog_event_persist_started", event_id: row.eventId, market_count: Array.isArray(row.event?.games) ? row.event.games.length : 0 }));
        await client.query("BEGIN");
        try {
          await client.query("SELECT pg_advisory_xact_lock(20261203, 1)");
          const event = row.event;
          const eventName = event.eventName ?? row.names.join(" - ");
          const tournament = row.tournament ?? row.location;
          const eventMarketOptions = marketCatalogueOptionsForFixture(marketOptions, event);
          const normalizedGames = (Array.isArray(event.games) ? event.games : []).map((game: any) => ({
            source: game,
            name: game.gameName,
            marketTypeName: game.gameType == null ? null : String(game.gameType),
            specifiers: { line: game.argument ?? null },
            outcomes: (Array.isArray(game.outcomes) ? game.outcomes : []).map((outcome: any) => ({
              source: outcome,
              name: outcome.outcomeName,
              odds: outcome.outcomeOdds,
            })),
          }));
          stats.market_diagnostics = mergeMarketCatalogueSummaries([
            stats.market_diagnostics,
            summarizeMarketCatalogue(normalizedGames, eventMarketOptions),
          ]);
          const approvedGames = filterApprovedMarkets(normalizedGames, eventMarketOptions) as Array<any>;
          const eventPayload = eventPayloadWithoutMarkets(event);
          await client.query(
            `INSERT INTO betfan_catalog_events
             (event_id,category_id,event_name,event_start,event_date,participants,team1,team2,tournament_name,location,raw_payload,first_seen_at,last_seen_at)
             VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::jsonb,now(),now())
             ON CONFLICT(event_id) DO UPDATE SET category_id=EXCLUDED.category_id,event_name=EXCLUDED.event_name,
             event_start=EXCLUDED.event_start,event_date=EXCLUDED.event_date,participants=EXCLUDED.participants,
             team1=EXCLUDED.team1,team2=EXCLUDED.team2,tournament_name=COALESCE(EXCLUDED.tournament_name,betfan_catalog_events.tournament_name),
             location=COALESCE(EXCLUDED.location,betfan_catalog_events.location),raw_payload=EXCLUDED.raw_payload,last_seen_at=now()`,
            [row.eventId,row.categoryId,eventName,row.start,row.eventDate,JSON.stringify(row.names),row.names[0],row.names[1],tournament,row.location,JSON.stringify(eventPayload)],
          );
          stats.events_saved++;
          await client.query("UPDATE betfan_catalog_markets SET approved_market_kind=NULL WHERE event_id=$1", [row.eventId]);
          await client.query("UPDATE betfan_catalog_outcomes SET approved_selection=false WHERE event_id=$1", [row.eventId]);
          for (const approved of approvedGames) {
            const selectedOutcomes = (Array.isArray(approved.outcomes) ? approved.outcomes : []).map((item: any) => item.source).filter(Boolean);
            const game = { ...approved.source, outcomes: selectedOutcomes };
            const gameId = Number(game.gameId);
            if (!Number.isSafeInteger(gameId) || gameId <= 0) continue;
            await client.query(
              `INSERT INTO betfan_catalog_markets(game_id,event_id,game_name,game_type,argument,market_status,approved_market_kind,raw_payload,updated_at)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,now())
               ON CONFLICT(game_id) DO UPDATE SET event_id=EXCLUDED.event_id,game_name=EXCLUDED.game_name,
               game_type=EXCLUDED.game_type,argument=EXCLUDED.argument,market_status=EXCLUDED.market_status,
               approved_market_kind=EXCLUDED.approved_market_kind,raw_payload=EXCLUDED.raw_payload,updated_at=now()`,
              [gameId,row.eventId,game.gameName ?? null,game.gameType == null ? null : String(game.gameType),
               game.argument == null ? null : String(game.argument),game.status == null ? null : String(game.status),
               classifyApprovedMarket(approved, eventMarketOptions),JSON.stringify(game)],
            );
            stats.markets_saved++;
            for (const outcome of selectedOutcomes) {
              const outcomeId = Number(outcome.outcomeId);
              if (!Number.isSafeInteger(outcomeId) || outcomeId <= 0) continue;
              const odds = normalizeOdds(outcome.outcomeOdds);
              await client.query(
                `INSERT INTO betfan_catalog_outcomes(outcome_id,event_id,game_id,approved_selection,outcome_name,outcome_status,odds,raw_payload,updated_at)
                 VALUES($1,$2,$3,true,$4,$5,$6,$7::jsonb,now())
                 ON CONFLICT(outcome_id) DO UPDATE SET event_id=EXCLUDED.event_id,game_id=EXCLUDED.game_id,
                 approved_selection=true,outcome_name=EXCLUDED.outcome_name,outcome_status=EXCLUDED.outcome_status,odds=EXCLUDED.odds,
                 raw_payload=EXCLUDED.raw_payload,updated_at=now()`,
                [outcomeId,row.eventId,gameId,String(outcome.outcomeName ?? ""),outcome.status == null ? null : String(outcome.status),odds,JSON.stringify(outcome)],
              );
              stats.outcomes_saved++;
              if (odds !== null) {
                const previousCurrent = await client.query(
                  "SELECT odds FROM betfan_catalog_odds_current WHERE outcome_id=$1",
                  [outcomeId],
                );
                const previousOdds = previousCurrent.rowCount && previousCurrent.rows[0].odds != null
                  ? Number(previousCurrent.rows[0].odds) : null;
                const recordHistory = shouldRecordOddsHistory(previousOdds, odds);
                await client.query(
                  `INSERT INTO betfan_catalog_odds_current(outcome_id,event_id,game_id,odds,observed_at,last_seen_at)
                   VALUES($1,$2,$3,$4,now(),now())
                   ON CONFLICT(outcome_id) DO UPDATE SET event_id=EXCLUDED.event_id,game_id=EXCLUDED.game_id,
                   odds=EXCLUDED.odds,
                   observed_at=CASE WHEN betfan_catalog_odds_current.odds IS DISTINCT FROM EXCLUDED.odds
                     THEN now() ELSE betfan_catalog_odds_current.observed_at END,
                   last_seen_at=now()`,
                  [outcomeId,row.eventId,gameId,odds],
                );
                if (recordHistory) {
                  await client.query(
                    "INSERT INTO betfan_catalog_odds_history(outcome_id,event_id,game_id,odds,observed_at) SELECT $1,$2,$3,$4,now() WHERE NOT EXISTS (SELECT 1 FROM betfan_catalog_odds_history WHERE outcome_id=$1)",
                    [outcomeId,row.eventId,gameId,odds],
                  );
                  stats.odds_history_rows++;
                }
                stats.current_odds_saved++;
              } else {
                await client.query("DELETE FROM betfan_catalog_odds_current WHERE outcome_id=$1", [outcomeId]);
              }
            }
          }

          // Link BETFAN to the shared canonical event registry. This provider is
          // lookup-only: it may reuse an existing event (including safe one-player
          // inference), but must never create a new canonical event or player.
          const names = Array.isArray(row.names) ? row.names.map((name: unknown) => String(name ?? "").trim()) : [];
          if (names.length === 2 && row.start instanceof Date && !Number.isNaN(row.start.getTime())) {
            try {
              const playerA = await tryResolveCanonicalPlayer(client, {
                name: names[0], provider: "betfan", createIfMissing: false,
                sourceContext: { betfan_event_id: String(row.eventId), category_id: row.categoryId },
              });
              const playerB = await tryResolveCanonicalPlayer(client, {
                name: names[1], provider: "betfan", createIfMissing: false,
                sourceContext: { betfan_event_id: String(row.eventId), category_id: row.categoryId },
              });
              if (!playerA && !playerB) {
                stats.canonical_events_unmatched++;
              } else if (playerA && playerB && playerA === playerB) {
                stats.canonical_events_unmatched++;
              } else {
                const categoryLabel = CATEGORIES.find((item) => item.id === Number(row.categoryId))?.name ?? null;
                const resolved = await resolveOrCreateCanonicalEvent(client, {
                  provider: "betfan",
                  providerEventId: String(row.eventId),
                  playerIds: [playerA, playerB],
                  playerNames: [names[0] ?? null, names[1] ?? null],
                  scheduledAt: row.start,
                  tournamentName: row.tournament ?? row.location ?? null,
                  competitionLabel: categoryLabel,
                  sourcePayload: {
                    event_name: row.event?.eventName ?? names.join(" - "),
                    category_id: row.categoryId,
                  },
                  allowCreate: false,
                });
                const linked = await client.query(
                  `INSERT INTO tennis_event_provider_ids
                   (event_id,provider,provider_event_id,provider_category_id,mapping_method,confidence,is_verified,raw_payload,first_seen_at,last_seen_at)
                   VALUES($1,'betfan',$2,$3,$4,0.900,FALSE,$5::jsonb,now(),now())
                   ON CONFLICT(provider,provider_event_id) DO UPDATE
                     SET last_seen_at=now()
                     WHERE tennis_event_provider_ids.event_id=EXCLUDED.event_id
                   RETURNING event_id`,
                  [resolved.eventId, String(row.eventId), String(row.categoryId), resolved.method,
                    JSON.stringify({ event_name: row.event?.eventName ?? names.join(" - "), tournament: row.tournament ?? row.location ?? null })],
                );
                if (linked.rowCount === 1) stats.canonical_events_matched++;
                else stats.canonical_mapping_conflicts++;
              }
            } catch (identityError) {
              const message = identityError instanceof Error ? identityError.message : String(identityError);
              if (message.includes("canonical_event_ambiguous")) stats.canonical_events_ambiguous++;
              else if (message.includes("provider_event_identity_conflict")) stats.canonical_mapping_conflicts++;
              else stats.canonical_events_unmatched++;
              console.log(JSON.stringify({
                event: "betfan_canonical_event_unmatched",
                betfan_event_id: String(row.eventId),
                reason: message,
              }));
            }
          } else {
            stats.canonical_events_unmatched++;
          }
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
    }
    return stats;
  } finally { await client.end(); }
}

function authorized(request: Request, env: Env): boolean {
  return Boolean(env.SYNC_TOKEN) &&
    request.headers.get("authorization") === `Bearer ${env.SYNC_TOKEN}`;
}

async function syncBatch(env: Env, refs: any[]) {
  const started = Date.now();
  const items = refs.map((ref) => ({
    category_id: Number(ref.category_id),
    category_name: String(ref.category_name ?? ""),
    listed: { eventId: Number(ref.event_id) },
    names: ref.names.map((name: unknown) => String(name)),
    start: ref.start ? new Date(String(ref.start)) : null,
  }));
  console.log(JSON.stringify({ event: "betfan_sync_batch_started", requested: refs.length, event_ids: items.map((item) => Number(item.listed.eventId)) }));
  const detailed = await fetchDetails(items);
  const providerEvents = detailed.details.map((row) => ({
    eventId: row.eventId, categoryId: row.categoryId, event: row.event, names: row.names, start: row.start,
  }));
  console.log(JSON.stringify({ event: "betfan_sync_details_completed", requested: refs.length, fetched: detailed.stats.fetched, failed: detailed.stats.failed, missing_event: detailed.stats.missing_event, event_ids: detailed.details.map((row) => row.eventId) }));

  const db = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  let predictionMapping;
  try {
    await db.connect();
    console.log(JSON.stringify({ event: "betfan_prediction_mapping_started", event_ids: providerEvents.map((row) => row.eventId) }));
    predictionMapping = await syncSelectedPredictions(db, providerEvents, true);
    console.log(JSON.stringify({ event: "betfan_prediction_mapping_completed", ...predictionMapping }));
  } finally {
    await db.end();
  }

  console.log(JSON.stringify({ event: "betfan_catalog_persistence_started", event_ids: detailed.details.map((row) => row.eventId) }));
  const saved = await persistCatalog(env, detailed.details);
  console.log(JSON.stringify({ event: "betfan_catalog_persistence_completed", ...saved }));
  return {
    provider: "betfan",
    batch: { requested: refs.length, detailed: detailed.details.length },
    detail_fetch: detailed.stats,
    prediction_mapping: predictionMapping,
    catalog_persistence: saved,
    elapsed_ms: Date.now() - started,
  };
}

export async function run(env: Env, write: boolean) {
  const discovered = await discoverCatalog();
  const detailed = await fetchDetails(discovered.events);
  const providerEvents = detailed.details.map((row) => ({
    eventId: row.eventId, categoryId: row.categoryId, event: row.event, names: row.names, start: row.start,
  }));
  const db = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await db.connect();
    let predictionMapping;
    let mappedOutcomesRefresh;
    predictionMapping = await syncSelectedPredictions(db, providerEvents, write);
    mappedOutcomesRefresh = await refreshMappedOutcomes(db, providerJson, write);
    const totals = {
      ...detailed.stats,
      events_discovered: discovered.events.length,
      categories: discovered.stats,
      database_write: write,
      prediction_mapping: predictionMapping,
      mapped_outcomes_refresh: mappedOutcomesRefresh,
    };
    if (!write) return { ...totals, preview: detailed.details.map((row) => ({
      event_id: row.eventId, category_id: row.categoryId, event_name: row.event.eventName ?? row.names.join(" - "),
      event_date: row.eventDate, markets: Array.isArray(row.event.games) ? row.event.games.length : 0,
      outcomes: (row.event.games ?? []).reduce((n: number, game: any) => n + (game.outcomes?.length ?? 0), 0),
    })) };
    const saved = await persistCatalog(env, detailed.details);
    return { ...totals, saved };
  } finally { await db.end(); }
}

export default {
  async scheduled(): Promise<void> {
    // Deliberately idle: the central GitHub pipeline is the only scheduler.
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
    try {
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
          scope: "bookmaker_odds_only",
          batch: { requested: events.length, detailed: detailed.details.length },
          detail_fetch: detailed.stats,
          catalog_persistence: saved,
          api_errors: detailed.stats.failed + detailed.stats.missing_event,
          prediction_mapping: "not_run",
          prediction_tables_touched: false,
          elapsed_ms: Date.now() - started,
        });
      }
      if (url.pathname === "/sync") {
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
        return json({ service: "predyktor-betfan-ingest", mode: "write", ...(await syncBatch(env, events)) });
      }
      if (url.pathname === "/postprocess") {
        if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
        if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
        if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") return json({ error: "writes_disabled" }, 503);
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? "50");
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
          return json({ error: "offset must be non-negative and limit must be from 1 to 50" }, 400);
        }
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        try {
          await client.connect();
          const result = await refreshMappedOutcomes(client, providerJson, true, limit, offset);
          return json({ service: "predyktor-betfan-ingest", mode: "write", ...result });
        } finally {
          await client.end();
        }
      }
      return json({ error: "not_found", endpoints: ["/health", "/discover", "/dry-run", "/odds-sync", "/sync", "/postprocess"] }, 404);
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
