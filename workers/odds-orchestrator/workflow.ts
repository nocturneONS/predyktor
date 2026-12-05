import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

type ProviderName = "betfan" | "efortuna" | "lvbet" | "superbet" | "iforbet" | "sts" | "betclic";

interface Env {
  BETFAN_WORKER_URL: string;
  EFORTUNA_WORKER_URL: string;
  LVBET_WORKER_URL: string;
  SUPERBET_WORKER_URL: string;
  SUPERBET_ENABLED?: string;
  BETFAN_SYNC_TOKEN: string;
  EFORTUNA_SYNC_TOKEN: string;
  LVBET_SYNC_TOKEN: string;
  SUPERBET_SYNC_TOKEN: string;
  IFORBET_WORKER_URL: string;
  IFORBET_SYNC_TOKEN: string;
  IFORBET_ENABLED?: string;
  STS_WORKER_URL: string;
  STS_SYNC_TOKEN: string;
  STS_ENABLED?: string;
  BETCLIC_WORKER_URL: string;
  BETCLIC_SYNC_TOKEN?: string;
  BETCLIC_ENABLED?: string;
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

async function readJson(url: string, timeoutMs = 120_000): Promise<any> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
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

async function writeJson(url: string, token: string, payload?: unknown, timeoutMs = 360_000): Promise<any> {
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
    events_saved: payload.events_saved, markets_saved: payload.markets_saved,
    outcomes_saved: payload.outcomes_saved, odds_changed: payload.odds_changed,
    prediction_tables_touched: payload.prediction_tables_touched,
  };
  if (provider === "betfan") return {
    batch: payload.batch, detail_fetch: payload.detail_fetch,
    catalog_persistence: payload.catalog_persistence,
    elapsed_ms: payload.elapsed_ms,
  };
  return {
    batch: payload.batch, market_fetch: payload.market_fetch,
    persistence: payload.persistence, elapsed_ms: payload.elapsed_ms,
    errors: payload.errors,
  };
}

