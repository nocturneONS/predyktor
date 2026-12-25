// Unibet.fr: zwykłe strony ofert. Lista ligi, potem strona każdego meczu.
import type { FootballMatch, RawMarket, RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";
import type { League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import type { TennisAdapter } from "../shared/tennis-routes";
import { base, polite } from "./http";
import type { TennisMatch } from "../shared/tennis-book";
import { unibetTennisMarkets } from "./tennis-map";
import { parseEvents, parseMarkets, toRawMarkets, type UnibetMarket } from "./unibet-page";

const get = polite("unibet_fr", 1000), SITE = "https://www.unibet.fr";
/** Strona sportu pokazuje tylko 50 najbliższych meczów, dlatego pytamy o ligi. Kod ligi pozwala przy zapisie odpytać tylko właściwą stronę. */
const LEAGUE: Record<string, string> = { E0: "angleterre/premier-league", E1: "angleterre/championship", SC0: "ecosse/d1-ecosse", B1: "belgique/d1-belgique", N1: "pays-bas/d1-pays-bas", P1: "portugal/liga-portugal", T1: "turquie/d1-turquie", G1: "grece/d1-grece", D1: "allemagne/bundesliga-1", SP1: "espagne/laliga", F1: "france/ligue-1-mcdonalds", I1: "italie/serie-a" };
const FOOTBALL = Object.values(LEAGUE).map((x) => "/paris-football/" + x), US: Record<League, string> = { nba: "/paris-basketball/usa/nba", nhl: "/paris-hockey-sur-glace/etats-unis/nhl" }, TENNIS = "/paris-tennis";
const paths = new Map<string, string>(); // numer meczu → adres; zapis kursów dostaje sam numer
const recent = new Map<string, { at: number; list: RawMatch[] }>(); // strona ligi z ostatnich 5 minut
async function league(p: string, optional: boolean): Promise<RawMatch[]> {
  const hit = recent.get(p); if (hit && Date.now() - hit.at < 300_000) return hit.list;
  const list = await get(SITE + p).then(parseEvents).catch((x) => { if (optional && /( 404| 410|brak listy meczów w stronie)$/.test(String(x))) return []; throw x; }); // liga bez meczów nie ma strony
  for (const e of list) paths.set(e.id, e.path); recent.set(p, { at: Date.now(), list }); return list;
}
async function discover(pages: string[]) {
  const matches = new Map<string, RawMatch>(); for (const p of pages) for (const e of await league(p, pages.length > 1)) matches.set(e.id, e);
  const list = [...matches.values()]; return { matches: list, seen: [...new Set(list.map((m) => m.country + ": " + m.tournament + " " + (paths.get(m.id) ?? "").split("/").slice(1, 4).join("/")))] };
}
const markets = <M extends { id: string }>(pagesOf: (m: M) => string, read: (rows: UnibetMarket[], m: M) => RawMarket[]) => (list: M[]) => oneByOne(list, async (m) => {
  if (!paths.has(m.id)) await league(pagesOf(m), true);
  const p = paths.get(m.id); if (!p) throw new Error("not_in_offer"); return read(parseMarkets(await get(SITE + p)), m);
});
/** Podgląd może objąć jedną ligę z listy: szybciej i z mniejszą liczbą zapytań. */
export const unibetFootball = (only: string | null): FootballAdapter => ({ ...base("unibet_fr"), discover: () => discover(only ? FOOTBALL.filter((p) => p.endsWith("/" + only)) : FOOTBALL), markets: markets((m: FootballMatch) => "/paris-football/" + LEAGUE[m.league], (r) => toRawMarkets(r, "football")) });
export const unibetUs = (l: League): NbaAdapter => ({ ...base("unibet_fr"), discover: () => discover([US[l]]), markets: markets(() => US[l], (r) => toRawMarkets(r, l)) });
export const unibetTennis: TennisAdapter = { ...base("unibet_fr"), discover: () => discover([TENNIS]), markets: markets(() => TENNIS, (r, m: TennisMatch) => unibetTennisMarkets(r, m)) };
/** Budowa strony pierwszego meczu ligi od podanego tekstu; tylko podgląd, bez grafik i skryptów. */
export async function unibetHtml(league: string, at: string) {
  const page = FOOTBALL.find((p) => p.endsWith("/" + league)) ?? FOOTBALL[0]!, e = parseEvents(await get(SITE + page))[0]; if (!e) return { html: null };
  const h = (await get(SITE + e.path)).replace(/<(script|style|svg)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g, "").replace(/\s(_ng\w+-[\w-]+|aria-(?!disabled)\w+|role|type|style|title)="[^"]*"/g, "").replace(/\s+/g, " "), i = h.indexOf(at);
  return { path: e.path, at: i, html: i < 0 ? null : h.slice(Math.max(0, i - 500), i + 1800) };
}
