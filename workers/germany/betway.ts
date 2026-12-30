// Betway.de (30.12.2026): strona ligi ma mecze i główne rynki w strumieniu Next.js. robots.txt zamyka strony meczów (/sports/event/) i /dyn/, więc czytamy wyłącznie strony lig.
// Skutek: w piłce tylko zwycięzca meczu, bez goli i BTTS.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import type { League } from "../shared/nba";
import { isLeague } from "../shared/nba";
import { objectAt, remember, type Get } from "./http";
import { league, signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Event = { id: number; name: string; started: boolean; outright: boolean; suspended: boolean; groupName: string; groupCName: string; categoryCName: string; subcategoryName: string; startsAt: string };
type Market = { id: number; name?: { default?: string }; marketCName: string; eventId: number; handicap: number; outcomes: number[]; suspended: boolean };
type Outcome = { id: number; name?: { default?: string }; suspended: boolean; displayed: boolean; teamCName: string; oddsText: string; handicapDecimal?: number | string };
export type Offer = { events: Record<string, Event>; markets: Record<string, Market>; outcomes: Record<string, Outcome> };
export const ORIGIN = "https://betway.de";
const CAT: Partial<Record<Kind, string>> = { football: "soccer", nba: "basketball", euroleague: "basketball", nhl: "ice-hockey", nfl: "american-football" };
/** Ligi widziane na żywo; pozostałe znajdujemy po odnośnikach na stronie sportu. */
const KNOWN: Partial<Record<Kind, string[]>> = { football: ["germany/bundesliga", "england/premier-league", "spain/la-liga", "italy/serie-a"], nba: ["usa/nba"], nhl: ["north-america/nhl"] };
const GROUP: Record<Kind, RegExp> = { football: /^(germany\/bundesliga|england\/(premier-league|championship)|scotland\/premiership|spain\/la-?liga|italy\/serie-a|france\/ligue-1|(netherlands|holland)\/eredivisie|belgium\/[a-z0-9-]*pro-league|portugal\/(primeira-liga|liga-portugal)|turkey\/super-lig|greece\/super-league(-1)?|(usa|north-america)\/(mls|major-league-soccer))$/,
  nba: /^usa\/nba$/, euroleague: /^[a-z-]+\/euroleague$/, nhl: /^north-america\/nhl$/, nfl: /^(usa|north-america)\/nfl$/ };

export function offer(html: string): Offer {
  const text = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map((m) => JSON.parse(m[1]!) as string).join(""), out: Offer = { events: {}, markets: {}, outcomes: {} };
  if (!text) throw new Error("betway_de: brak danych w stronie");
  for (const key of ["events", "markets", "outcomes"] as const) for (const m of text.matchAll(new RegExp(`"${key}":\\{"\\d+":`, "g"))) Object.assign(out[key], objectAt(text, m.index! + key.length + 3));
  return out;
}
export const groups = (html: string, kind: Kind) => [...new Set([...html.matchAll(/\/sports\/grp\/([a-z-]+)\/([a-z0-9-]+\/[a-z0-9-]+)/g)].filter((m) => m[1] === CAT[kind] && GROUP[kind].test(m[2]!)).map((m) => m[2]!))];
export function matches(o: Offer, kind: Kind): RawMatch[] {
  return Object.values(o.events).flatMap((e): RawMatch[] => { const t = e.name.split(" - ").map((v) => v.trim()); if (e.started || e.outright || e.categoryCName !== CAT[kind] || t.length !== 2) return [];
    return [{ id: String(e.id), ...league(e.subcategoryName, e.groupName), start: e.startsAt, home: t[0]!, away: t[1]! }]; });
}
const SIDE: Record<string, number> = { "1": 0, "--home-team-": 0, "2": 1, "--away-team-": 1 }, DIR: Record<string, string> = { over: "Powyżej", under: "Poniżej" };
export function markets(o: Offer, m: { id: string; home: string; away: string }, kind: Kind): RawMarket[] {
  const closed = o.events[m.id]?.suspended !== false;
  return Object.values(o.markets).filter((k) => String(k.eventId) === m.id).map((k): RawMarket => {
    const outs = k.outcomes.flatMap((id) => (o.outcomes[id] ? [o.outcomes[id]!] : [])), odds = (x: Outcome) => (closed || k.suspended || x.suspended || !x.displayed ? null : Number(x.oddsText) || null);
    const line = (x: Outcome) => (typeof x.handicapDecimal === "number" ? x.handicapDecimal : null), side = (x: Outcome) => SIDE[x.teamCName];
    if (k.marketCName === "win-draw-win" && (kind === "football" || kind === "nhl")) return { name: "Wynik meczu", outcomes: outs.map((x) => ({ labels: [x.teamCName === "x" ? "X" : side(x) === 0 ? "1" : side(x) === 1 ? "2" : ""], odds: odds(x) })) };
    if (kind !== "football") {
      if (k.marketCName === "money-line") return { name: US[kind].winner, outcomes: outs.map((x) => ({ labels: [side(x) === 0 ? "1" : side(x) === 1 ? "2" : ""], odds: odds(x) })) };
      if (/^-(point-spread|puck-line)---/.test(k.marketCName)) return { name: US[kind].handicap, outcomes: outs.flatMap((x) => (side(x) !== undefined && line(x) !== null ? [{ labels: [`${side(x) ? m.away : m.home} (${signed(line(x)!)})`], odds: odds(x) }] : [])) };
      if (k.marketCName.startsWith("-total-points---")) return { name: US[kind].total, outcomes: outs.flatMap((x) => (DIR[x.teamCName] && line(x) !== null ? [{ labels: [`${DIR[x.teamCName]} ${line(x)}`], odds: odds(x) }] : [])) };
      // „-total-goals---” w hokeju: nie wiemy jeszcze, czy liczy dogrywkę, więc nie zapisujemy.
    }
    return { name: unknown(`${k.marketCName} ${k.name?.default ?? ""}`), outcomes: outs.map((x) => ({ labels: [`${x.name?.default} {${x.teamCName}} ${x.handicapDecimal ?? ""}`], odds: odds(x) })) };
  });
}
export function betway(get: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const load = remember(async (kind) => {
    const k = kind as Kind, all: Offer = { events: {}, markets: {}, outcomes: {} }, index = await get("/de/de/sports/cat/" + CAT[k]), seen = [...new Set([...(KNOWN[k] ?? []), ...groups(index, k)])];
    for (const g of seen) { const o = offer(await get(`/de/de/sports/grp/${CAT[k]}/${g}`)); for (const key of ["events", "markets", "outcomes"] as const) Object.assign(all[key], o[key]); }
    return { all, seen };
  });
  const make = (kind: Kind) => ({ ...base,
    async discover() { if (!CAT[kind]) return { matches: [], seen: [] }; const { all, seen } = await load(kind); return { matches: matches(all, kind).filter((m) => (kind === "football" ? leagueCode(m.country, m.tournament) !== null : isLeague(m.tournament, kind))), seen }; },
    async markets(list: Array<{ id: string; home: string; away: string }>) { const { all } = await load(kind); return new Map(list.map((m) => [m.id, all.events[m.id] ? markets(all, m, kind) : new Error("not_in_offer")] as const)); } });
  return { football: make("football"), us: (l: League) => make(l) };
}
