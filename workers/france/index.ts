// Francuscy bukmacherzy: na razie tylko podgląd (GET /<firma>/<sport>/discover|preview|names). Worker nie ma bazy, więc nic nie zapisuje.
import { FOOTBALL_PAGE, footballDetail, footballPage, leaguePage, type BetclicEnv } from "../betclic/client";
import { betclicFootball } from "../betclic/football";
import { betclicNba } from "../betclic/nba";
import { footballRoutes, type FootballAdapter } from "../shared/football-routes";
import type { League } from "../shared/nba";
import { nbaRoutes, type NbaAdapter } from "../shared/nba-routes";
import { betclicFr } from "./betclic";
import { unibetFootball, unibetHtml, unibetUs } from "./unibet";
import { winamaxFootball, winamaxUs } from "./winamax";

type Env = Partial<BetclicEnv>;
type Book = { football: FootballAdapter; us: (league: League) => NbaAdapter };
function book(name: string, env: Env, league: string | null): Book | null {
  if (name === "winamax") return { football: winamaxFootball, us: winamaxUs };
  if (name === "unibet") return { football: unibetFootball(league), us: unibetUs };
  if (name === "betclic" && env.EGRESS) {
    const e: BetclicEnv = { EGRESS: env.EGRESS, BETCLIC_LOCALE: "fr", BETCLIC_COUNTRY: "FR", BETCLIC_APP_VERSION: env.BETCLIC_APP_VERSION };
    return { football: betclicFootball((o) => footballPage(e, o), FOOTBALL_PAGE, (id, code) => footballDetail(e, id, code, true), betclicFr), us: (l) => betclicNba((o) => leaguePage(e, o, l), FOOTBALL_PAGE, (id, code) => footballDetail(e, id, code, true), l, betclicFr) };
  }
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "GET") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    const url = new URL(request.url), [, name = "", ...rest] = url.pathname.split("/");
    if (name === "health") return Response.json({ ok: true, country: "fr", writes: false });
    if (name === "unibet" && rest[0] === "html") try { return Response.json(await unibetHtml(url.searchParams.get("league") ?? "", (url.searchParams.get("at") ?? "1 N 2").slice(0, 60))); } catch (e) { return Response.json({ error: String(e instanceof Error ? e.message : e).slice(0, 250) }); }
    const b = book(name, env, url.searchParams.get("league")); if (!b) return Response.json({ error: "not_found" }, { status: 404 });
    url.pathname = "/" + rest.join("/");
    return (await footballRoutes(request, url, {}, b.football)) ?? (await nbaRoutes(request, url, {}, b.us)) ?? Response.json({ error: "not_found" }, { status: 404 });
  },
};
