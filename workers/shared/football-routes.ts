// Trasy piłkarskie wspólne dla wszystkich bukmacherów: /football/discover, /football/preview (tylko odczyt), POST /football/sync.
import { Client } from "pg";
import { connectProviderDatabase, type ProviderDbRole, type ProviderDbRoleEnv } from "./provider-db-role";
import { HORIZON_MS, readPrices, saveFootballOdds, toMatch, validFootballRefs, type FootballMatch, type FootballRead, type RawMarket, type RawMatch } from "./football";

export type FootballAdapter = {
  provider: string; role: ProviderDbRole;
  /** Mecze z oferty (także spoza naszych lig) i lista widzianych lig do diagnostyki. */
  discover(): Promise<{ matches: RawMatch[]; seen: string[] }>;
  /** Rynki dla meczów; błąd jednego meczu nie blokuje pozostałych. */
  markets(matches: FootballMatch[]): Promise<Map<string, RawMarket[] | Error>>;
};
type Env = ProviderDbRoleEnv & { HYPERDRIVE?: { connectionString: string }; PROVIDER_MODE?: string; WRITE_ENABLED?: string; SYNC_TOKEN?: string };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 250);

/** Kolejno, mecz po meczu — dla bukmacherów z osobnym zapytaniem o każdy mecz. */
export async function oneByOne<M extends { id: string }>(matches: M[], get: (m: M) => Promise<RawMarket[]>) {
  const out = new Map<string, RawMarket[] | Error>();
  for (const m of matches) {
    try { out.set(m.id, await get(m)); } catch (e) { out.set(m.id, e instanceof Error ? e : new Error(String(e))); if (/\b(403|429)\b/.test(text(e))) break; }
  }
  return out;
}

async function discover(a: FootballAdapter) {
  const now = Date.now(); const { matches, seen } = await a.discover();
  const unique = new Map<string, FootballMatch>();
  for (const raw of matches) { const m = toMatch(raw, now, HORIZON_MS); if (m) unique.set(m.id, m); }
  // Ten sam mecz pod dwoma numerami (np. wersja promocyjna): nie wiemy, która cena jest właściwa — zostaje pierwszy.
  const events: FootballMatch[] = []; const pairs = new Set<string>(); let duplicates = 0;
  for (const m of unique.values()) { const k = [m.league, m.home, m.away].join("|"); if (pairs.has(k)) duplicates++; else { pairs.add(k); events.push(m); } }
  events.sort((x, y) => x.start.localeCompare(y.start));
  const leagues = Object.fromEntries([...new Set(events.map((m) => m.league))].sort().map((l) => [l, events.filter((m) => m.league === l).length]));
  const stats = { provider: a.provider, raw_events: matches.length, matches: events.length, duplicates, leagues };
  console.log(JSON.stringify({ event: "football_discovery", ...stats }));
  return { stats, seen, events };
}

async function read(a: FootballAdapter, matches: FootballMatch[]) {
  const got = await a.markets(matches);
  const reads: FootballRead[] = []; const errors: string[] = []; const ambiguous: string[] = []; const missing: string[] = [];
  for (const match of matches) {
    const markets = got.get(match.id) ?? new Error("not_read");
    if (markets instanceof Error) { errors.push(match.id + ": " + text(markets)); continue; }
    const r = readPrices(markets, match);
    reads.push({ match, prices: r.prices }); ambiguous.push(...r.ambiguous.map((p) => match.id + ":" + p));
    if (r.prices.length < 7) missing.push(`${match.id} ${match.home} - ${match.away} (${r.prices.length}/7, rynki ${markets.length}): ${r.hints.join(" ;; ").slice(0, 2500)}`);
  }
  if (missing.length) console.warn(JSON.stringify({ event: "football_markets_missing", provider: a.provider, missing: missing.map((m) => m.slice(0, 600)) }));
  return { reads, errors, ambiguous, missing };
}

export async function footballRoutes(request: Request, url: URL, env: Env, a: FootballAdapter): Promise<Response | null> {
  if (!url.pathname.startsWith("/football/")) return null;
  try {
    if (url.pathname === "/football/discover" && request.method === "GET") {
      const r = await discover(a);
      return json({ sport: "football", ...r.stats, seen: r.seen, events: r.events });
    }
    if (url.pathname === "/football/preview" && request.method === "GET") {
      const r = await discover(a); const first = new Map(r.events.map((m) => [m.league, m] as const).reverse());
      const p = await read(a, [...first.values()].slice(0, 4));
      return json({ sport: "football", ...r.stats, sample: p.reads, errors: p.errors, ambiguous: p.ambiguous, missing: p.missing, seen: r.seen.slice(0, 200) });
    }
    // Nazwy rynków jednego meczu (tylko odczyt): sprawdzenie, jak bukmacher je podpisuje.
    if (url.pathname === "/football/names" && request.method === "GET") {
      const m = (await discover(a)).events[0]; if (!m) return json({ sport: "football", provider: a.provider, matches: 0 });
      const got = (await a.markets([m])).get(m.id) ?? new Error("not_read"); if (got instanceof Error) throw got;
      const q = (url.searchParams.get("q") ?? "").toLowerCase().slice(0, 40);
      return json({ sport: "football", provider: a.provider, match: m.home + " - " + m.away, markets: got.length, found: got.filter((x) => x.name.toLowerCase().includes(q)).slice(0, 60).map((x) => ({ name: x.name, outcomes: x.outcomes.slice(0, 6).map((o) => o.labels.filter(Boolean).join(" / ") + " @ " + o.odds) })) });
    }
    if (url.pathname === "/football/sync" && request.method === "POST") {
      if (!env.SYNC_TOKEN || request.headers.get("authorization") !== "Bearer " + env.SYNC_TOKEN) return json({ error: "unauthorized" }, 401);
      if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true" || !env.HYPERDRIVE) return json({ error: "writes_disabled" }, 503);
      const body = await request.json() as { matches?: unknown };
      const refs = validFootballRefs(body?.matches); const r = await read(a, refs);
      let saved = { matches: 0, prices: 0, changed: 0 };
      if (r.reads.length) {
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        await connectProviderDatabase(client, env, a.role);
        try { saved = await saveFootballOdds(client, a.provider, r.reads); } finally { await client.end().catch(() => {}); }
      }
      return json({ sport: "football", provider: a.provider, requested: refs.length, read: r.reads.length, ...saved, incomplete: r.missing.length, missing_markets: r.missing.slice(0, 1), ambiguous: r.ambiguous, errors: r.errors });
    }
    return json({ error: "not_found" }, 404);
  } catch (e) {
    console.error(JSON.stringify({ event: "football_request_failed", provider: a.provider, path: url.pathname, error: text(e) }));
    return json({ error: text(e), provider: a.provider }, 502);
  }
}
