// Francuscy bukmacherzy: na razie tylko podgląd (GET /<firma>/<sport>/discover|preview|names). Worker nie ma bazy, więc nic nie zapisuje.
import { FOOTBALL_PAGE, footballDetail, footballPage, leaguePage, type BetclicEnv } from "../betclic/client";
import { betclicFootball } from "../betclic/football";
import { betclicNba } from "../betclic/nba";
import { footballRoutes, type FootballAdapter } from "../shared/football-routes";
import type { League } from "../shared/nba";
import { nbaRoutes, type NbaAdapter } from "../shared/nba-routes";
import { betclicFr } from "./betclic";
import { bwin } from "./bwin";
import { unibetPreview } from "./unibet";
import { winamaxFootball, winamaxUs } from "./winamax";

type Env = Partial<BetclicEnv> & { BWIN_ACCESS_ID?: string };
type Book = { football: FootballAdapter; us: (league: League) => NbaAdapter };
let shared: { id: string | undefined; book: Book } | undefined; // jedna pamięć listy bwin na instancję
function book(name: string, env: Env): Book | null {
  if (name === "winamax") return { football: winamaxFootball, us: winamaxUs };
  if (name === "bwin") return (shared = shared?.id === env.BWIN_ACCESS_ID && shared ? shared : { id: env.BWIN_ACCESS_ID, book: bwin(env.BWIN_ACCESS_ID) }).book;
  if (name === "betclic" && env.EGRESS) {
    const e: BetclicEnv = { EGRESS: env.EGRESS, BETCLIC_LOCALE: "fr", BETCLIC_COUNTRY: "FR", BETCLIC_APP_VERSION: env.BETCLIC_APP_VERSION };
    return { football: betclicFootball((o) => footballPage(e, o), FOOTBALL_PAGE, (id, code) => footballDetail(e, id, code), betclicFr), us: (l) => betclicNba((o) => leaguePage(e, o, l), FOOTBALL_PAGE, (id, code) => footballDetail(e, id, code, true), l, betclicFr) };
  }
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "GET") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    const url = new URL(request.url), [, name = "", ...rest] = url.pathname.split("/");
    if (name === "health") return Response.json({ ok: true, country: "fr", writes: false });
    if (name === "unibet" && rest[1] === "preview") try { return Response.json(await unibetPreview(rest[0]!, Number(url.searchParams.get("n")) || 0)); } catch (e) { return Response.json({ error: String(e instanceof Error ? e.message : e).slice(0, 250) }, { status: 502 }); }
    const b = book(name, env); if (!b) return Response.json({ error: "not_found" }, { status: 404 });
    url.pathname = "/" + rest.join("/");
    return (await footballRoutes(request, url, {}, b.football)) ?? (await nbaRoutes(request, url, {}, b.us)) ?? Response.json({ error: "not_found" }, { status: 404 });
  },
};
