interface Env {
  ORCHESTRATOR_TOKEN?: string;
  BETFAN_WORKER_URL: string;
  EFORTUNA_WORKER_URL: string;
  LVBET_WORKER_URL: string;
}

type ProviderName = "betfan" | "efortuna" | "lvbet";

type ProviderResult = {
  provider: ProviderName;
  ok: boolean;
  status: number | null;
  elapsed_ms: number;
  discovered: number | null;
  summary: unknown;
  error?: string;
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function countDiscovered(provider: ProviderName, payload: any): number | null {
  if (provider === "betfan") return Array.isArray(payload?.events) ? payload.events.length : null;
  if (provider === "efortuna") {
    return Number.isFinite(payload?.fixtures_discovered) ? Number(payload.fixtures_discovered)
      : Array.isArray(payload?.fixtures) ? payload.fixtures.length : null;
  }
  return Array.isArray(payload?.fixtures) ? payload.fixtures.length
    : Number.isFinite(payload?.eligible_singles) ? Number(payload.eligible_singles) : null;
}

async function probeProvider(
  provider: ProviderName,
  baseUrl: string,
  path: string,
): Promise<ProviderResult> {
  const started = Date.now();
  try {
    const response = await fetch(new URL(path, baseUrl), {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(90_000),
    });
    const raw = await response.text();
    let payload: any;
    try { payload = JSON.parse(raw); } catch { payload = null; }
    if (!response.ok) {
      return {
        provider, ok: false, status: response.status, elapsed_ms: Date.now() - started,
        discovered: null, summary: raw.slice(0, 500), error: `provider returned HTTP ${response.status}`,
      };
    }
    if (!payload || typeof payload !== "object" || payload.error) {
      return {
        provider, ok: false, status: response.status, elapsed_ms: Date.now() - started,
        discovered: null, summary: raw.slice(0, 500), error: "provider returned an invalid or error payload",
      };
    }
    const discovered = countDiscovered(provider, payload);
    return {
      provider, ok: discovered !== null, status: response.status, elapsed_ms: Date.now() - started,
      discovered,
      summary: provider === "betfan" ? payload.discovery
        : provider === "efortuna" ? payload.discovery
        : { eligible_singles: payload.eligible_singles, total: payload.total, horizon_hours: 48 },
      ...(discovered === null ? { error: "response did not contain the expected discovery collection" } : {}),
    };
  } catch (error) {
    return {
      provider, ok: false, status: null, elapsed_ms: Date.now() - started, discovered: null,
      summary: null, error: error instanceof Error ? error.message : String(error),
    };
  }
}

function authorized(request: Request, env: Env): boolean {
  return Boolean(env.ORCHESTRATOR_TOKEN) &&
    request.headers.get("authorization") === `Bearer ${env.ORCHESTRATOR_TOKEN}`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ service: "predyktor-odds-orchestrator", stage: "read-only-provider-preflight", cron_enabled: false });
    }
    if (url.pathname !== "/preflight") return json({ error: "not_found" }, 404);
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);

    const started = Date.now();
    const results: ProviderResult[] = [];
    // Deliberately sequential: these are existing production provider endpoints.
    // This stage only discovers fixtures/events and never calls a write endpoint.
    results.push(await probeProvider("betfan", env.BETFAN_WORKER_URL, "/discover"));
    results.push(await probeProvider("efortuna", env.EFORTUNA_WORKER_URL, "/discover?time_filters=today,tomorrow"));
    results.push(await probeProvider("lvbet", env.LVBET_WORKER_URL, "/discover?horizon_hours=48"));

    const failed = results.filter((result) => !result.ok);
    return json({
      service: "predyktor-odds-orchestrator",
      stage: "read-only-provider-preflight",
      write_operations: 0,
      providers_ok: results.length - failed.length,
      providers_failed: failed.length,
      elapsed_ms: Date.now() - started,
      providers: results,
      next_stage: "Implement authenticated batched sync, BETFAN mapped-outcome postprocess, SQL exports and dashboard publication after preflight is reviewed.",
    }, failed.length ? 502 : 200);
  },
};

export { countDiscovered };
