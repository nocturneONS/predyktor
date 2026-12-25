// Unibet.fr: zwykłe strony ofert. Lista ligi, potem strona każdego meczu.
import type { RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";
import type { League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { base, polite } from "./http";
import { parseEvents, parseMarkets, toRawMarkets } from "./unibet-page";

const get = polite("unibet_fr"), SITE = "https://www.unibet.fr";
/** Strona sportu pokazuje tylko 50 najbliższych meczów, dlatego pytamy o ligi. */
const FOOTBALL = ["/sport/football", ...["angleterre/premier-league", "allemagne/bundesliga-1", "espagne/laliga", "france/ligue-1-mcdonalds", "italie/serie-a"].map((x) => "/paris-football/" + x)], US: Record<League, string> = { nba: "/paris-basketball/usa/nba", nhl: "/paris-hockey-sur-glace/etats-unis/nhl" };
const EMPTY = '<script id="sport-main-jsonLd">[]</script>'; // liga bez meczów nie ma strony
const paths = new Map<string, string>(); // numer meczu → adres; zapis kursów dostaje sam numer
async function discover(pages: string[]) {
  const matches = new Map<string, RawMatch>();
  for (const p of pages) for (const e of parseEvents(await get(SITE + p).catch((x) => { if (/ (404|410)$/.test(String(x)) && p !== pages[0]) return EMPTY; throw x; }))) { paths.set(e.id, e.path); matches.set(e.id, e); }
  const list = [...matches.values()]; return { matches: list, seen: [...new Set(list.map((m) => m.country + ": " + m.tournament + " " + (paths.get(m.id) ?? "").split("/").slice(1, 4).join("/")))] };
}
const markets = (pages: string[], sport: "football" | League) => async (list: Array<{ id: string }>) => {
  if (list.some((m) => !paths.has(m.id))) await discover(pages);
  return oneByOne(list, async (m) => { const p = paths.get(m.id); if (!p) throw new Error("not_in_offer"); return toRawMarkets(parseMarkets(await get(SITE + p)), sport); });
};
export const unibetFootball: FootballAdapter = { ...base("unibet_fr"), discover: () => discover(FOOTBALL), markets: markets(FOOTBALL, "football") };
export const unibetUs = (league: League): NbaAdapter => ({ ...base("unibet_fr"), discover: () => discover([US[league]]), markets: markets([US[league]], league) });
/** Adresy lig z menu strony; tylko do ustalenia listy. */
export async function unibetLinks() {
  const h = await get(SITE + "/sport/football"); return { links: [...new Set([...h.matchAll(/href="(\/paris-football\/[a-z0-9-]+\/[a-z0-9-]+)"/g)].map((m) => m[1]!))].sort() };
}
