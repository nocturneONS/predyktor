// Trasy NBA, NHL, NFL i Euroligi wspólne dla wszystkich bukmacherów: /nba|nhl|nfl|euroleague/discover, /preview (tylko odczyt), POST /sync.
import { Client } from "pg";
import { connectProviderDatabase, type ProviderDbRole, type ProviderDbRoleEnv } from "./provider-db-role";
import type { RawMarket, RawMatch } from "./football";
import { readNhl, type NhlPrice } from "./nhl";
import { readNfl, type NflPrice } from "./nfl";
import { playerLines, type PlayerLines } from "./players";
import { isLeague, nbaMatch, readNba, teamCode, type League, validNbaRefs, type NbaMatch, type NbaPrice } from "./nba";

export type NbaAdapter = {
  provider: string; role: ProviderDbRole;
  discover(): Promise<{ matches: RawMatch[]; seen: string[] }>;
  markets(matches: NbaMatch[]): Promise<Map<string, RawMarket[] | Error>>;
  /** Rynki zawodników, gdy bukmacher trzyma je poza widokiem meczu. */
  players?(match: NbaMatch): Promise<RawMarket[]>;
  /** Jedna kategoria rynków, gdy bukmacher trzyma kwarty i zakłady łączone poza widokiem meczu (Betclic). */
  category?(match: NbaMatch, code: string): Promise<RawMarket[]>;
};
type Env = ProviderDbRoleEnv & { HYPERDRIVE?: { connectionString: string }; PROVIDER_MODE?: string; WRITE_ENABLED?: string; SYNC_TOKEN?: string };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 250);

async function discover(a: NbaAdapter, league: League) {
  const now = Date.now(); const { matches, seen } = await a.discover();
  const events: NbaMatch[] = []; const pairs = new Set<string>();
  for (const raw of matches) { const m = nbaMatch(raw, now, league); if (!m) continue; const k = [m.home_code, m.away_code, m.start.slice(0, 10)].join("|"); if (!pairs.has(k)) { pairs.add(k); events.push(m); } }
  events.sort((x, y) => x.start.localeCompare(y.start));
  // Mecze właściwej ligi z nazwą, której nie znamy: widać je w podglądzie, żeby nie znikały po cichu.
  const unknown = matches.filter((m) => isLeague(m.tournament, league) && (!teamCode(m.home, league) || !teamCode(m.away, league))).map((m) => `${m.home} - ${m.away}`).slice(0, 10);
  return { stats: { provider: a.provider, raw_events: matches.length, matches: events.length, ...(unknown.length ? { unknown } : {}) }, seen, events };
}
async function read(a: NbaAdapter, matches: NbaMatch[], league: League) {
  const got = await a.markets(matches); const reads: Array<{ match: NbaMatch; prices: Array<NbaPrice | NhlPrice | NflPrice> }> = []; const errors: string[] = []; const missing: string[] = []; const players = new Map<string, PlayerLines>();
  for (const match of matches) {
    const markets = got.get(match.id) ?? new Error("not_read");
    if (markets instanceof Error) { errors.push(match.id + ": " + text(markets)); continue; }
    const r = league === "nba" ? readNba(markets, match) : league === "nfl" || league === "euroleague" ? readNfl(markets, match, league) : readNhl(markets, match); reads.push({ match, prices: r.prices });
    // Linie zawodników są dodatkiem: ich błąd nie może zabrać kursów meczu.
    if (league !== "euroleague") try { const lines = playerLines([...markets, ...(league === "nba" && a.players ? await a.players(match) : [])], league); if (Object.keys(lines).length) players.set(match.id, lines); }
    catch (e) { console.warn(JSON.stringify({ event: league + "_players_failed", provider: a.provider, match: match.id, error: text(e) })); }
    const full = league === "nhl" ? 9 : 6;
    if (r.prices.filter((p) => !/_(over|under)$|^q1_/.test(p.pick)).length < full) missing.push(`${match.id} ${match.home} - ${match.away} (${r.prices.length}/${full}, rynki ${markets.length}): ${r.hints.join(" ;; ").slice(0, 2500)}`);
  }
  if (missing.length) console.warn(JSON.stringify({ event: league + "_markets_missing", provider: a.provider, missing: missing.map((m) => m.slice(0, 500)) }));
  return { reads, errors, missing, players };
}

