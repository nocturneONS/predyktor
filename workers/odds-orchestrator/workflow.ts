import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { providerFailureMessage } from "./result-contract";
import { collectFootball, type FootballSummary } from "./football";

type ProviderName = "betfan" | "efortuna" | "lvbet" | "superbet" | "sts" | "betclic";

interface Env {
  BETFAN_WORKER_URL: string;
  EFORTUNA_WORKER_URL: string;
  LVBET_WORKER_URL: string;
  SUPERBET_WORKER_URL: string;
  SUPERBET_ENABLED?: string;
  FOOTBALL_PROVIDERS?: string;
  NBA_PROVIDERS?: string;
  NHL_PROVIDERS?: string;
  CS2_PROVIDERS?: string;
  NFL_PROVIDERS?: string;
  EUROLEAGUE_PROVIDERS?: string;
  F1_PROVIDERS?: string;
  BETFAN_SYNC_TOKEN: string;
  EFORTUNA_SYNC_TOKEN: string;
  LVBET_SYNC_TOKEN: string;
  SUPERBET_SYNC_TOKEN: string;
  STS_WORKER_URL: string;
  STS_SYNC_TOKEN: string;
  BETCLIC_WORKER_URL: string;
  BETCLIC_SYNC_TOKEN?: string;
}

type ProviderSummary = {
  provider: ProviderName;
  discovered: number | null;
  batches_attempted: number;
  batches_succeeded: number;
  postprocess_batches?: number;
  errors: string[];
  diagnostics?: Record<string, number | null>;
  skipped?: string;
};

export async function readJson(url: string, timeoutMs = 120_000, token?: string): Promise<any> {
  const response = await fetch(url, {
    headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.text();
  let payload: any;
  try { payload = JSON.parse(body); } catch { throw new Error(`Invalid JSON from ${url}: ${body.slice(0, 300)}`); }
  if (!response.ok || payload?.error) {
    throw new Error(`HTTP ${response.status} from ${url}: ${body.slice(0, 500)}`);
  }
  return payload;
}

export async function writeJson(url: string, token: string, payload?: unknown, timeoutMs = 360_000): Promise<any> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.text();
  let result: any;
  try { result = JSON.parse(body); } catch { throw new Error(`Invalid JSON from ${url}: ${body.slice(0, 300)}`); }
  if (!response.ok || result?.error) throw new Error(`HTTP ${response.status} from ${url}: ${body.slice(0, 500)}`);
  return result;
}

async function writeJsonWithLockRetry(url: string, token: string, payload?: unknown, timeoutMs = 360_000): Promise<any> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await writeJson(url, token, payload, timeoutMs);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const lockBusy = message.includes("HTTP 409") && message.includes("sync_lock_busy");
      if (!lockBusy || attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
    }
  }
  throw new Error("sync_lock_retry_exhausted");
}

