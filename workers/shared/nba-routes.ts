// Trasy NBA wspólne dla wszystkich bukmacherów: /nba/discover, /nba/preview (tylko odczyt), POST /nba/sync.
import { Client } from "pg";
import { connectProviderDatabase, type ProviderDbRole, type ProviderDbRoleEnv } from "./provider-db-role";
import type { RawMarket, RawMatch } from "./football";
import { nbaKind, nbaMatch, readNba, validNbaRefs, type NbaMatch, type NbaPrice } from "./nba";

export type NbaAdapter = {
  provider: string; role: ProviderDbRole;
  discover(): Promise<{ matches: RawMatch[]; seen: string[] }>;
  markets(matches: NbaMatch[]): Promise<Map<string, RawMarket[] | Error>>;
};
type Env = ProviderDbRoleEnv & { HYPERDRIVE?: { connectionString: string }; PROVIDER_MODE?: string; WRITE_ENABLED?: string; SYNC_TOKEN?: string };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 250);

async function discover(a: NbaAdapter) {
  const now = Date.now(); const { matches, seen } = await a.discover();
  const events: NbaMatch[] = []; const pairs = new Set<string>();
  for (const raw of matches) { const m = nbaMatch(raw, now); if (!m) continue; const k = [m.home_code, m.away_code, m.start.slice(0, 10)].join("|"); if (!pairs.has(k)) { pairs.add(k); events.push(m); } }
  events.sort((x, y) => x.start.localeCompare(y.start));
  return { stats: { provider: a.provider, raw_events: matches.length, matches: events.length }, seen, events };
}
async function read(a: NbaAdapter, matches: NbaMatch[]) {
  const got = await a.markets(matches); const reads: Array<{ match: NbaMatch; prices: NbaPrice[] }> = []; const errors: string[] = []; const missing: string[] = [];
  for (const match of matches) {
    const markets = got.get(match.id) ?? new Error("not_read");
    if (markets instanceof Error) { errors.push(match.id + ": " + text(markets)); continue; }
    const r = readNba(markets, match); reads.push({ match, prices: r.prices });
    if (r.prices.length < 6) missing.push(`${match.id} ${match.home} - ${match.away} (${r.prices.length}/6, rynki ${markets.length}): ${r.hints.join(" ;; ").slice(0, 2500)}`);
  }
  if (missing.length) console.warn(JSON.stringify({ event: "nba_markets_missing", provider: a.provider, missing: missing.map((m) => m.slice(0, 500)) }));
  return { reads, errors, missing };
}

export async function nbaRoutes(request: Request, url: URL, env: Env, a: NbaAdapter): Promise<Response | null> {
  if (!url.pathname.startsWith("/nba/")) return null;
  try {
    if (url.pathname === "/nba/discover" && request.method === "GET") { const r = await discover(a); return json({ sport: "nba", ...r.stats, events: r.events }); }
    if (url.pathname === "/nba/preview" && request.method === "GET") {
      const r = await discover(a); const p = await read(a, r.events.slice(0, 3)); const second = r.events.slice(1, 2); const raw = (await a.markets(second)).get(second[0]?.id ?? "");
      const handicaps = Array.isArray(raw) ? raw.filter((m) => /handicap|przewaga/i.test(m.name) && !/kw|po[lł]/i.test(m.name)).map((m) => m.name + ": " + m.outcomes.map((o) => o.labels.filter(Boolean).join("/") + "@" + o.odds).join(" | ")) : [];
      return json({ sport: "nba", ...r.stats, sample: p.reads.map((x) => `${x.match.home_code}-${x.match.away_code} ${x.match.start} ` + x.prices.map((q) => `${q.pick}${q.line != null ? "[" + q.line + "]" : ""}=${q.price}`).join(" ")), errors: p.errors, missing: p.missing, handicaps, seen: r.seen.slice(0, 40) });
    }
    if (url.pathname === "/nba/sync" && request.method === "POST") {
      if (!env.SYNC_TOKEN || request.headers.get("authorization") !== "Bearer " + env.SYNC_TOKEN) return json({ error: "unauthorized" }, 401);
      if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true" || !env.HYPERDRIVE) return json({ error: "writes_disabled" }, 503);
      const refs = validNbaRefs((await request.json() as { matches?: unknown })?.matches); const r = await read(a, refs);
      let saved = { matches: 0, prices: 0, changed: 0 };
      if (r.reads.length) {
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        await connectProviderDatabase(client, env, a.role);
        try {
          const row = (await client.query("SELECT * FROM public.nba_save_odds($1, $2::jsonb)", [a.provider, JSON.stringify(r.reads)])).rows[0] ?? {};
          saved = { matches: Number(row.matches ?? 0), prices: Number(row.prices ?? 0), changed: Number(row.changed ?? 0) };
        } finally { await client.end().catch(() => {}); }
      }
      return json({ sport: "nba", provider: a.provider, requested: refs.length, read: r.reads.length, ...saved, incomplete: r.missing.length, errors: r.errors });
    }
    return json({ error: "not_found" }, 404);
  } catch (e) {
    console.error(JSON.stringify({ event: "nba_request_failed", provider: a.provider, path: url.pathname, error: text(e) }));
    return json({ error: text(e), provider: a.provider }, 502);
  }
}
