import { Client } from "pg";
import { run as runBetfan } from "../betfan/index";
import { runScheduledSync as runEfortuna } from "../efortuna/index";

interface Env {
  HYPERDRIVE: { connectionString: string };
  PROVIDER_MODE: string;
  WRITE_ENABLED?: string;
}

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36";
const PROVIDERS = {
  efortuna: {
    url: "https://api.efortuna.pl/offer/structure/api/v1_0/sport/ufo:sprt:0x/tournaments?categories=true&timeFilter=today",
    headers: {
      Accept: "application/json",
      "User-Agent": UA,
      Origin: "https://www.efortuna.pl",
      Referer: "https://www.efortuna.pl/",
    },
  },
  betfan: {
    url: "https://betfan.pl/api/v1/market/categories/396/events",
    headers: {
      Accept: "application/json",
      "Accept-Encoding": "gzip",
      "User-Agent": UA,
      Referer: "https://betfan.pl/",
    },
  },
} as const;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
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

async function probe(provider: keyof typeof PROVIDERS) {
  const target = PROVIDERS[provider];
  const started = Date.now();
  const response = await fetch(target.url, { headers: target.headers, redirect: "follow" });
  const body = await response.text();
  let parsed: any = null;
  try { parsed = JSON.parse(body); } catch { /* provider may return an HTML block page */ }
  const title = (body.match(/<title[^>]*>(.*?)<\/title>/is) ?? [])[1]?.replace(/\s+/g, " ").trim() ?? null;
  const result = {
    provider,
    region: "aws:eu-central-1",
    status: response.status,
    ok: response.ok,
    contentType: response.headers.get("content-type"),
    elapsedMs: Date.now() - started,
    cfRay: response.headers.get("cf-ray"),
    title,
    topLevelKeys: parsed && typeof parsed === "object" ? Object.keys(parsed).slice(0, 30) : [],
    categoryCount: Array.isArray(parsed?.tournaments) ? parsed.tournaments.length : null,
    eventCount: Array.isArray(parsed?.data) ? parsed.data.length : null,
    bodyPreview: parsed ? JSON.stringify(parsed).slice(0, 600) : body.slice(0, 600),
  };
  console.log(JSON.stringify({ event: "provider_single_request_probe", ...result }));
  return result;
}

async function wait(ms: number) {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
}

export default {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true") {
      console.log(JSON.stringify({ event: "provider_cycle_skipped", mode: env.PROVIDER_MODE, write_enabled: env.WRITE_ENABLED === "true" }));
      return;
    }
    ctx.waitUntil((async () => {
      const started = Date.now();
      try {
        const result = await runBetfan(env, true);
        console.log(JSON.stringify({ event: "betfan_provider_cycle_completed", result }));
      } catch (error) {
        console.error(JSON.stringify({ event: "betfan_provider_cycle_failed", error: error instanceof Error ? error.message : String(error) }));
      }

      // Production scheduler: preserve the former BETFAN :50 / eFortuna :52 staggering with one account-level Cron Trigger.
      await wait(Math.max(0, 120_000 - (Date.now() - started)));
      try {
        await runEfortuna(env);
      } catch (error) {
        console.error(JSON.stringify({ event: "efortuna_provider_cycle_failed", error: error instanceof Error ? error.message : String(error) }));
      }
      console.log(JSON.stringify({ event: "provider_cycle_finished", elapsed_ms: Date.now() - started }));
    })());
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/health") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        return json({
          service: "predyktor-provider-ingest",
          mode: env.PROVIDER_MODE,
          write_enabled: env.WRITE_ENABLED === "true",
          database: await databaseHealth(env),
        });
      }
      if (url.pathname === "/probe") {
        if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
        const provider = url.searchParams.get("provider") ?? "efortuna";
        if (provider !== "efortuna" && provider !== "betfan") {
          return json({ error: "provider must be efortuna or betfan" }, 400);
        }
        return json(await probe(provider));
      }
      return json({ service: "predyktor-provider-ingest", endpoints: ["/health", "/probe?provider=efortuna", "/probe?provider=betfan"] }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  },
};
