// Trasy Formuły 1 wspólne dla wszystkich bukmacherów: /f1/discover, /preview, /probe (tylko odczyt), POST /sync.
import { Client } from "pg";
import { connectProviderDatabase, type ProviderDbRole, type ProviderDbRoleEnv } from "./provider-db-role";
import type { RawMarket } from "./football";
import { f1Event, readF1, validF1Refs, type F1Event, type F1Price, type RawF1Event } from "./f1";

export type F1Adapter = {
  provider: string; role: ProviderDbRole;
  discover(): Promise<{ events: RawF1Event[]; seen: string[] }>;
  markets(events: F1Event[]): Promise<Map<string, RawMarket[] | Error>>;
  /** Układ oferty do diagnozy, gdy bukmacher zmieni nazwy albo dopiero wystawi wyścigi. */
  probe?(q: URLSearchParams): Promise<unknown>;
};
type Env = ProviderDbRoleEnv & { HYPERDRIVE?: { connectionString: string }; PROVIDER_MODE?: string; WRITE_ENABLED?: string; SYNC_TOKEN?: string };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 250);
export const clip = (v: unknown, n = 2500): string => { const s = typeof v === "string" ? v : JSON.stringify(v) ?? ""; return s.length > n ? s.slice(0, n) + "…" : s; };

async function discover(a: F1Adapter) {
  const now = Date.now(), { events: raw, seen } = await a.discover(), events = new Map<string, F1Event>();
  for (const r of raw) { const e = f1Event(r, now); if (e) events.set(e.id, e); }
  const skipped = raw.filter((r) => !events.has(String(r.id))).map((r) => clip(r.text, 120));
  if (skipped.length) console.warn(JSON.stringify({ event: "f1_events_skipped", provider: a.provider, skipped: skipped.slice(0, 20) }));
  return { stats: { provider: a.provider, raw_events: raw.length, matches: events.size }, seen, skipped, events: [...events.values()].sort((x, y) => x.start.localeCompare(y.start)) };
}
async function read(a: F1Adapter, events: F1Event[]) {
  const got = await a.markets(events), reads: Array<{ match: F1Event; prices: F1Price[] }> = [], errors: string[] = [], missing: string[] = [];
  for (const e of events) {
    const m = got.get(e.id) ?? new Error("not_read"); if (m instanceof Error) { errors.push(e.id + ": " + text(m)); continue; }
    const r = readF1(m, e); reads.push({ match: e, prices: r.prices }); if (r.hints.length) missing.push(`${e.id} ${e.name} (rynki ${m.length}): ${r.hints.join(" ;; ").slice(0, 2500)}`);
  }
  if (missing.length) console.warn(JSON.stringify({ event: "f1_markets_missing", provider: a.provider, missing: missing.map((m) => m.slice(0, 700)) }));
  return { reads, errors, missing };
}
export async function f1Routes(request: Request, url: URL, env: Env, a: F1Adapter): Promise<Response | null> {
  const [, first, action] = url.pathname.split("/"); if (first !== "f1") return null;
  try {
    if (action === "discover" && request.method === "GET") { const r = await discover(a); return json({ sport: "f1", ...r.stats, events: r.events }); }
    if (action === "preview" && request.method === "GET") {
      const r = await discover(a), p = r.events.length ? await read(a, r.events.slice(0, 3)) : { reads: [], errors: [], missing: [] };
      return json({ sport: "f1", ...r.stats, sample: p.reads.map((x) => `${x.match.kind} ${x.match.name} ${x.match.start} (${x.prices.length}) ` + x.prices.slice(0, 40).map((q) => `${q.market}:${q.runner}=${q.price}`).join(" ")), errors: p.errors, missing: p.missing, skipped: r.skipped.slice(0, 20), seen: r.seen.slice(0, 40) });
    }
    if (action === "probe" && request.method === "GET") return json({ provider: a.provider, probe: a.probe ? await a.probe(url.searchParams) : null });
    if (action === "sync" && request.method === "POST") {
      if (!env.SYNC_TOKEN || request.headers.get("authorization") !== "Bearer " + env.SYNC_TOKEN) return json({ error: "unauthorized" }, 401);
      if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true" || !env.HYPERDRIVE) return json({ error: "writes_disabled" }, 503);
      const refs = validF1Refs((await request.json() as { matches?: unknown })?.matches), r = await read(a, refs); let saved = { matches: 0, prices: 0, changed: 0 };
      if (r.reads.length) {
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString }); await connectProviderDatabase(client, env, a.role);
        try { const row = (await client.query("SELECT * FROM public.f1_save_odds($1, $2::jsonb)", [a.provider, JSON.stringify(r.reads)])).rows[0] ?? {}; saved = { matches: Number(row.matches ?? 0), prices: Number(row.prices ?? 0), changed: Number(row.changed ?? 0) }; }
        finally { await client.end().catch(() => {}); }
      }
      return json({ sport: "f1", provider: a.provider, requested: refs.length, read: r.reads.length, ...saved, incomplete: r.missing.length, errors: r.errors });
    }
    return json({ error: "not_found" }, 404);
  } catch (e) {
    console.error(JSON.stringify({ event: "f1_request_failed", provider: a.provider, path: url.pathname, error: text(e) })); return json({ error: text(e), provider: a.provider }, 502);
  }
}
