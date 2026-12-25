// Trasy tenisa bukmacherów spoza Polski: /tennis/discover, /preview, /names (tylko odczyt), POST /sync.
import { Client } from "pg";
import { connectProviderDatabase, type ProviderDbRole, type ProviderDbRoleEnv } from "./provider-db-role";
import type { RawMarket, RawMatch } from "./football";
import { tennisMatch, readTennis, validTennisRefs, type TennisMatch, type TennisPrice } from "./tennis-book";

export type TennisAdapter = {
  provider: string; role: ProviderDbRole;
  discover(): Promise<{ matches: RawMatch[]; seen: string[] }>;
  markets(matches: TennisMatch[]): Promise<Map<string, RawMarket[] | Error>>;
};
type Env = ProviderDbRoleEnv & { HYPERDRIVE?: { connectionString: string }; PROVIDER_MODE?: string; WRITE_ENABLED?: string; SYNC_TOKEN?: string };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 250);

async function discover(a: TennisAdapter) {
  const now = Date.now(); const { matches, seen } = await a.discover(); const events = new Map<string, TennisMatch>();
  for (const raw of matches) { const m = tennisMatch(raw, now); if (m) events.set(m.id, m); }
  return { stats: { provider: a.provider, raw_events: matches.length, matches: events.size }, seen, events: [...events.values()].sort((x, y) => x.start.localeCompare(y.start)) };
}
async function read(a: TennisAdapter, matches: TennisMatch[]) {
  const got = await a.markets(matches); const reads: Array<{ match: TennisMatch; prices: TennisPrice[] }> = []; const errors: string[] = []; const missing: string[] = [];
  for (const match of matches) {
    const markets = got.get(match.id) ?? new Error("not_read");
    if (markets instanceof Error) { errors.push(match.id + ": " + text(markets)); continue; }
    const r = readTennis(markets); if (r.prices.length) reads.push({ match, prices: r.prices });
    if (r.hints.length) missing.push(`${match.id} ${match.home} - ${match.away} (rynki ${markets.length}): ${r.hints.join(" ;; ").slice(0, 2500)}`);
  }
  if (missing.length) console.warn(JSON.stringify({ event: "tennis_markets_missing", provider: a.provider, missing: missing.map((m) => m.slice(0, 500)) }));
  return { reads, errors, missing };
}
export async function tennisRoutes(request: Request, url: URL, env: Env, a: TennisAdapter): Promise<Response | null> {
  const [, first, action] = url.pathname.split("/"); if (first !== "tennis") return null;
  try {
    if (action === "discover" && request.method === "GET") { const r = await discover(a); return json({ sport: "tennis", ...r.stats, events: r.events }); }
    if (action === "preview" && request.method === "GET") {
      const r = await discover(a); const p = r.events.length ? await read(a, r.events.slice(0, 3)) : { reads: [], errors: [], missing: [] };
      return json({ sport: "tennis", ...r.stats, sample: p.reads.map((x) => `${x.match.home} - ${x.match.away} [${x.match.tournament}] ${x.match.start} ` + x.prices.map((q) => `${q.pick}${q.line != null ? "[" + q.line + "]" : ""}=${q.price}`).join(" ")), errors: p.errors, missing: p.missing, seen: r.seen.slice(0, 60) });
    }
    // Nazwy rynków pierwszego meczu (tylko odczyt): sprawdzenie, jak bukmacher je podpisuje.
    if (action === "names" && request.method === "GET") {
      const m = (await discover(a)).events[0]; if (!m) return json({ sport: "tennis", provider: a.provider, matches: 0 });
      const got = (await a.markets([m])).get(m.id) ?? new Error("not_read"); if (got instanceof Error) throw got;
      const q = (url.searchParams.get("q") ?? "").toLowerCase().slice(0, 40);
      return json({ sport: "tennis", provider: a.provider, match: m.home + " - " + m.away, markets: got.length, found: got.filter((x) => x.name.toLowerCase().includes(q)).slice(0, 80).map((x) => ({ name: x.name, outcomes: x.outcomes.slice(0, 6).map((o) => o.labels.filter(Boolean).join(" / ") + (o.line != null ? " [" + o.line + "]" : "") + " @ " + o.odds) })) });
    }
    if (action === "sync" && request.method === "POST") {
      if (!env.SYNC_TOKEN || request.headers.get("authorization") !== "Bearer " + env.SYNC_TOKEN) return json({ error: "unauthorized" }, 401);
      if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true" || !env.HYPERDRIVE) return json({ error: "writes_disabled" }, 503);
      const refs = validTennisRefs((await request.json() as { matches?: unknown })?.matches); const r = await read(a, refs);
      let saved = { matches: 0, prices: 0, changed: 0 };
      if (r.reads.length) {
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        await connectProviderDatabase(client, env, a.role);
        try {
          const row = (await client.query("SELECT * FROM public.tennis_book_save_odds($1, $2::jsonb)", [a.provider, JSON.stringify(r.reads)])).rows[0] ?? {};
          saved = { matches: Number(row.matches ?? 0), prices: Number(row.prices ?? 0), changed: Number(row.changed ?? 0) };
        } finally { await client.end().catch(() => {}); }
      }
      return json({ sport: "tennis", provider: a.provider, requested: refs.length, read: r.reads.length, ...saved, incomplete: r.missing.length, errors: r.errors });
    }
    return json({ error: "not_found" }, 404);
  } catch (e) {
    console.error(JSON.stringify({ event: "tennis_request_failed", provider: a.provider, path: url.pathname, error: text(e) }));
    return json({ error: text(e), provider: a.provider }, 502);
  }
}
