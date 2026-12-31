// Bukmacherzy spoza Polski (Niemcy, Hiszpania, Włochy): jeden kod, osobny Worker, konto bazy i token na firmę (BOOK w pliku wrangler).
// /<sport>/discover|preview|names (odczyt), POST /<sport>/sync i /<sport>/sync-all (zapis z tokenem).
import { footballRoutes, type FootballAdapter } from "../shared/football-routes";
import type { League } from "../shared/nba";
import { nbaRoutes, type NbaAdapter } from "../shared/nba-routes";
import type { ProviderDbRole, ProviderDbRoleEnv } from "../shared/provider-db-role";
import { tennisRoutes, type TennisAdapter } from "../shared/tennis-routes";
import { bet365, headers as movi, ORIGIN as MOVIODDS } from "./bet365";
import { betano, ORIGIN as BETANO } from "./betano";
import { betway, ORIGIN as BETWAY } from "./betway";
import { polite, type Fetcher, type Get } from "./http";
import { land } from "./names";
import { GAP_US, ORIGIN as POLYMARKET, polymarket } from "./polymarket";
import { PLACARD, playtech, SOLVERDE } from "./playtech";
import { headers as sbHeaders, ORIGIN as SPORTINGBET, sportingbet } from "./sportingbet";
import { fanatics, GAP_FAN, ORIGIN as FANATICS } from "./fanatics";
import { GAP_ES, ORIGIN as WILLIAMHILL, williamhill } from "./williamhill";
import { ORIGIN as WINAMAX, winamax } from "./winamax";

export type Book = { football: FootballAdapter; us: (league: League) => NbaAdapter; tennis?: TennisAdapter };
export type Env = ProviderDbRoleEnv & { BOOK?: string; EGRESS?: Fetcher; HYPERDRIVE?: { connectionString: string }; PROVIDER_MODE?: string; WRITE_ENABLED?: string; SYNC_TOKEN?: string; NEON_DATABASE_URL?: string; SPORTINGBET_ACCESS_ID?: string; MOVIODDS_API_KEY?: string };
type Base = { provider: string; role: ProviderDbRole };
const BOOKS: Record<string, [string, (get: Get, base: Base, env: Env) => Book, ((env: Env) => Record<string, string>)?, number?]> = { winamax: [WINAMAX, winamax], betano: [BETANO, betano], betway: [BETWAY, betway], sportingbet: [SPORTINGBET, sportingbet, () => sbHeaders], bet365: [MOVIODDS, bet365, movi], williamhill: [WILLIAMHILL, williamhill, undefined, GAP_ES], polymarket: [POLYMARKET, polymarket, undefined, GAP_US], fanatics: [FANATICS, fanatics, undefined, GAP_FAN], placard: [PLACARD, playtech(PLACARD)], solverde: [SOLVERDE, playtech(SOLVERDE)] };
let kept: { name: string; book: Book } | null = null; // jedna pamięć i jedna kolejka zapytań na instancję
function book(env: Env): Book | null {
  const name = env.BOOK ?? ""; if (!Object.hasOwn(BOOKS, name) || !env.EGRESS) return null; if (kept?.name === name) return kept.book;
  const [origin, make, extra, gap] = BOOKS[name]!, id = `${name}_${land(name)}`, b = make(polite(id, origin, env.EGRESS, gap, extra?.(env)), { provider: id, role: `predyktor_${id}_ingest` as ProviderDbRole }, env); kept = { name, book: b }; return b;
}
const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { "cache-control": "no-store" } });
export default {
  async fetch(request: Request, secrets: Env): Promise<Response> {
    // Połączenie z sekretu Workera; wspólne trasy czytają je pod nazwą HYPERDRIVE.
    const env: Env = secrets.NEON_DATABASE_URL && !secrets.HYPERDRIVE ? { ...secrets, HYPERDRIVE: { connectionString: secrets.NEON_DATABASE_URL } } : secrets;
    const url = new URL(request.url), [, sport = "", action = ""] = url.pathname.split("/");
    if (sport === "health") return json({ ok: true, country: land(env.BOOK ?? ""), book: env.BOOK, writes: env.WRITE_ENABLED === "true" && env.PROVIDER_MODE === "write" });
    const ok = !!env.SYNC_TOKEN && request.headers.get("authorization") === "Bearer " + env.SYNC_TOKEN;
    // Każde wejście pyta bukmachera, więc także odczyt wymaga tokenu.
    if (!ok) return json({ error: "unauthorized" }, 401);
    if (request.method === "POST" ? !["sync", "sync-all"].includes(action) : request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const b = book(env); if (!b) return json({ error: "not_configured" }, 503);
    const call = async (path: string, init?: RequestInit) => { const u = new URL(path, url), r = new Request(u, init); return (await footballRoutes(r, u, env, b.football)) ?? (await nbaRoutes(r, u, env, b.us)) ?? (b.tennis ? await tennisRoutes(r, u, env, b.tennis) : null) ?? json({ error: "not_found" }, 404); };
    // Podgląd do dopisywania nazw: wszystkie rynki pierwszego meczu, tylko odczyt.
    if (action === "raw") {
      const list = await (await call(`/${sport}/discover`)).json() as { events?: any[]; error?: string }, m = list.events?.[0]; if (!m) return json({ sport, matches: 0, error: list.error });
      const a = sport === "football" ? b.football : sport === "tennis" ? b.tennis : b.us(sport as League), got = (await a?.markets([m] as any))?.get(m.id); if (!got || got instanceof Error) return json({ sport, error: String(got) }, 502);
      return json({ sport, match: m, markets: got.slice(0, 150).map((x) => ({ name: x.name, line: x.line, outcomes: x.outcomes.slice(0, 6).map((o) => o.labels.join(" / ") + " @ " + o.odds) })) });
    }
    const auth = { authorization: "Bearer " + env.SYNC_TOKEN };
    if (action !== "sync-all") return call(url.pathname + url.search, request.method === "POST" ? { method: "POST", headers: auth, body: await request.text() } : undefined);
    // Cała oferta w kilku zapytaniach (Betway, Sportingbet, bet365): lista i zapis w tej samej instancji, żeby nie pobierać strony przy każdej porcji.
    const list = await (await call(`/${sport}/discover`)).json() as { events?: unknown[]; error?: string }; if (!Array.isArray(list.events)) return json({ error: list.error ?? "discovery_failed" }, 502);
    const sum = { sport, provider: b.football.provider, discovered: list.events.length, read: 0, prices: 0, changed: 0, incomplete: 0, errors: [] as string[] };
    for (let i = 0; i < list.events.length; i += 5) {
      const r = await (await call(`/${sport}/sync`, { method: "POST", headers: auth, body: JSON.stringify({ matches: list.events.slice(i, i + 5) }) })).json() as Record<string, any>;
      if (r.error) { sum.errors.push(String(r.error).slice(0, 200)); if (sum.errors.length > 3) break; continue; }
      for (const k of ["read", "prices", "changed", "incomplete"] as const) sum[k] += Number(r[k] ?? 0); sum.errors.push(...(r.errors ?? []));
    }
    return json({ ...sum, errors: sum.errors.slice(0, 20) });
  },
};