function compactResult(provider: ProviderName, payload: any): any {
  if (provider === "betclic") return {
    processed_matches: Number(payload.events_saved ?? 0),
    saved_matches: Number(payload.events_saved ?? 0),
    markets_saved: Number(payload.markets_saved ?? 0),
    outcomes_saved: Number(payload.outcomes_saved ?? 0),
    odds_changed: Number(payload.odds_changed ?? 0),
    api_errors: Number(payload.market_fetch_errors ?? 0),
    write_errors: 0,
    market_diagnostics: payload.market_diagnostics,
  };
  if (provider === "betfan") {
    const persistence = payload.shared_persistence ?? payload.catalog_persistence ?? {};
    const canonicalEventsUnmatched = Number(persistence.canonical_events_unmatched ?? 0);
    const canonicalEventsAmbiguous = Number(persistence.canonical_events_ambiguous ?? 0);
    const canonicalMappingConflicts = Number(persistence.canonical_mapping_conflicts ?? 0);
    return {
      processed_matches: Number(payload.batch?.detailed ?? 0),
      saved_matches: Number(persistence.events_saved ?? 0),
      markets_saved: Number(persistence.markets_saved ?? 0),
      outcomes_saved: Number(persistence.outcomes_saved ?? 0),
      odds_changed: Number(persistence.odds_history_rows ?? 0),
      api_errors: Number(payload.detail_fetch?.failed ?? 0) + Number(payload.detail_fetch?.missing_event ?? 0),
      write_errors: 0,
      canonical_events_unmatched: canonicalEventsUnmatched,
      canonical_events_ambiguous: canonicalEventsAmbiguous,
      canonical_mapping_conflicts: canonicalMappingConflicts,
      canonical_event_skips: canonicalEventsUnmatched + canonicalEventsAmbiguous,
      market_diagnostics: persistence.market_diagnostics,
      excluded_tournaments: Number(payload.detail_fetch?.excluded_tournaments ?? 0),
      elapsed_ms: payload.elapsed_ms,
    };
  }
  if (provider === "sts") return {
    processed_matches: Number(payload.events_saved ?? 0),
    saved_matches: Number(payload.events_saved ?? 0),
    markets_saved: Number(payload.markets_saved ?? 0),
    outcomes_saved: Number(payload.outcomes_saved ?? 0),
    odds_changed: Number(payload.odds_changed ?? 0),
    // STS reports requested IDs without usable detail as api_errors; keep this
    // visible as a non-fatal detail-fetch skip, not a failed write/API batch.
    api_errors: 0,
    detail_fetch_unavailable: Number(payload.api_errors ?? 0),
    write_errors: 0,
    market_diagnostics: payload.market_diagnostics,
  };
  const persistence = payload.persistence ?? {};
  return {
    processed_matches: Number(payload.batch?.selected_for_sync ?? payload.batch?.selected ?? payload.batch?.detailed ?? 0),
    saved_matches: Number(persistence.events_saved ?? persistence.fixtures_saved ?? 0),
    markets_saved: Number(persistence.markets_saved ?? 0),
    outcomes_saved: Number(persistence.outcomes_saved ?? 0),
    odds_changed: Number(persistence.odds_changed ?? 0),
    api_errors: Number(payload.market_fetch?.failed ?? payload.market_fetch_errors ?? payload.api_errors ?? Math.max(0, Number(payload.market_fetch?.requested ?? payload.market_fetch?.fixtures_requested ?? 0) - Number(payload.market_fetch?.fetched ?? payload.market_fetch?.fixtures_succeeded ?? 0))),
    write_errors: Number(payload.write_errors ?? 0),
    market_diagnostics: payload.market_diagnostics,
    elapsed_ms: payload.elapsed_ms,
    errors: payload.errors,
  };
}

function tourCategoryCounts(events: any[]): Record<string, number> {
  const counts = { eligible_atp: 0, eligible_wta: 0, eligible_wta125: 0, eligible_challenger: 0 };
  for (const event of events ?? []) {
    const raw = [
      event?.category_name, event?.categoryName, event?.categorySeoName, event?.category,
      event?.tour, event?.competition_name, event?.competitionName, event?.competition,
      event?.tournament_name, event?.tournamentName,
    ].filter(Boolean).join(" ").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (/\bwta[\s_-]*125[\s_-]*x?\b/.test(raw)) counts.eligible_wta125++;
    else if (/challenger/.test(raw)) counts.eligible_challenger++;
    else if (/(^|\s)wta(\s|$)/.test(raw)) counts.eligible_wta++;
    else if (/(^|\s)atp(\s|$)/.test(raw)) counts.eligible_atp++;
  }
  return counts;
}

function addDiscoveryDiagnostics(summary: ProviderSummary, events: any[], extra: Record<string, number | null> = {}): void {
  const counts = tourCategoryCounts(events);
  const diagnostics = summary.diagnostics ?? {};
  diagnostics.events_discovered = (diagnostics.events_discovered ?? 0) + events.length;
  for (const [key, value] of Object.entries(counts)) diagnostics[key] = (diagnostics[key] ?? 0) + value;
  for (const [key, value] of Object.entries(extra)) {
    if (value !== null) diagnostics[key] = (diagnostics[key] ?? 0) + value;
  }
  summary.diagnostics = diagnostics;
}

function addCategoryMapDiagnostics(summary: ProviderSummary, categories: Record<string, any> | undefined): void {
  const diagnostics = summary.diagnostics ?? {};
  for (const [category, stats] of Object.entries(categories ?? {})) {
    const count = Number((stats as any)?.fixtures_eligible ?? (stats as any)?.events_eligible ?? 0);
    const normalized = category.toLowerCase().replace(/[^a-z0-9]/g, "");
    const key = normalized.includes("wta125") ? "eligible_wta125"
      : normalized.includes("challenger") ? "eligible_challenger"
        : normalized === "wta" ? "eligible_wta"
          : normalized === "atp" ? "eligible_atp" : null;
    if (key) diagnostics[key] = (diagnostics[key] ?? 0) + count;
  }
  summary.diagnostics = diagnostics;
}