export async function nbaRoutes(request: Request, url: URL, env: Env, adapter: (league: League) => NbaAdapter): Promise<Response | null> {
  const [, first, action] = url.pathname.split("/"); if (first !== "nba" && first !== "nhl" && first !== "nfl" && first !== "euroleague") return null;
  const league: League = first, a = adapter(league);
  try {
    if (action === "discover" && request.method === "GET") { const r = await discover(a, league); return json({ sport: league, ...r.stats, events: r.events }); }
    if (action === "preview" && request.method === "GET") {
      const r = await discover(a, league); const p = await read(a, r.events.slice(0, 3), league);
      return json({ sport: league, ...r.stats, sample: p.reads.map((x) => `${x.match.home_code}-${x.match.away_code} ${x.match.start} ` + x.prices.map((q) => `${q.pick}${q.line != null ? "[" + q.line + "]" : ""}=${q.price}`).join(" ")), errors: p.errors, missing: p.missing, seen: r.seen.slice(0, 40) });
    }
    // Nazwy rynków w najbliższym meczu (tylko odczyt): sprawdzenie, jak bukmacher podpisuje kwarty i zakłady łączone.
    if (action === "names" && request.method === "GET") {
      const r = await discover(a, league), m = r.events[0]; if (!m) return json({ sport: league, provider: a.provider, matches: 0 });
      const got = (await a.markets([m])).get(m.id) ?? new Error("not_read"); if (got instanceof Error) return json({ sport: league, provider: a.provider, error: text(got) }, 502);
      const codes = a.category ? (url.searchParams.get("codes") ?? "").split(",").filter((c) => /^ca_[a-z_]{3,24}$/.test(c)).slice(0, 8) : [];
      const all = [...got]; for (const c of codes) all.push(...(await a.category!(m, c)).map((x) => ({ ...x, name: c + ": " + x.name })));
      const q = (url.searchParams.get("q") ?? "").toLowerCase().slice(0, 40);
      const names = [...new Set(all.map((x) => x.name))];
      return json({ sport: league, provider: a.provider, match: `${m.home_code}-${m.away_code}`, markets: all.length, names: q ? undefined : names.slice(0, 400),
        found: q ? all.filter((x) => x.name.toLowerCase().includes(q)).slice(0, 25).map((x) => ({ name: x.name, line: x.line ?? null, outcomes: x.outcomes.slice(0, 6).map((o) => o.labels.filter(Boolean).join(" / ") + " @ " + o.odds) })) : undefined });
    }
    // Podgląd linii zawodników w najbliższym meczu; tylko odczyt, bez zapisu.
    if (action === "players" && request.method === "GET") {
      const r = await discover(a, league), m = r.events[Math.min(r.events.length - 1, Number(url.searchParams.get("n")) || 0)]; if (!m) return json({ sport: league, provider: a.provider, matches: 0 });
      const p = await read(a, [m], league), lines = p.players.get(m.id) ?? {};
      return json({ sport: league, provider: a.provider, match: `${m.home_code}-${m.away_code}`, count: Object.keys(lines).length, errors: p.errors, lines });
    }
    if (action === "sync" && request.method === "POST") {
      if (!env.SYNC_TOKEN || request.headers.get("authorization") !== "Bearer " + env.SYNC_TOKEN) return json({ error: "unauthorized" }, 401);
      if (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true" || !env.HYPERDRIVE) return json({ error: "writes_disabled" }, 503);
      const refs = validNbaRefs((await request.json() as { matches?: unknown })?.matches, league); const r = await read(a, refs, league);
      let saved = { matches: 0, prices: 0, changed: 0 }, players = 0;
      if (r.reads.length) {
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        await connectProviderDatabase(client, env, a.role);
        try {
          const row = (await client.query(`SELECT * FROM public.${league}_save_odds($1, $2::jsonb)`, [a.provider, JSON.stringify(r.reads)])).rows[0] ?? {};
          saved = { matches: Number(row.matches ?? 0), prices: Number(row.prices ?? 0), changed: Number(row.changed ?? 0) };
          if (r.players.size) try {
            await client.query(`INSERT INTO public.${league}_player_lines AS t (provider, provider_match_id, open, current)
              SELECT $1, x.key, x.value, x.value FROM jsonb_each($2::jsonb) x
              ON CONFLICT (provider, provider_match_id) DO UPDATE SET open = excluded.current || t.open, current = excluded.current, checked_at = now()`, [a.provider, JSON.stringify(Object.fromEntries(r.players))]);
            players = [...r.players.values()].reduce((s, l) => s + Object.keys(l).length, 0);
          } catch (e) { console.error(JSON.stringify({ event: league + "_players_save_failed", provider: a.provider, error: text(e) })); }
        } finally { await client.end().catch(() => {}); }
      }
      return json({ sport: league, provider: a.provider, requested: refs.length, read: r.reads.length, ...saved, players, incomplete: r.missing.length, errors: r.errors });
    }
    return json({ error: "not_found" }, 404);
  } catch (e) {
    console.error(JSON.stringify({ event: league + "_request_failed", provider: a.provider, path: url.pathname, error: text(e) }));
    return json({ error: text(e), provider: a.provider }, 502);
  }
}
