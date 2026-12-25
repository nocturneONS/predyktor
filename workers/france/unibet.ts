// Unibet.fr: zwykłe strony ofert. Lista ligi, potem strona każdego meczu.
import type { RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";
import type { League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { base, polite } from "./http";
import { parseEvents, parseMarkets, toRawMarkets } from "./unibet-page";

const get = polite("unibet_fr", 1000), SITE = "https://www.unibet.fr";
/** Strona sportu pokazuje tylko 50 najbliższych meczów, dlatego pytamy o ligi. */
const FOOTBALL = ["angleterre/premier-league", "angleterre/championship", "ecosse/d1-ecosse", "belgique/d1-belgique", "pays-bas/d1-pays-bas", "portugal/d1-portugal", "turquie/d1-turquie", "grece/d1-grece", "allemagne/bundesliga-1", "espagne/laliga", "france/ligue-1-mcdonalds", "italie/serie-a"].map((x) => "/paris-football/" + x), US: Record<League, string> = { nba: "/paris-basketball/usa/nba", nhl: "/paris-hockey-sur-glace/etats-unis/nhl" };
const paths = new Map<string, string>(); // numer meczu → adres; zapis kursów dostaje sam numer
const recent = new Map<string, { at: number; value: { matches: RawMatch[]; seen: string[] } }>(); // lista z ostatnich 5 minut: dwanaście stron lig to ok. 12 sekund
async function discover(pages: string[]) {
  const key = pages.join(), hit = recent.get(key); if (hit && Date.now() - hit.at < 300_000) return hit.value;
  const value = await load(pages); recent.set(key, { at: Date.now(), value }); return value;
}
async function load(pages: string[]) {
  const matches = new Map<string, RawMatch>();
  for (const p of pages) for (const e of await get(SITE + p).then(parseEvents).catch((x) => { if (p !== pages[0] && /( 404| 410|brak listy meczów w stronie)$/.test(String(x))) return []; throw x; })) { paths.set(e.id, e.path); matches.set(e.id, e); }
  const list = [...matches.values()]; return { matches: list, seen: [...new Set(list.map((m) => m.country + ": " + m.tournament + " " + (paths.get(m.id) ?? "").split("/").slice(1, 4).join("/")))] };
}
const markets = (pages: string[], sport: "football" | League) => async (list: Array<{ id: string }>) => {
  if (list.some((m) => !paths.has(m.id))) await discover(pages);
  return oneByOne(list, async (m) => { const p = paths.get(m.id); if (!p) throw new Error("not_in_offer"); return toRawMarkets(parseMarkets(await get(SITE + p)), sport); });
};
/** Podgląd może objąć jedną ligę z listy: szybciej i z mniejszą liczbą zapytań. */
export const unibetFootball = (only: string | null): FootballAdapter => { const pages = only ? FOOTBALL.filter((p) => p.endsWith("/" + only)) : FOOTBALL; return { ...base("unibet_fr"), discover: () => discover(pages), markets: markets(pages, "football") }; };
export const unibetUs = (league: League): NbaAdapter => ({ ...base("unibet_fr"), discover: () => discover([US[league]]), markets: markets([US[league]], league) });
/** Budowa strony pierwszego meczu ligi od podanego tekstu; tylko podgląd, bez grafik i skryptów. */
export async function unibetHtml(league: string, at: string) {
  const page = FOOTBALL.find((p) => p.endsWith("/" + league)) ?? FOOTBALL[0]!, e = parseEvents(await get(SITE + page))[0]; if (!e) return { html: null };
  const h = (await get(SITE + e.path)).replace(/<(script|style|svg)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, "").replace(/\s(_ng\w+-[\w-]+|aria-(?!disabled)\w+|role|type|style|title)="[^"]*"/g, "").replace(/\s+/g, " "), i = h.indexOf(at);
  return { path: e.path, at: i, html: i < 0 ? null : h.slice(Math.max(0, i - 500), i + 1800) };
}