function addBatchDiagnostics(summary: ProviderSummary, result: any): void {
  const diagnostics = summary.diagnostics ?? {};
  for (const key of ["processed_matches", "saved_matches", "markets_saved", "outcomes_saved", "odds_changed", "api_errors", "write_errors", "excluded_tournaments", "skipped_no_valid_match_details", "canonical_events_unmatched", "canonical_events_ambiguous", "canonical_mapping_conflicts", "canonical_event_skips", "detail_fetch_unavailable"] as const) {
    diagnostics[key] = (diagnostics[key] ?? 0) + Number(result?.[key] ?? 0);
  }
  const market = result?.market_diagnostics;
  if (market) {
    for (const key of ["received", "approved", "rejected", "unrecognized", "outcomes_received", "outcomes_approved", "outcomes_rejected", "invalid_correct_score_outcomes"]) {
      diagnostics["market_" + key] = (diagnostics["market_" + key] ?? 0) + Number(market[key] ?? 0);
    }
    for (const kind of ["match_winner", "total_sets", "correct_score", "total_games", "set_handicap"]) {
      const row = market.by_kind?.[kind];
      if (!row) continue;
      for (const key of ["received", "approved", "rejected", "outcomes_received", "outcomes_approved", "outcomes_rejected"]) {
        const name = "market_" + kind + "_" + key;
        diagnostics[name] = (diagnostics[name] ?? 0) + Number(row[key] ?? 0);
      }
    }
    for (const [reason, count] of Object.entries(market.rejected_by_reason ?? {})) {
      const name = "market_rejected_" + reason;
      diagnostics[name] = (diagnostics[name] ?? 0) + Number(count ?? 0);
    }
    diagnostics.total_games_min_odds = Number(market.total_games_odds_band?.min ?? diagnostics.total_games_min_odds ?? 1.5);
    diagnostics.total_games_max_odds = Number(market.total_games_odds_band?.max ?? diagnostics.total_games_max_odds ?? 2.5);
  }
  summary.diagnostics = diagnostics;
}

