// William Hill Hiszpania (31.12.2026): listy lig z wybranym rynkiem w zwykłym JSON, bez klucza. robots.txt niczego nie zamyka.
// Stron meczów (/data/ngs/event/) nie czytamy: odpowiadają testem CAPTCHA. Gdyby pojawił się też na listach, HTTP 403 przerywa pracę z firmą.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { isLeague, type League } from "../shared/nba";
import { isTour, TENNIS } from "../shared/tennis-book";
import { remember, type Get } from "./http";
import { signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Any = Kind | "tennis";
type Selection = { name: string; fbResult?: string; selectionType?: string; line?: number | null; currentPriceNum?: number | null; currentPriceDen?: number | null; active?: boolean; displayed?: boolean; settled?: boolean; status?: string };
type Market = { id: string; name: string; marketGroupName?: string; marketClass?: string; marketToken?: string; line?: number | null; active?: boolean; displayed?: boolean; settled?: boolean; status?: string; selections: Selection[] };
export type Event = { id: string; name: string; startDateTime: string; competitionId?: string; isInPlay?: boolean; state?: string; settled?: boolean; markets?: Market[] };
export type Config = { marketTypes?: Array<{ orderedMarketTypes?: Array<{ groupName: string; marketTypes?: Array<{ name: string }> }> }>; competitionFilters?: Array<{ competitions: Array<{ name: string; competition_id: string; hasMatches?: boolean }> }> };
export type Found = { event: Event; country: string; tournament: string };
export const ORIGIN = "https://sports.williamhill.es", GAP_ES = 2500, MAX_PAGES = 4;
const BASE = "/data/ngs/matches-competitions/matches/es-es/", SPORT: Record<Any, string> = { football: "OB_SP9", nba: "OB_SP27", euroleague: "OB_SP27", nhl: "OB_SP26", nfl: "OB_SP1", tennis: "OB_SP24" };
/** NBA oddaje zwycięzcę, handicap i sumę jednym pytaniem; w piłce i tenisie każdy rynek to osobne pytanie. */
const WINNER = "Ganador del partido", GOALS = "Total de goles Más/Menos 2.5 goles", BTTS = "Ambos equipos marcarán", GAMES = "Total de juegos del partido", WINNER_90 = "Ganador del partido - 2 goles de ventaja / Ganador del partido";
const ASK: Record<Any, string[]> = { football: [WINNER_90, GOALS, BTTS], tennis: [WINNER, GAMES], nba: [WINNER], euroleague: [WINNER], nhl: [WINNER], nfl: [WINNER] };
const COUNTRY: Record<string, string> = { Inglaterra: "Anglia", Escocia: "Szkocja", Alemania: "Niemcy", Italia: "Włochy", "España": "Hiszpania", Francia: "Francja", Holanda: "Holandia", "Países Bajos": "Holandia", "Bélgica": "Belgia", Portugal: "Portugalia", "Turquía": "Turcja", Grecia: "Grecja", "EE.UU.": "USA", "EE. UU.": "USA", USA: "USA", "Estados Unidos": "USA" };

/** „Escocia - William Hill Scottish Premiership” → Szkocja, Scottish Premiership. */
export function competition(name: string): { country: string; tournament: string } {
  const i = name.indexOf(" - "), land = i > 0 ? name.slice(0, i).trim() : ""; if (!land || !COUNTRY[land]) return { country: "", tournament: name.trim() };
  return { country: COUNTRY[land]!, tournament: name.slice(i + 3).replace(/^William Hill /, "").trim() };
}
const wanted = (c: { country: string; tournament: string }, kind: Any) => (kind === "football" ? leagueCode(c.country, c.tournament) !== null : kind === "tennis" ? isTour(c.tournament.replace(/^Abierto /, "Open ")) && !/dobles/i.test(c.tournament) : isLeague(c.tournament, kind));
export function competitions(config: Config, kind: Any) {
  const all = new Map((config.competitionFilters ?? []).flatMap((f) => f.competitions).filter((c) => c.hasMatches).map((c) => [c.competition_id, { id: c.competition_id, ...competition(c.name) }]));
  return { mine: [...all.values()].filter((c) => /^OB_TY\d+$/.test(c.id) && wanted(c, kind)), seen: [...all.values()].map((c) => (c.country ? c.country + ": " : "") + c.tournament) };
}
/** „A @ B” to goście u gospodarzy, „A ₋ B” gospodarze pierwsi. Zakłady na cały sezon nie mają dwóch drużyn. */
export function teams(name: string): { home: string; away: string } | null {
  const us = name.includes(" @ "), t = name.split(us ? " @ " : / [\u208b\u2013-] /).map((v) => v.trim()); return t.length === 2 && t[0] && t[1] ? (us ? { home: t[1], away: t[0] } : { home: t[0], away: t[1] }) : null;
}
export function matches(list: Iterable<Found>): RawMatch[] {
  return [...list].flatMap(({ event: e, country, tournament }): RawMatch[] => { const t = teams(e.name); return !t || e.isInPlay || e.settled || (e.state && e.state !== "PM") ? [] : [{ id: e.id, country, tournament: tournament.replace(/^Abierto /, "Open "), start: e.startDateTime.replace(/\+0000$/, "Z"), ...t }]; });
}
export function markets(e: Event, kind: Any): RawMarket[] {
  const t = teams(e.name); if (!t) return [];
  return (e.markets ?? []).map((m): RawMarket => {
    const open = (x: { active?: boolean; displayed?: boolean; settled?: boolean; status?: string }) => x.active !== false && x.displayed !== false && !x.settled && (x.status ?? "A") === "A", name = m.name.trim();
    const odds = (s: Selection) => (open(m) && open(s) && s.currentPriceNum && s.currentPriceDen ? Math.round((1 + s.currentPriceNum / s.currentPriceDen) * 1000) / 1000 : null);
    const side = (s: Selection) => (s.fbResult === "H" || s.selectionType === "home" ? "1" : s.fbResult === "A" || s.selectionType === "away" ? "2" : ""), result = m.selections.map((s) => s.fbResult ?? "").sort().join("");
    const one = (n: string): RawMarket => ({ name: n, outcomes: m.selections.map((s) => ({ labels: [s.fbResult === "D" ? "X" : side(s)], odds: odds(s) })) });
    const sum = (n: string, line?: number): RawMarket => ({ name: n, outcomes: m.selections.flatMap((s) => { const d = /^(Más|Menos)\b/.exec(s.name.trim())?.[1] ?? /^(Más|Menos)/.exec(s.name.trim())?.[1], l = line ?? m.line ?? s.line; return d && l != null ? [{ labels: [`${d === "Más" ? "Powyżej" : "Poniżej"} ${l}`], line: l, odds: odds(s) }] : []; }) });
    // „2 goles de ventaja” wygrywa już przy prowadzeniu dwoma golami: to inny zakład niż 1X2, nigdy go nie zapisujemy.
    const early = /2 goles|ventaja|2 ?up/i.test([m.name, m.marketGroupName, m.marketToken].join(" ")), other = (): RawMarket => ({ name: unknown([name, m.marketGroupName, m.marketClass, m.line].filter((v) => v != null && v !== "").join(" | ")), outcomes: m.selections.map((s) => ({ labels: [s.name + (s.fbResult && s.fbResult !== "-" ? ` {${s.fbResult}}` : "")], odds: odds(s) })) });
    if (early) return other();
    if (kind === "football") {
      if (name === WINNER && result === "ADH") return one("Wynik meczu");
      if (name === GOALS || name === "Partido Más/Menos 2.5 goles") return sum("Liczba goli", 2.5);
      if (name === BTTS && m.selections.length === 2) return { name: "Obie drużyny strzelą", outcomes: m.selections.map((s) => ({ labels: [/^s[ií]$/i.test(s.name.trim()) ? "Tak" : /^no$/i.test(s.name.trim()) ? "Nie" : ""], odds: odds(s) })) };
    } else if (kind === "tennis") {
      if (name === WINNER && result === "AH") return one(TENNIS.winner);
      if (name === GAMES) { const x = sum(TENNIS.games); return { name: x.name, outcomes: x.outcomes.map((o) => ({ ...o, labels: [String(o.labels[0]).split(" ")[0]] })) }; }
    } else {
      // Dwie drużyny bez remisu; w hokeju handicap i suma mają wprost „Prórroga incluida”.
      if (name === WINNER && result === "AH") return one(US[kind].winner);
      if (m.marketClass === "STATIC_HANDICAP_2WAY" && (kind === "nhl" ? name === "Apuestas con Puck Line (Prórroga incluida)" : name === "Puntos con hándicap" || name === "Hándicap")) return { name: US[kind].handicap, outcomes: m.selections.flatMap((s) => { const h = /\s([+-]\d+(?:\.\d+)?)$/.exec(s.name.trim())?.[1], i = side(s); return h && i ? [{ labels: [`${i === "1" ? t.home : t.away} (${signed(Number(h))})`], odds: odds(s) }] : []; }) };
      if (kind === "nhl" ? name === "Total de goles en el partido (Prórroga incluida)" : name === "Total de puntos" || name === "Total de puntos del partido") return sum(US[kind].total);
    }
    return other();
  });
}
export function williamhill(get: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const load = remember(async (k) => {
    const kind = k as Any, config = JSON.parse(await get(BASE + SPORT[kind] + "/configuration")) as Config, { mine, seen } = competitions(config, kind), found = new Map<string, Found>();
    for (const c of mine) for (const marketType of ASK[kind]) for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({ competitions: c.id, marketType, state: "PM", ...(page ? { page: String(page) } : {}) }), d = JSON.parse(await get(BASE + SPORT[kind] + "?" + q)) as { events?: Event[]; hasMore?: boolean };
      if (!Array.isArray(d.events)) throw new Error("williamhill_es: nieznana odpowiedź");
      for (const e of d.events) { const old = found.get(e.id)?.event.markets ?? [], ids = new Set(old.map((m) => m.id)); found.set(e.id, { event: { ...e, markets: [...old, ...(e.markets ?? []).filter((m) => !ids.has(m.id))] }, country: c.country, tournament: c.tournament }); }
      if (!d.hasMore || !d.events.length) break;
    }
    // Podgląd: jakie rynki kryją się pod nazwami z „Ganador”.
    const types = [...new Set((config.marketTypes ?? []).flatMap((t) => t.orderedMarketTypes ?? []).filter((g) => /ganador del partido|2 goles/i.test(g.groupName)).map((g) => `rynek ${g.groupName}: ${(g.marketTypes ?? []).map((m) => m.name).join(", ")}`))];
    return { found, seen: [...types, ...seen] };
  });
  const make = (kind: Any) => ({ ...base,
    async discover() { const { found, seen } = await load(kind); return { matches: matches(found.values()), seen: seen.slice(0, 80) }; },
    async markets(list: Array<{ id: string }>) { const { found } = await load(kind); return new Map(list.map((m) => { const f = found.get(m.id); return [m.id, f ? markets(f.event, kind) : new Error("not_in_offer")] as const; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
