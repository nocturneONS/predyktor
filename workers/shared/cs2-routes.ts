// Trasy CS2 wspólne dla wszystkich bukmacherów: /cs2/discover, /preview, /probe (tylko odczyt), POST /sync.
import { Client } from "pg";
import { connectProviderDatabase, type ProviderDbRole, type ProviderDbRoleEnv } from "./provider-db-role";
import type { RawMarket, RawMatch } from "./football";
import { cs2Match, readCs2, validCs2Refs, type Cs2Match, type Cs2Price } from "./cs2";

export type Cs2Adapter = {
  provider: string; role: ProviderDbRole;
  discover(): Promise<{ matches: RawMatch[]; seen: string[] }>;
  markets(matches: Cs2Match[]): Promise<Map<string, RawMarket[] | Error>>;
  /** Struktura oferty do diagnozy, gdy bukmacher zmieni nazwy. */
  probe?(): Promise<unknown>;
};
type Env = ProviderDbRoleEnv & { HYPERDRIVE?: { connectionString: string }; PROVIDER_MODE?: string; WRITE_ENABLED?: string; SYNC_TOKEN?: string };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 250);

async function discover(a: Cs2Adapter) {
  const now = Date.now(); const { matches, seen } = await a.discover(); const events = new Map<string, Cs2Match>();
  for (const raw of matches) { const m = cs2Match(raw, now); if (m) events.set(m.id, m); }
  return { stats: { provider: a.provider, raw_events: matches.length, matches: events.size }, seen, events: [...events.values()].sort((x, y) => x.start.localeCompare(y.start)) };
}
async function read(a: Cs2Adapter, matches: Cs2Match[]) {
  const got = await a.markets(matches); const reads: Array<{ match: Cs2Match; prices: Cs2Price[] }> = []; const errors: string[] = []; const missing: string[] = [];
  for (const match of matches) {
    const markets = got.get(match.id) ?? new Error("not_read");
    if (markets instanceof Error) { errors.push(match.id + ": " + text(markets)); continue; }
    const r = readCs2(markets, match); if (r.prices.length) reads.push({ match, prices: r.prices });
    if (r.hints.length) missing.push(`${match.id} ${match.home} - ${match.away} (rynki ${markets.length}): ${r.hints.join(" ;; ").slice(0, 2500)}`);
  }
  if (missing.length) console.warn(JSON.stringify({ event: "cs2_markets_missing", provider: a.provider, missing: missing.map((m) => m.slice(0, 500)) }));
  return { reads, errors, missing };
}
export async function cs2Routes(request: Request, url: URL, env: Env, a: Cs2Adapter): Promise<Response | null> {
  const [, first, action] = url.pathname.split("/"); if (first !== "cs2") return null;
  try {
    if (action === "discover" && request.method === "GET") { const r = await discover(a); return json({ sport: "cs2", ...r.stats, events: r.events }); }
    if (action === "preview" && request.method === "GET") {
      const r = await discover(a); const p = r.events.length ? await read(a, r.events.slice(0, 3)) : { reads: [], errors: [], missing: [] };
      return json({ sport: "cs2", ...r.stats, sample: p.reads.map((x) => `${x.match.home} - ${x.match.away} [${x.match.tournament}] ${x.match.start} ` + x.prices.map((q) => `${q.pick}${q.line != null ? "[" + q.line + "]" : ""}=${q.price}`).join(" ")), errors: p.errors, missing: p.missing, seen: r.seen.slice(0, 60) });
    }
    if (action === "probe" && request.method === "GET") return json({ provider: a.provider, probe: a.probe ? await a.probe() : null });
    if (action === "sync" && request.method === "POST") {
      if (!env.SYNC_TOKEN || request.headers.get("authorization") !== "Bearer " + env.SYNC_TOKEN) return json({ error: "unauthorized" }, 401);
      if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true" || !env.HYPERDRIVE) return json({ error: "writes_disabled" }, 503);
      const refs = validCs2Refs((await request.json() as { matches?: unknown })?.matches); const r = await read(a, refs);
      let saved = { matches: 0, prices: 0, changed: 0 };
      if (r.reads.length) {
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        await connectProviderDatabase(client, env, a.role);
        try {
          const row = (await client.query("SELECT * FROM public.cs2_save_odds($1, $2::jsonb)", [a.provider, JSON.stringify(r.reads)])).rows[0] ?? {};
          saved = { matches: Number(row.matches ?? 0), prices: Number(row.prices ?? 0), changed: Number(row.changed ?? 0) };
        } finally { await client.end().catch(() => {}); }
      }
      return json({ sport: "cs2", provider: a.provider, requested: refs.length, read: r.reads.length, ...saved, incomplete: r.missing.length, errors: r.errors });
    }
    return json({ error: "not_found" }, 404);
  } catch (e) {
    console.error(JSON.stringify({ event: "cs2_request_failed", provider: a.provider, path: url.pathname, error: text(e) }));
    return json({ error: text(e), provider: a.provider }, 502);
  }
}
/** Kilka zapytań diagnostycznych; błąd jednego nie zatrzymuje reszty. */
export async function tryEach(list: Array<[string, () => Promise<unknown>]>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [name, run] of list) { try { out[name] = await run(); } catch (e) { out[name] = "błąd: " + text(e); } await new Promise((r) => setTimeout(r, 400)); }
  return out;
}