export class OddsAggregationWorkflow extends WorkflowEntrypoint<Env, { source?: string; provider: ProviderName }> {
  async run(event: WorkflowEvent<{ source?: string; provider: ProviderName }>, step: WorkflowStep) {
    const provider = event.payload?.provider;
    if (!provider || !["betclic", "betfan", "efortuna", "lvbet", "superbet", "sts"].includes(provider)) {
      throw new Error("A valid provider is required for an isolated ingestion workflow");
    }
    const results: ProviderSummary[] = [];
    let football: FootballSummary | null = null;
    let nba: FootballSummary | null = null;
    let nhl: FootballSummary | null = null;
    let cs2: FootballSummary | null = null;
    let nfl: FootballSummary | null = null;
    let euroleague: FootballSummary | null = null;
    let f1: FootballSummary | null = null;

    if (event.payload?.provider === "betclic") {
      // Read the source catalogue in resumable 50-page windows, then sync bounded event batches.
      const betclic: ProviderSummary = { provider: "betclic", discovered: 0, batches_attempted: 0, batches_succeeded: 0, errors: [] };
      const token = this.env.BETCLIC_SYNC_TOKEN;
      if (!token) {
        betclic.errors.push("BETCLIC_SYNC_TOKEN is not configured");
      } else try {
        let pageOffset = 0;
        let totalRawMatches = 0;
        let totalPages = 0;
        let totalEligible = 0;
        let sourceTotal: number | null = null;
        while (true) {
          const discovery = await step.do("betclic-discovery-" + pageOffset, {
            retries: { limit: 2, delay: "20 seconds", backoff: "exponential" },
            timeout: "3 minutes",
          }, async () => {
            const url = new URL("/discover?horizon_hours=168&page_offset=" + pageOffset, this.env.BETCLIC_WORKER_URL).toString();
            const payload = await readJson(url);
            if (!Array.isArray(payload.events) || !Number.isFinite(payload.eligible_singles)
                || typeof payload.has_more !== "boolean" || !Number.isFinite(payload.next_offset)) {
              throw new Error("Betclic paginated discovery payload is incomplete");
            }
            return {
              events: payload.events,
              eligible_singles: Number(payload.eligible_singles),
              raw_match_count: Number(payload.raw_match_count ?? 0),
              source_total: Number.isFinite(payload.source_total) ? Number(payload.source_total) : null,
              pages: Number(payload.pages ?? 0),
              has_more: payload.has_more,
              next_offset: Number(payload.next_offset),
            };
          });
          totalRawMatches += discovery.raw_match_count;
          totalPages += discovery.pages;
          totalEligible += discovery.events.length;
          addDiscoveryDiagnostics(betclic, discovery.events, {
            raw_match_count: discovery.raw_match_count,
            pages: discovery.pages,
          });
          if (discovery.source_total !== null) sourceTotal = discovery.source_total;

          for (let offset = 0; offset < discovery.events.length; offset += 5) {
            const eventIds = discovery.events.slice(offset, offset + 5).map((item: any) => String(item.event_id));
            betclic.batches_attempted++;
            try {
              const result = await step.do("betclic-sync-" + pageOffset + "-" + offset, {
                retries: { limit: 0, delay: "1 second" },
                timeout: "7 minutes",
              }, async () => {
                const payload = await writeJsonWithLockRetry(
                  new URL("/sync", this.env.BETCLIC_WORKER_URL).toString(),
                  token,
                  { event_ids: eventIds },
                );
                if (payload.error || payload.skipped || payload.prediction_tables_touched !== false) {
                  throw new Error("Betclic batch was skipped, rejected, or touched prediction tables");
                }
                return compactResult("betclic", payload);
              });
              addBatchDiagnostics(betclic, result);
              betclic.batches_succeeded++;
              console.log(JSON.stringify({ event: "odds_batch_completed", provider: "betclic", page_offset: pageOffset, offset, result }));
            } catch (error) {
              betclic.errors.push("batch page_offset " + pageOffset + " offset " + offset + ": " + (error instanceof Error ? error.message : String(error)));
            }
          }

          if (!discovery.has_more) break;
          if (discovery.next_offset <= pageOffset) {
            throw new Error("Betclic discovery continuation did not advance its page offset");
          }
          pageOffset = discovery.next_offset;
        }
        betclic.discovered = totalEligible;
        betclic.diagnostics = {
          ...(betclic.diagnostics ?? {}),
          pages: totalPages,
          source_total: sourceTotal,
          raw_match_count: totalRawMatches,
          eligible_singles: totalEligible,
        };
        if (totalRawMatches > 0 && totalEligible === 0) {
          console.warn(JSON.stringify({ event: "betclic_zero_eligible_fixtures", raw_match_count: totalRawMatches, source_total: sourceTotal, pages: totalPages }));
        }
      } catch (error) {
        betclic.errors.push("discovery: " + (error instanceof Error ? error.message : String(error)));
      }
      results.push(betclic);
    }


    if (event.payload?.provider === "betfan") {
    // BETFAN: odds-only catalogue discovery and persistence; never touch prediction mappings.
    const betfan: ProviderSummary = { provider: "betfan", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
    try {
      const discovery = await step.do("betfan-discovery", {
        retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
        timeout: "3 minutes",
      }, async () => {
        const payload = await readJson(new URL("/discover", this.env.BETFAN_WORKER_URL).toString());
        if (!Array.isArray(payload.events) || payload.discovery?.category_failures > 0) throw new Error("BETFAN discovery was incomplete");
        return { events: payload.events, stats: payload.discovery };
      });
      betfan.discovered = discovery.events.length;
      addDiscoveryDiagnostics(betfan, discovery.events, {
        listed_events: Number(discovery.stats?.listed_events ?? 0),
        category_failures: Number(discovery.stats?.category_failures ?? 0),
      excluded_tournaments: Number(discovery.stats?.excluded_tournaments ?? 0),
      });
      // Keep each sequential BETFAN detail-fetch batch below the provider Worker request budget.
      // Five events can exceed the 6-minute worker-to-worker fetch timeout when upstream retries fire.
      const betfanBatchSize = 3;
      for (let offset = 0; offset < discovery.events.length; offset += betfanBatchSize) {
        const batch = discovery.events.slice(offset, offset + betfanBatchSize);
        betfan.batches_attempted++;
        try {
          const result = await step.do(`betfan-sync-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "8 minutes" }, async () => {
            const payload = await writeJsonWithLockRetry(
              new URL("/odds-sync", this.env.BETFAN_WORKER_URL).toString(),
              this.env.BETFAN_SYNC_TOKEN,
              { events: batch },
              420_000,
            );
            const requested = Number(payload.batch?.requested ?? batch.length);
            const detailed = Number(payload.batch?.detailed ?? 0);
            const legitimatelySkipped = Number(payload.detail_fetch?.started_or_live_skipped ?? 0)
              + Number(payload.detail_fetch?.excluded_tournaments ?? 0);
            const persistence = payload.shared_persistence ?? payload.catalog_persistence ?? {};
            const persisted = Number(persistence.events_saved ?? 0);
            const canonicalEventsUnmatched = Number(persistence.canonical_events_unmatched ?? 0);
            const canonicalEventsAmbiguous = Number(persistence.canonical_events_ambiguous ?? 0);
            const canonicalMappingConflicts = Number(persistence.canonical_mapping_conflicts ?? 0);
            const canonicalSkips = canonicalEventsUnmatched + canonicalEventsAmbiguous;
            const skippedRows = Array.isArray(persistence.skipped) ? persistence.skipped.length : canonicalSkips + canonicalMappingConflicts;
            if (payload.skipped || payload.prediction_tables_touched !== false
                || requested !== batch.length
                || detailed + legitimatelySkipped !== requested
                || persisted + canonicalSkips + canonicalMappingConflicts !== detailed
                || skippedRows !== canonicalSkips + canonicalMappingConflicts
                || canonicalMappingConflicts > 0) {
              throw new Error(
                "BETFAN odds-only batch was incomplete: " +
                JSON.stringify({
                  requested, detailed, legitimatelySkipped, persisted,
                  canonicalEventsUnmatched, canonicalEventsAmbiguous, canonicalMappingConflicts, skippedRows,
                }),
              );
            }
            return compactResult("betfan", payload);
          });
          addBatchDiagnostics(betfan, result);
          betfan.batches_succeeded++;
          console.log(JSON.stringify({ event: "odds_batch_completed", provider: "betfan", offset, result }));
        } catch (error) {
          betfan.errors.push(`batch offset ${offset}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      betfan.errors.push(`discovery: ${error instanceof Error ? error.message : String(error)}`);
    }
    results.push(betfan);
    }


    if (event.payload?.provider === "efortuna") {
    // eFortuna: follow provider-advertised time filters, enforce the seven-day horizon, then sync in batches of five.
    const efortuna: ProviderSummary = { provider: "efortuna", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
    try {
      const fixtures = await step.do("efortuna-discovery", {
        retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
        timeout: "8 minutes",
      }, async () => {
        const byId = new Map<string, any>();
        const discovery = { catalogues: 0, fixturesSeen: 0, categories: {} as Record<string, { fixtures_eligible: number }> };
        let offset = 0;
        let pages = 0;
        while (true) {
          const url = new URL(`/discover?time_filters=today,tomorrow&offset=${offset}&limit=10`, this.env.EFORTUNA_WORKER_URL).toString();
          const payload = await readJson(url, 480_000);
          if (!Array.isArray(payload.fixtures) || !Number.isFinite(payload.fixtures_discovered) || !payload.pagination) {
            throw new Error("eFortuna paginated discovery payload is incomplete");
          }
          for (const fixture of payload.fixtures) byId.set(String(fixture.id), fixture);
          discovery.catalogues += Number(payload.discovery?.catalogues ?? 0);
          discovery.fixturesSeen += Number(payload.discovery?.fixturesSeen ?? 0);
          for (const [category, stats] of Object.entries(payload.discovery?.categories ?? {})) {
            const target = discovery.categories[category] ??= { fixtures_eligible: 0 };
            target.fixtures_eligible += Number((stats as any)?.fixtures_eligible ?? 0);
          }
          if (payload.pagination.has_more !== true) break;
          const nextOffset = Number(payload.pagination.next_offset);
          if (!Number.isInteger(nextOffset) || nextOffset <= offset || pages >= 100) {
            throw new Error("eFortuna discovery pagination did not advance or exceeded the page safety limit");
          }
          offset = nextOffset;
          pages++;
        }
        return { fixtures: [...byId.values()], discovery };
      });
      efortuna.discovered = fixtures.fixtures.length;
      addDiscoveryDiagnostics(efortuna, [], {
        events_discovered: fixtures.fixtures.length,
        raw_fixtures: Number(fixtures.discovery?.fixturesSeen ?? 0),
        discovery_filters: Number(fixtures.discovery?.catalogues ?? 0),
      });
      addCategoryMapDiagnostics(efortuna, fixtures.discovery?.categories);
      for (let offset = 0; offset < fixtures.fixtures.length; offset += 5) {
        const batch = fixtures.fixtures.slice(offset, offset + 5);
        efortuna.batches_attempted++;
        try {
          const result = await step.do(`efortuna-sync-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "7 minutes" }, async () => {
            const payload = await writeJsonWithLockRetry(new URL("/sync", this.env.EFORTUNA_WORKER_URL).toString(), this.env.EFORTUNA_SYNC_TOKEN, { fixtures: batch });
            if (Array.isArray(payload.errors) && payload.errors.length > 0) throw new Error("eFortuna batch reported fixture errors: " + JSON.stringify(payload.errors.slice(0, 5)));
            return compactResult("efortuna", payload);
          });
          addBatchDiagnostics(efortuna, result);
          efortuna.batches_succeeded++;
          console.log(JSON.stringify({ event: "odds_batch_completed", provider: "efortuna", offset, result }));
        } catch (error) {
          efortuna.errors.push(`batch offset ${offset}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      efortuna.errors.push(`discovery: ${error instanceof Error ? error.message : String(error)}`);
    }
    results.push(efortuna);
    }


    if (event.payload?.provider === "lvbet") {
    // LVBet re-discovers within the same seven-day horizon and selects its own bounded slice by offset/limit.
    const lvbet: ProviderSummary = { provider: "lvbet", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
    try {
      const discovery = await step.do("lvbet-discovery", {
        retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
        timeout: "3 minutes",
      }, async () => {
        const payload = await readJson(new URL("/discover?horizon_hours=168", this.env.LVBET_WORKER_URL).toString());
        if (!Number.isFinite(payload.eligible_singles)) throw new Error("LVBet discovery payload is incomplete");
        return {
          eligible_singles: Number(payload.eligible_singles),
          fixtures: Array.isArray(payload.fixtures) ? payload.fixtures : [],
          raw_matches: Number(payload.raw_matches ?? 0),
          rejected_or_not_upcoming: Number(payload.rejected_or_not_upcoming ?? 0),
        };
      });
      lvbet.discovered = discovery.eligible_singles;
      addDiscoveryDiagnostics(lvbet, discovery.fixtures, {
        raw_matches: discovery.raw_matches,
        rejected_or_not_upcoming: discovery.rejected_or_not_upcoming,
      });
      for (let offset = 0; offset < discovery.eligible_singles; offset += 10) {
        lvbet.batches_attempted++;
        try {
          const result = await step.do(`lvbet-sync-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "7 minutes" }, async () => {
            const url = new URL("/sync?horizon_hours=168&offset=" + offset + "&limit=10", this.env.LVBET_WORKER_URL).toString();
            const payload = await writeJsonWithLockRetry(url, this.env.LVBET_SYNC_TOKEN);
            if (payload.skipped) throw new Error("LVBet batch skipped: " + String(payload.skipped));
            return compactResult("lvbet", payload);
          });
          addBatchDiagnostics(lvbet, result);
          lvbet.batches_succeeded++;
          console.log(JSON.stringify({ event: "odds_batch_completed", provider: "lvbet", offset, result }));
        } catch (error) {
          lvbet.errors.push(`batch offset ${offset}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      lvbet.errors.push(`discovery: ${error instanceof Error ? error.message : String(error)}`);
    }
    results.push(lvbet);
    }



    if (event.payload?.provider === "superbet") {
    // Superbet is feature-flagged; discovery and detail revalidation both enforce the seven-day horizon.
    if (this.env.SUPERBET_ENABLED === "true") {
    // ATP, WTA, WTA 125 and Challenger prematch singles, including qualifying; never ITF or live.
    const superbet: ProviderSummary = { provider: "superbet", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
    try {
      const discovery = await step.do("superbet-discovery", {
        retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
        timeout: "3 minutes",
      }, async () => {
        const payload = await readJson(new URL("/discover?horizon_hours=168", this.env.SUPERBET_WORKER_URL).toString());
        if (!Array.isArray(payload.events) || !Number.isFinite(payload.eligible_singles)) {
          throw new Error("Superbet discovery payload is incomplete");
        }
        return { events: payload.events, eligible_singles: Number(payload.eligible_singles) };
      });
      superbet.discovered = discovery.events.length;
      addDiscoveryDiagnostics(superbet, discovery.events);
      for (let offset = 0; offset < discovery.events.length; offset += 3) {
        const batch = discovery.events.slice(offset, offset + 3);
        superbet.batches_attempted++;
        try {
          const result = await step.do("superbet-sync-" + offset, {
            retries: { limit: 0, delay: "1 second" },
            timeout: "7 minutes",
          }, async () => {
            const payload = await writeJsonWithLockRetry(
              new URL("/sync", this.env.SUPERBET_WORKER_URL).toString(),
              this.env.SUPERBET_SYNC_TOKEN,
              { events: batch },
            );
            if (payload.skipped || (Array.isArray(payload.errors) && payload.errors.length > 0)) {
              throw new Error("Superbet batch did not complete successfully: " + JSON.stringify(payload.errors?.slice?.(0, 5) ?? payload.error ?? "skipped"));
            }
            return compactResult("superbet", payload);
          });
          addBatchDiagnostics(superbet, result);
          superbet.batches_succeeded++;
          console.log(JSON.stringify({ event: "odds_batch_completed", provider: "superbet", offset, result }));
        } catch (error) {
          superbet.errors.push("batch offset " + offset + ": " + (error instanceof Error ? error.message : String(error)));
        }
      }
    } catch (error) {
      superbet.errors.push("discovery: " + (error instanceof Error ? error.message : String(error)));
    }
    results.push(superbet);
    } else {
      results.push({ provider: "superbet", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [], skipped: "disabled_by_feature_flag" });
    }
    }

    if (event.payload?.provider === "sts") {
    // STS: allowlisted tennis categories; runs on every orchestration cycle.
      const sts: ProviderSummary = { provider: "sts", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
      try {
        const discovery = await step.do("sts-discovery", {
          retries: { limit: 2, delay: "20 seconds", backoff: "exponential" }, timeout: "3 minutes",
        }, async () => {
          const payload = await readJson(new URL("/discover?horizon_hours=168", this.env.STS_WORKER_URL).toString());
          if (!Array.isArray(payload.events)) throw new Error("STS discovery payload is incomplete");
          return payload.events;
        });
        sts.discovered = discovery.length;
        addDiscoveryDiagnostics(sts, discovery);
        for (let offset = 0; offset < discovery.length; offset += 5) {
          const eventIds = discovery.slice(offset, offset + 5).map((item: any) => String(item.event_id));
          sts.batches_attempted++;
          try {
            const result = await step.do("sts-sync-" + offset, { retries: { limit: 0, delay: "1 second" }, timeout: "7 minutes" }, async () => {
              const payload = await writeJsonWithLockRetry(new URL("/sync", this.env.STS_WORKER_URL).toString(), this.env.STS_SYNC_TOKEN, { event_ids: eventIds });
              if (payload.skipped === "no_valid_match_details" && Number(payload.events_saved ?? 0) === 0) {
                console.warn(JSON.stringify({
                  event: "sts_batch_no_valid_match_details",
                  offset,
                  event_ids: eventIds,
                }));
                return {
                  processed_matches: 0,
                  saved_matches: 0,
                  markets_saved: 0,
                  outcomes_saved: 0,
                  odds_changed: 0,
                  api_errors: 0,
                  write_errors: 0,
                  skipped_no_valid_match_details: eventIds.length,
                };
              }
              if (payload.error || payload.skipped) throw new Error("STS batch was skipped or rejected");
              return compactResult("sts", payload);
            });
            addBatchDiagnostics(sts, result);
            sts.batches_succeeded++;
          } catch (error) {
            sts.errors.push("batch offset " + offset + ": " + (error instanceof Error ? error.message : String(error)));
          }
        }
      } catch (error) {
        sts.errors.push("discovery: " + (error instanceof Error ? error.message : String(error)));
      }
      results.push(sts);
    }




    // Piłka u tego samego bukmachera, zaraz po tenisie. Lista FOOTBALL_PROVIDERS włącza ją osobno dla każdego.
    const source = {
      sts: [this.env.STS_WORKER_URL, this.env.STS_SYNC_TOKEN], efortuna: [this.env.EFORTUNA_WORKER_URL, this.env.EFORTUNA_SYNC_TOKEN], lvbet: [this.env.LVBET_WORKER_URL, this.env.LVBET_SYNC_TOKEN],
      superbet: [this.env.SUPERBET_WORKER_URL, this.env.SUPERBET_SYNC_TOKEN], betfan: [this.env.BETFAN_WORKER_URL, this.env.BETFAN_SYNC_TOKEN], betclic: [this.env.BETCLIC_WORKER_URL, this.env.BETCLIC_SYNC_TOKEN],
    }[provider];
    if ((this.env.FOOTBALL_PROVIDERS ?? "").split(",").includes(provider) && source[1]) football = await collectFootball(step, provider, source[0]!, source[1], { read: readJson, write: writeJson });
    // Gdy serwis odmówił już przy piłce, nie dokładamy mu zapytań o NBA.
    const refused = football?.errors.some((e) => /\b(403|429)\b/.test(e));
    if ((this.env.NBA_PROVIDERS ?? "").split(",").includes(provider) && source[1] && !refused) nba = await collectFootball(step, provider, source[0]!, source[1], { read: readJson, write: writeJson }, "nba");
    if ((this.env.NHL_PROVIDERS ?? "").split(",").includes(provider) && source[1] && !refused && !nba?.errors.some((e) => /\b(403|429)\b/.test(e))) nhl = await collectFootball(step, provider, source[0]!, source[1], { read: readJson, write: writeJson }, "nhl");
    if ((this.env.CS2_PROVIDERS ?? "").split(",").includes(provider) && source[1] && !refused && ![nba, nhl].some((s) => s?.errors.some((e) => /\b(403|429)\b/.test(e)))) cs2 = await collectFootball(step, provider, source[0]!, source[1], { read: readJson, write: writeJson }, "cs2");
    // NFL i Formuła 1 (właściciel, 29.12.2026, 20:15): na końcu, z tą samą zasadą: po odmowie serwisu nie dokładamy zapytań.
    const denied = () => refused || [nba, nhl, cs2, nfl, euroleague].some((s) => s?.errors.some((e) => /\b(403|429)\b/.test(e)));
    if ((this.env.NFL_PROVIDERS ?? "").split(",").includes(provider) && source[1] && !denied()) nfl = await collectFootball(step, provider, source[0]!, source[1], { read: readJson, write: writeJson }, "nfl");
    if ((this.env.EUROLEAGUE_PROVIDERS ?? "").split(",").includes(provider) && source[1] && !denied()) euroleague = await collectFootball(step, provider, source[0]!, source[1], { read: readJson, write: writeJson }, "euroleague");
    if ((this.env.F1_PROVIDERS ?? "").split(",").includes(provider) && source[1] && !denied()) f1 = await collectFootball(step, provider, source[0]!, source[1], { read: readJson, write: writeJson }, "f1");

    for (const item of results) {
      const diagnostics = item.diagnostics ?? {};
      diagnostics.provider_errors = item.errors.length;
      diagnostics.batches_failed = Math.max(0, item.batches_attempted - item.batches_succeeded);
      item.diagnostics = diagnostics;
    }

    const summary = {
      workflow: "predyktor-odds-provider-ingestion",
      provider,
      instance_id: event.instanceId,
      source: event.payload?.source ?? (event.schedule ? "cloudflare-schedule" : "manual"),
      started_at: event.timestamp.toISOString(),
      providers: results,
      football,
      nba,
      nhl,
      cs2,
      nfl,
      euroleague,
      f1,
      providers_succeeded: results.filter((item) => item.errors.length === 0 && !item.skipped).length,
      providers_failed: results.filter((item) => item.errors.length > 0).length,
      providers_skipped: results.filter((item) => Boolean(item.skipped)).length,
      writes_performed: true,
      excluded: ["predictions", "ML", "settlement", "strategy_ledger", "MTO_alerts", "dashboard_predictions_export"],
    };
    console.log(JSON.stringify({ event: "odds_aggregation_completed", ...summary }));
    const failures = results.map((item) => providerFailureMessage(item)).filter((message): message is string => Boolean(message));
    if (failures.length > 0) {
      throw new Error(failures.join(" || "));
    }
    return summary;
  }
}
