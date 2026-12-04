import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

type ProviderName = "betfan" | "efortuna" | "lvbet";

interface Env {
  BETFAN_WORKER_URL: string;
  EFORTUNA_WORKER_URL: string;
  LVBET_WORKER_URL: string;
  BETFAN_SYNC_TOKEN: string;
  EFORTUNA_SYNC_TOKEN: string;
  LVBET_SYNC_TOKEN: string;
}

type ProviderSummary = {
  provider: ProviderName;
  discovered: number | null;
  batches_attempted: number;
  batches_succeeded: number;
  postprocess_batches?: number;
  errors: string[];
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

function compactResult(provider: ProviderName, payload: any): Record<string, unknown> {
  if (provider === "betfan") return {
    batch: payload.batch, detail_fetch: payload.detail_fetch,
    prediction_mapping: payload.prediction_mapping, catalog_persistence: payload.catalog_persistence,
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

    // BETFAN: catalogue discovery, batches of five, then provider-specific mapped-outcome refresh.
    const betfan: ProviderSummary = { provider: "betfan", discovered: null, batches_attempted: 0, batches_succeeded: 0, postprocess_batches: 0, errors: [] };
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
      for (let offset = 0; offset < discovery.length; offset += 5) {
        const batch = discovery.slice(offset, offset + 5);
        betfan.batches_attempted++;
        try {
          const result = await step.do(`betfan-sync-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "7 minutes" }, async () => {
            const payload = await writeJson(new URL("/sync", this.env.BETFAN_WORKER_URL).toString(), this.env.BETFAN_SYNC_TOKEN, { events: batch });
            if ((payload.detail_fetch?.failed ?? 0) + (payload.detail_fetch?.missing_event ?? 0) > 0) {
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
      let offset = 0;
      for (let guard = 0; guard < 1000; guard++) {
        try {
          const result = await step.do<any>(`betfan-postprocess-${offset}`, { retries: { limit: 0, delay: "1 second" }, timeout: "4 minutes" }, async () => {
            return await writeJson(new URL(`/postprocess?offset=${offset}&limit=50`, this.env.BETFAN_WORKER_URL).toString(), this.env.BETFAN_SYNC_TOKEN);
          });
          betfan.postprocess_batches = (betfan.postprocess_batches ?? 0) + 1;
          const next = result.next_offset;
          console.log(JSON.stringify({ event: "betfan_postprocess_completed", offset, mapped_rows: result.mapped_rows, changed: result.changed, unavailable: result.unavailable }));
          if (next === null || next === undefined || next === "") break;
          const parsed = Number(next);
          if (!Number.isSafeInteger(parsed) || parsed <= offset) throw new Error("BETFAN postprocess returned an invalid next_offset");
          offset = parsed;
        } catch (error) {
          betfan.errors.push(`postprocess offset ${offset}: ${error instanceof Error ? error.message : String(error)}`);
          break;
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
            const payload = await writeJson(new URL("/sync", this.env.EFORTUNA_WORKER_URL).toString(), this.env.EFORTUNA_SYNC_TOKEN, { fixtures: batch });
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
            const payload = await writeJson(url, this.env.LVBET_SYNC_TOKEN);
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

    const summary = {
      workflow: "predyktor-odds-aggregation",
      instance_id: event.instanceId,
      source: event.payload?.source ?? (event.schedule ? "cloudflare-schedule" : "manual"),
      started_at: event.timestamp.toISOString(),
      providers: results,
      providers_succeeded: results.filter((item) => item.errors.length === 0).length,
      providers_failed: results.filter((item) => item.errors.length > 0).length,
      writes_performed: true,
      excluded: ["predictions", "ML", "settlement", "strategy_ledger", "MTO_alerts", "dashboard_predictions_export"],
    };
    console.log(JSON.stringify({ event: "odds_aggregation_completed", ...summary }));
    return summary;
  }
}
