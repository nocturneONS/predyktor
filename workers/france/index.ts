// Francuscy bukmacherzy we wspólnej partii kursów: /<firma>/<sport>/discover|preview|names (odczyt), POST …/sync i …/sync-all (zapis).
import { FOOTBALL_PAGE, footballDetail, footballPage, leaguePage, tennisPage, type BetclicEnv } from "../betclic/client";
import { betclicFootball } from "../betclic/football";
import { betclicNba } from "../betclic/nba";
import { footballRoutes, type FootballAdapter } from "../shared/football-routes";
import type { League } from "../shared/nba";
import { nbaRoutes, type NbaAdapter } from "../shared/nba-routes";
import type { ProviderDbRoleEnv } from "../shared/provider-db-role";
import { tennisRoutes, type TennisAdapter } from "../shared/tennis-routes";
import { bet365 } from "./bet365";
import { betclicFr, betclicTennis } from "./betclic";
import { bwin } from "./bwin";
import { unibetFootball, unibetHtml, unibetTennis, unibetUs } from "./unibet";
import { winamaxFootball, winamaxTennis, winamaxUs } from "./winamax";

type Env = Partial<BetclicEnv> & ProviderDbRoleEnv & { HYPERDRIVE?: { connectionString: string }; PROVIDER_MODE?: string; WRITE_ENABLED?: string; SYNC_TOKEN?: string; MOVIODDS_API_KEY?: string; NEON_DATABASE_URL?: string; BWIN_ACCESS_ID?: string };
type Book = { football: FootballAdapter; us: (league: League) => NbaAdapter; tennis?: TennisAdapter };
const kept = new Map<string, Book>(); // jedna pamięć pobranej listy na instancję Workera
const keep = (name: string, make: () => Book) => { const b = kept.get(name) ?? make(); kept.set(name, b); return b; };
function book(name: string, env: Env, league: string | null): Book | null {
  if (name === "winamax") return { football: winamaxFootball, us: winamaxUs, tennis: winamaxTennis };
  if (name === "unibet") return { football: unibetFootball(league), us: unibetUs, tennis: unibetTennis };
  if (name === "bet365") return keep(name, () => bet365(env.MOVIODDS_API_KEY));
  if (name === "bwin") return keep(name, () => bwin(env.BWIN_ACCESS_ID));
  if (name === "betclic" && env.EGRESS) {
    const e: BetclicEnv = { EGRESS: env.EGRESS, BETCLIC_LOCALE: "fr", BETCLIC_COUNTRY: "FR", BETCLIC_APP_VERSION: env.BETCLIC_APP_VERSION };
    return { football: betclicFootball((o) => footballPage(e, o), FOOTBALL_PAGE, (id, code) => footballDetail(e, id, code, true), betclicFr), us: (l) => betclicNba((o) => leaguePage(e, o, l), FOOTBALL_PAGE, (id, code) => footballDetail(e, id, code, true), l, betclicFr),
      tennis: betclicTennis((o) => tennisPage(e, o), FOOTBALL_PAGE, (id, code) => footballDetail(e, id, code, true)) };
  }
  return null;
}
const fail = (e: unknown, status = 502) => Response.json({ error: String(e instanceof Error ? e.message : e).slice(0, 250) }, { status });

export default {
  async fetch(request: Request, secrets: Env): Promise<Response> {
    // Połączenie z sekretu Workera (konto tylko dla firm _fr); wspólne trasy czytają je pod nazwą HYPERDRIVE.
    const env: Env = secrets.NEON_DATABASE_URL && !secrets.HYPERDRIVE ? { ...secrets, HYPERDRIVE: { connectionString: secrets.NEON_DATABASE_URL } } : secrets;
    const url = new URL(request.url), [, name = "", ...rest] = url.pathname.split("/"), [sport = "", action = ""] = rest;
    if (name === "health") return Response.json({ ok: true, country: "fr", writes: env.WRITE_ENABLED === "true" });
    if (request.method === "POST" ? !["sync", "sync-all"].includes(action) : request.method !== "GET") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    if (name === "unibet" && sport === "html" && env.WRITE_ENABLED !== "true") try { return Response.json(await unibetHtml(url.searchParams.get("league") ?? "", (url.searchParams.get("at") ?? "1 N 2").slice(0, 60))); } catch (e) { return fail(e); }
    const b = book(name, env, url.searchParams.get("league")); if (!b) return Response.json({ error: "not_found" }, { status: 404 });
    const call = async (path: string, init?: RequestInit) => {
      const u = new URL(path, url), r = new Request(u, init);
      return (await footballRoutes(r, u, env, b.football)) ?? (await nbaRoutes(r, u, env, b.us)) ?? (b.tennis ? await tennisRoutes(r, u, env, b.tennis) : null) ?? Response.json({ error: "not_found" }, { status: 404 });
    };
    if (action !== "sync-all") return call("/" + rest.join("/") + url.search, request.method === "POST" ? { method: "POST", headers: request.headers, body: await request.text() } : undefined);
    // Cała oferta jednym zapytaniem (bet365, bwin): lista i zapis w tej samej instancji, żeby nie pytać dostawcy przy każdej porcji.
    if (!env.SYNC_TOKEN || request.headers.get("authorization") !== "Bearer " + env.SYNC_TOKEN) return Response.json({ error: "unauthorized" }, { status: 401 });
    const list = await (await call(`/${sport}/discover`)).json() as { events?: unknown[]; error?: string }; if (!Array.isArray(list.events)) return fail(list.error ?? "discovery_failed");
    const sum = { sport, provider: name + "_fr", discovered: list.events.length, read: 0, prices: 0, changed: 0, incomplete: 0, errors: [] as string[] };
    for (let i = 0; i < list.events.length; i += 5) {
      const r = await (await call(`/${sport}/sync`, { method: "POST", headers: { authorization: "Bearer " + env.SYNC_TOKEN }, body: JSON.stringify({ matches: list.events.slice(i, i + 5) }) })).json() as Record<string, any>;
      if (r.error) { sum.errors.push(String(r.error).slice(0, 200)); if (sum.errors.length > 3) break; continue; }
      for (const k of ["read", "prices", "changed", "incomplete"] as const) sum[k] += Number(r[k] ?? 0); sum.errors.push(...(r.errors ?? []));
    }
    return Response.json({ ...sum, errors: sum.errors.slice(0, 20) });
  },
};
