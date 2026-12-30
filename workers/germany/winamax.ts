// Winamax.de (30.12.2026): publiczne strony ofert mają cały stan w HTML (PRELOADED_STATE), z tymi samymi numerami rynków co wersja francuska. robots.txt pozwala na /sportwetten/.
import { type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import type { League } from "../shared/nba";
import { TENNIS } from "../shared/tennis-book";
import { objectAt, type Get } from "./http";
import { league, signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Dict<T> = Record<string, T | undefined>;
type Bet = { matchId: number; marketId: number; specialBetValue?: string | null; outcomes: number[]; available: boolean; betTitle: string };
export type State = { matches: Dict<{ matchId: number; sportId: number; categoryId: number; tournamentId: number; competitor1Name?: string | null; competitor2Name?: string | null; status: string; matchStart: number }>; bets: Dict<Bet>; outcomes: Dict<{ label: string; code: string; available?: boolean }>; odds: Dict<number>; categories?: Dict<{ categoryName: string }>; tournaments?: Dict<{ tournamentName: string }> };
export const ORIGIN = "https://www.winamax.de";
const SPORT: Record<Kind | "tennis", number> = { football: 1, nba: 2, euroleague: 2, nhl: 4, tennis: 5, nfl: 16 };

export function readState(html: string): State {
  const at = html.search(/\bPRELOADED_STATE\s*=\s*\{/); if (at < 0) throw new Error("winamax_de: brak stanu w stronie");
  const s = objectAt(html, html.indexOf("{", at)) as State;
  if (![s.matches, s.bets, s.outcomes, s.odds].every((v) => v && typeof v === "object")) throw new Error("winamax_de: niepełny stan strony"); return s;
}
export function matches(s: State, sport: number): RawMatch[] {
  return Object.values(s.matches).flatMap((m): RawMatch[] => !m || m.sportId !== sport || m.status !== "PREMATCH" || !m.competitor1Name || !m.competitor2Name ? [] // bez drużyn = zakład długoterminowy
    : [{ id: String(m.matchId), ...league(String(s.categories?.[m.categoryId]?.categoryName ?? ""), String(s.tournaments?.[m.tournamentId]?.tournamentName ?? "")), start: m.matchStart, home: m.competitor1Name.trim(), away: m.competitor2Name.trim() }]);
}
export const special = (b: Pick<Bet, "specialBetValue">, key: string) => { const v = new RegExp(`(?:^|\\|)${key}=([+-]?\\d+(?:\\.\\d+)?)(?:\\||$)`).exec(String(b.specialBetValue ?? ""))?.[1]; return v === undefined ? null : Number(v); };
const DIR: Record<string, string> = { over: "Powyżej", under: "Poniżej" };
/** Numery Sportradar: 219, 223, 225 i 406, 410, 412 liczą dogrywkę (w hokeju także karne), 1 to sam regulaminowy czas. Stronę wskazuje kod wyniku i znak linii, nie skrót nazwy („Köln +1.5”). */
export function markets(s: State, m: { id: string; home: string; away: string }, kind: Kind | "tennis"): RawMarket[] {
  return Object.values(s.bets).flatMap((b): RawMarket[] => {
    if (!b || String(b.matchId) !== m.id) return [];
    const outs = b.outcomes.map((id) => ({ ...(s.outcomes[id] ?? { label: "", code: "", available: false }), price: s.odds[id] ?? null })), odds = (o: (typeof outs)[number]) => (b.available && o.available !== false ? o.price : null);
    const total = special(b, "total"), hcp = special(b, "hcp");
    const plain = (name: string): RawMarket[] => [{ name, outcomes: outs.map((o) => ({ labels: [o.code === "x" ? "X" : o.code], odds: odds(o) })) }];
    const sum = (name: string): RawMarket[] => total === null ? [] : [{ name, line: total, outcomes: outs.flatMap((o) => (DIR[o.code] ? [{ labels: [`${DIR[o.code]} ${total}`], line: total, odds: odds(o) }] : [])) }];
    const sides = () => outs.flatMap((o) => { const x = /([+-]\d+(?:[.,]\d+)?)$/.exec(o.label.trim())?.[1], line = x ? Number(x.replace(",", ".")) : null; return hcp !== null && line !== null && line !== 0 && Math.abs(line) === Math.abs(hcp) ? [{ home: line === hcp, line, odds: odds(o) }] : []; });
    const id = b.marketId;
    if (kind === "tennis") {
      if (id === 186) return plain(TENNIS.winner);
      if ((id === 189 || id === 314) && total !== null) return [{ name: id === 189 ? TENNIS.games : TENNIS.sets, outcomes: outs.flatMap((o) => (DIR[o.code] ? [{ labels: [DIR[o.code]!], line: total, odds: odds(o) }] : [])) }];
      if (id === 188) return [{ name: TENNIS.hcp, outcomes: sides().map((o) => ({ labels: [o.home ? "1" : "2"], line: o.line, odds: o.odds })) }];
      if (id === 199) return [{ name: TENNIS.score, outcomes: outs.map((o) => ({ labels: [o.code], odds: odds(o) })) }];
    } else if (kind === "football") {
      if (id === 1) return plain("Wynik meczu"); if (id === 18) return sum("Liczba goli");
      if (id === 29) return [{ name: "Obie drużyny strzelą", outcomes: outs.map((o) => ({ labels: [o.code === "74" ? "Tak" : o.code === "76" ? "Nie" : ""], odds: odds(o) })) }];
    } else {
      const handicap = (name: string): RawMarket[] => [{ name, outcomes: sides().map((o) => ({ labels: [`${o.home ? m.home : m.away} (${signed(o.line)})`], odds: o.odds })) }];
      if (id === (kind === "nhl" ? 406 : 219)) return plain(US[kind].winner); if (id === (kind === "nhl" ? 410 : 223)) return handicap(US[kind].handicap); if (id === (kind === "nhl" ? 412 : 225)) return sum(US[kind].total);
      if (kind === "nhl" && id === 1) return plain("Wynik meczu");
      if (kind === "nba" && special(b, "quarternr") === 1) { if (id === 235) return plain("1. kwarta 1X2"); if (id === 303) return handicap("1. kwarta handicap"); if (id === 236) return sum("1. kwarta liczba punktów"); }
    }
    return [{ name: unknown(`${id} ${b.betTitle}`), outcomes: outs.map((o) => ({ labels: [`${o.label} {${o.code}}`], odds: odds(o) })) }];
  });
}
/** Strona bywa podana bez kursów (Francja, 25.12.2026). Jedna ponowna próba; odmowy nie ponawiamy. */
const page = async (get: Get, path: string) => { const once = async () => readState(await get("/sportwetten" + path)); try { return await once(); } catch (e) { if (!/(niepełny|ucięty) stan strony/.test(String(e))) throw e; return once(); } };
export function winamax(get: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const make = (kind: Kind | "tennis") => ({ ...base,
    async discover() { const list = matches(await page(get, "/sports/" + SPORT[kind]), SPORT[kind]); return { matches: list, seen: [...new Set(list.map((m) => m.country + ": " + m.tournament))] }; },
    markets: (list: Array<{ id: string; home: string; away: string }>) => oneByOne(list, async (m) => markets(await page(get, "/match/" + m.id), m, kind)) });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