export class OddsAggregationWorkflow extends WorkflowEntrypoint<Env, { source?: string }> {
  async run(event: WorkflowEvent<{ source?: string }>, step: WorkflowStep) {
    const results: ProviderSummary[] = [];

    // BETFAN: odds-only catalogue discovery and persistence; never touch prediction mappings.
    const betfan: ProviderSummary = { provider: "betfan", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
    try {
      const discovery = await step.do("betfan-discovery", {
        retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
        timeout: "3 minutes",
      }, async () => {
        const payload = await readJson(new URL("/discover", this.env.BETFAN_WORKER_URL).toString());
        if (!Array.isArray(payload.events) || payload.discovery?.category_failures > 0) throw new Error("BETFAN discovery was incomplete");
        return payload.events;
      });
      betfan.discovered = discovery.length;
      // Keep each sequential BETFAN detail-fetch batch below the provider Worker request budget.
      // Five events can exceed the 6-minute worker-to-worker fetch timeout when upstream retries fire.
      const betfanBatchSize = 3;
      for (let offset = 0; offset < discovery.length; offset += betfanBatchSize) {
        const batch = discovery.slice(offset, offset + betfanBatchSize);
        betfan.batches_attempted++;
        try {
          const result = await step.do(`betfan-sync-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "8 minutes" }, async () => {
            const payload = await writeJsonWithLockRetry(
              new URL("/odds-sync", this.env.BETFAN_WORKER_URL).toString(),
              this.env.BETFAN_SYNC_TOKEN,
              { events: batch },
              420_000,
            );
            if (payload.skipped || payload.prediction_tables_touched !== false || (payload.detail_fetch?.failed ?? 0) + (payload.detail_fetch?.missing_event ?? 0) > 0) {
              throw new Error("BETFAN detail fetch reported failed or missing events");
            }
            return compactResult("betfan", payload);
          });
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

    // eFortuna: discover today's and tomorrow's fixtures, then sync in batches of five.
    const efortuna: ProviderSummary = { provider: "efortuna", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
    try {
      const fixtures = await step.do("efortuna-discovery", {
        retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
        timeout: "8 minutes",
      }, async () => {
        const payload = await readJson(new URL("/discover?time_filters=today,tomorrow", this.env.EFORTUNA_WORKER_URL).toString(), 480_000);
        if (!Array.isArray(payload.fixtures) || !Number.isFinite(payload.fixtures_discovered)) throw new Error("eFortuna discovery payload is incomplete");
        return payload.fixtures;
      });
      efortuna.discovered = fixtures.length;
      for (let offset = 0; offset < fixtures.length; offset += 5) {
        const batch = fixtures.slice(offset, offset + 5);
        efortuna.batches_attempted++;
        try {
          const result = await step.do(`efortuna-sync-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "7 minutes" }, async () => {
            const payload = await writeJsonWithLockRetry(new URL("/sync", this.env.EFORTUNA_WORKER_URL).toString(), this.env.EFORTUNA_SYNC_TOKEN, { fixtures: batch });
            if (Array.isArray(payload.errors) && payload.errors.length > 0) throw new Error("eFortuna batch reported fixture errors");
            return compactResult("efortuna", payload);
          });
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

    // LVBet's sync endpoint re-discovers and selects its own slice by offset/limit.
    const lvbet: ProviderSummary = { provider: "lvbet", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
    try {
      const discovery = await step.do("lvbet-discovery", {
        retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
        timeout: "3 minutes",
      }, async () => {
        const payload = await readJson(new URL("/discover?horizon_hours=48", this.env.LVBET_WORKER_URL).toString());
        if (!Number.isFinite(payload.eligible_singles)) throw new Error("LVBet discovery payload is incomplete");
        return { eligible_singles: Number(payload.eligible_singles) };
      });
      lvbet.discovered = discovery.eligible_singles;
      for (let offset = 0; offset < discovery.eligible_singles; offset += 10) {
        lvbet.batches_attempted++;
        try {
          const result = await step.do(`lvbet-sync-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "7 minutes" }, async () => {
            const url = new URL("/sync?horizon_hours=48&offset=" + offset + "&limit=10", this.env.LVBET_WORKER_URL).toString();
            const payload = await writeJsonWithLockRetry(url, this.env.LVBET_SYNC_TOKEN);
            if (payload.skipped) throw new Error("LVBet batch skipped: " + String(payload.skipped));
            return compactResult("lvbet", payload);
          });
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


    // Superbet is feature-flagged until its read-only preview and bounded write test are accepted.
    if (this.env.SUPERBET_ENABLED === "true") {
    // ATP, WTA, WTA 125 and Challenger prematch singles, including qualifying; never ITF or live.
    const superbet: ProviderSummary = { provider: "superbet", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
    try {
      const discovery = await step.do("superbet-discovery", {
        retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
        timeout: "3 minutes",
      }, async () => {
        const payload = await readJson(new URL("/discover?horizon_hours=48", this.env.SUPERBET_WORKER_URL).toString());
        if (!Array.isArray(payload.events) || !Number.isFinite(payload.eligible_singles)) {
          throw new Error("Superbet discovery payload is incomplete");
        }
        return { events: payload.events, eligible_singles: Number(payload.eligible_singles) };
      });
      superbet.discovered = discovery.events.length;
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
              throw new Error("Superbet batch did not complete successfully");
            }
            return compactResult("superbet", payload);
          });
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

    // iForBet: tennis prematch only; discovery then bounded batches of five event details.
    if (this.env.IFORBET_ENABLED === "true") {
      const iforbet: ProviderSummary = { provider: "iforbet", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
      if (!this.env.IFORBET_SYNC_TOKEN) {
        iforbet.errors.push("IFORBET_SYNC_TOKEN is not configured");
      } else try {
        const discovery = await step.do("iforbet-discovery", {
          retries: { limit: 3, delay: "15 seconds", backoff: "exponential" },
          timeout: "5 minutes",
        }, async () => {
          const payload = await readJson(new URL("/discover?horizon_hours=48", this.env.IFORBET_WORKER_URL).toString());
          if (!Array.isArray(payload.events) || !Number.isFinite(payload.eligible_singles)) {
            throw new Error("iForBet discovery payload is incomplete");
          }
          return { events: payload.events, eligible_singles: Number(payload.eligible_singles) };
        });
        iforbet.discovered = discovery.events.length;
        for (let offset = 0; offset < discovery.events.length; offset += 5) {
          const batch = discovery.events.slice(offset, offset + 5);
          iforbet.batches_attempted++;
          try {
            const result = await step.do("iforbet-sync-" + offset, {
              retries: { limit: 0, delay: "1 second" },
              timeout: "7 minutes",
            }, async () => {
              const payload = await writeJsonWithLockRetry(
                new URL("/sync", this.env.IFORBET_WORKER_URL).toString(),
                this.env.IFORBET_SYNC_TOKEN,
                { events: batch },
              );
              if (payload.skipped || (Array.isArray(payload.errors) && payload.errors.length > 0)) {
                throw new Error("iForBet batch did not complete successfully");
              }
              return compactResult("iforbet", payload);
            });
            iforbet.batches_succeeded++;
            console.log(JSON.stringify({ event: "odds_batch_completed", provider: "iforbet", offset, result }));
          } catch (error) {
            iforbet.errors.push("batch offset " + offset + ": " + (error instanceof Error ? error.message : String(error)));
          }
        }
      } catch (error) {
        iforbet.errors.push("discovery: " + (error instanceof Error ? error.message : String(error)));
      }
      results.push(iforbet);
    } else {
      results.push({ provider: "iforbet", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [], skipped: "disabled_by_feature_flag" });
    }


    // STS: allowlisted tennis categories only; disabled until preview acceptance.
    if (this.env.STS_ENABLED === "true") {
      const sts: ProviderSummary = { provider: "sts", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
      try {
        const discovery = await step.do("sts-discovery", {
          retries: { limit: 2, delay: "20 seconds", backoff: "exponential" }, timeout: "3 minutes",
        }, async () => {
          const payload = await readJson(new URL("/discover?horizon_hours=48", this.env.STS_WORKER_URL).toString());
          if (!Array.isArray(payload.events)) throw new Error("STS discovery payload is incomplete");
          return payload.events;
        });
        sts.discovered = discovery.length;
        for (let offset = 0; offset < discovery.length; offset += 5) {
          const eventIds = discovery.slice(offset, offset + 5).map((item: any) => String(item.event_id));
          sts.batches_attempted++;
          try {
            await step.do("sts-sync-" + offset, { retries: { limit: 0, delay: "1 second" }, timeout: "7 minutes" }, async () => {
              const payload = await writeJsonWithLockRetry(new URL("/sync", this.env.STS_WORKER_URL).toString(), this.env.STS_SYNC_TOKEN, { event_ids: eventIds });
              if (payload.error || payload.skipped) throw new Error("STS batch was skipped or rejected");
              return { events_saved: payload.events_saved, markets_saved: payload.markets_saved, outcomes_saved: payload.outcomes_saved };
            });
            sts.batches_succeeded++;
          } catch (error) {
            sts.errors.push("batch offset " + offset + ": " + (error instanceof Error ? error.message : String(error)));
          }
        }
      } catch (error) {
        sts.errors.push("discovery: " + (error instanceof Error ? error.message : String(error)));
      }
      results.push(sts);
    } else {
      results.push({ provider: "sts", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [], skipped: "disabled_by_feature_flag" });
    }


    // BETCLIC PL: prematch-only match and market odds; bounded to the next 48 hours.
    if (this.env.BETCLIC_ENABLED === "true") {
      const betclic: ProviderSummary = { provider: "betclic", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [] };
      const token = this.env.BETCLIC_SYNC_TOKEN;
      if (!token) {
        betclic.errors.push("BETCLIC_SYNC_TOKEN is not configured");
      } else try {
        const discovery = await step.do("betclic-discovery", {
          retries: { limit: 2, delay: "20 seconds", backoff: "exponential" },
          timeout: "3 minutes",
        }, async () => {
          const payload = await readJson(new URL("/discover?horizon_hours=48", this.env.BETCLIC_WORKER_URL).toString());
          if (!Array.isArray(payload.events) || !Number.isFinite(payload.eligible_singles)) {
            throw new Error("Betclic discovery payload is incomplete");
          }
          return {
            events: payload.events,
            diagnostics: {
              pages: Number.isFinite(payload.pages) ? Number(payload.pages) : null,
              source_total: Number.isFinite(payload.source_total) ? Number(payload.source_total) : null,
              raw_match_count: Number.isFinite(payload.raw_match_count) ? Number(payload.raw_match_count) : null,
              eligible_singles: Number(payload.eligible_singles),
            },
          };
        });
        betclic.discovered = discovery.events.length;
        betclic.diagnostics = discovery.diagnostics;
        if (
          (discovery.diagnostics.raw_match_count !== null && discovery.diagnostics.raw_match_count > 0) ||
          (discovery.diagnostics.source_total !== null && discovery.diagnostics.source_total > 0)
        ) {
          if (discovery.events.length === 0) {
            betclic.errors.push(
              "discovery returned zero eligible fixtures despite source matches (raw_match_count=" +
              String(discovery.diagnostics.raw_match_count) +
              ", source_total=" + String(discovery.diagnostics.source_total) +
              ", pages=" + String(discovery.diagnostics.pages) + ")",
            );
          }
        }
        for (let offset = 0; offset < discovery.events.length; offset += 5) {
          const eventIds = discovery.events.slice(offset, offset + 5).map((item: any) => String(item.event_id));
          betclic.batches_attempted++;
          try {
            const result = await step.do("betclic-sync-" + offset, {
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
            betclic.batches_succeeded++;
            console.log(JSON.stringify({ event: "odds_batch_completed", provider: "betclic", offset, result }));
          } catch (error) {
            betclic.errors.push("batch offset " + offset + ": " + (error instanceof Error ? error.message : String(error)));
          }
        }
      } catch (error) {
        betclic.errors.push("discovery: " + (error instanceof Error ? error.message : String(error)));
      }
      results.push(betclic);
    } else {
      results.push({ provider: "betclic", discovered: null, batches_attempted: 0, batches_succeeded: 0, errors: [], skipped: "disabled_by_feature_flag" });
    }

    const summary = {
      workflow: "predyktor-odds-aggregation",
      instance_id: event.instanceId,
      source: event.payload?.source ?? (event.schedule ? "cloudflare-schedule" : "manual"),
      started_at: event.timestamp.toISOString(),
      providers: results,
      providers_succeeded: results.filter((item) => item.errors.length === 0 && !item.skipped).length,
      providers_failed: results.filter((item) => item.errors.length > 0).length,
      providers_skipped: results.filter((item) => Boolean(item.skipped)).length,
      writes_performed: true,
      excluded: ["predictions", "ML", "settlement", "strategy_ledger", "MTO_alerts", "dashboard_predictions_export"],
    };
    console.log(JSON.stringify({ event: "odds_aggregation_completed", ...summary }));
    return summary;
  }
}
