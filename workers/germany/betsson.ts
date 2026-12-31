// Betsson Włochy (31.12.2026): menu lig i cała liga z kursami w zwykłym JSON, bez klucza. Kurs i linia są w setnych częściach, godziny czasu rzymskiego.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { isLeague, type League } from "../shared/nba";
import { isTour, TENNIS } from "../shared/tennis-book";
import { remember, withRobots, type Get } from "./http";
import { signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Any = Kind | "tennis"; type Text = { IT?: string } | null;
type Row = { cs: number; h: number; d: string; hid?: boolean; eqs: Array<{ ce: number; q: number; dsl?: Text }> };
export type Event = { p: number; a: number; dsl: Text; ts: string; lv?: boolean; sh?: boolean; ant?: boolean; scs?: Row[] };
export type Menu = { sps: Array<{ id: number; cts: Array<{ id: number; dsl: Text; tns: Array<{ id: number; dsl: Text; ba: number }> }> }> };
type League1 = { country: string; tournament: string }; export type Found = { event: Event } & League1;
export const ORIGIN = "https://www.betsson.it";
const API = "/XSportDatastore/", COMMON = { systemCode: "BETSSON", lingua: "IT", hash: "" }, SPORT: Record<Any, number> = { football: 1, nba: 2, euroleague: 2, nhl: 4, tennis: 5, nfl: 16 };
/** Zestaw rynków „główne” na sport. Przy 1188, 1924 i 2828 liga ma tylko zakłady na cały sezon. */
const MAIN: Record<Any, number> = { football: 319, nba: 377, euroleague: 377, nhl: 604, tennis: 320, nfl: 2203 };
const COUNTRY: Record<string, string> = { ITALIA: "Włochy", INGHILTERRA: "Anglia", SPAGNA: "Hiszpania", GERMANIA: "Niemcy", FRANCIA: "Francja", OLANDA: "Holandia", PORTOGALLO: "Portugalia", BELGIO: "Belgia", GRECIA: "Grecja", SCOZIA: "Szkocja", TURCHIA: "Turcja", USA: "USA", "STATI UNITI": "USA" };
/** „20261231 19:00:00” w Rzymie → czas UTC, także latem. */
export function rome(ts: string): string {
  const m = /^(\d{4})(\d\d)(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(ts); if (!m) return ""; const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  const shown = (t: number) => Date.parse(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome", dateStyle: "short", timeStyle: "medium" }).format(t).replace(" ", "T") + "Z"); let t = wall - 3600e3; t += wall - shown(t); return new Date(t).toISOString();
}
export function leagues(menu: Menu, kind: Any) {
  const all = menu.sps.filter((s) => Number(s.id) === SPORT[kind]).flatMap((s) => s.cts.flatMap((c) => c.tns.map((t) => { const land = c.dsl?.IT?.trim() ?? "", name = t.dsl?.IT?.trim() ?? ""; return { sport: s.id, category: c.id, id: t.id, main: Number(t.ba) === MAIN[kind], country: COUNTRY[land.toUpperCase()] ?? land, tournament: name }; })));
  const ok = (l: League1) => (kind === "football" ? leagueCode(l.country, l.tournament) !== null : kind === "tennis" ? !/^ITF/i.test(l.country) && isTour(l.tournament) : isLeague(l.tournament === "Eurolega" ? "Euroleague" : l.tournament, kind));
  return { mine: all.filter((l) => l.main && ok(l)), seen: all.map((l) => `${l.country}: ${l.tournament}${l.main ? "" : " (tylko sezon)"}`) };
}
const teams = (e: Event) => { const t = (e.dsl?.IT ?? "").split(" - ").map((v) => v.trim()); return t.length === 2 && t[0] && t[1] ? { home: t[0], away: t[1] } : null; };
export const id = (e: Event) => `${e.p}-${e.a}`;
export function matches(list: Iterable<Found>): RawMatch[] {
  return [...list].flatMap(({ event: e, country, tournament }): RawMatch[] => { const t = teams(e); return !t || e.lv || e.ant || e.sh === false ? [] : [{ id: id(e), country, tournament: tournament === "Eurolega" ? "Euroleague" : tournament, start: rome(e.ts), ...t }]; });
}
export function markets(e: Event, kind: Any): RawMarket[] {
  const t = teams(e); if (!t) return []; const us = kind === "nba" || kind === "nfl" || kind === "euroleague";
  return (e.scs ?? []).map((r): RawMarket => {
    const name = r.d.trim(), line = r.h / 100, odds = (q: { q: number }) => (r.hid || !(q.q > 100) ? null : q.q / 100);
    const pick = (n: string, by: Record<number, string>, l?: number): RawMarket => ({ name: n, ...(l === undefined ? {} : { line: l }), outcomes: r.eqs.map((q) => ({ labels: [by[q.ce] ?? ""], odds: odds(q), ...(l === undefined ? {} : { line: l }) })) });
    const two = { 1: "1", 2: "2" }, three = { 1: "1", 2: "X", 3: "2" };
    // Uwaga na kolejność: przy sumach pierwszy jest „under”, drugi „over”.
    const sum = { 1: `Poniżej ${line}`, 2: `Powyżej ${line}` };
    // Znak handicapu jest odwrócony: h = −6,5 znaczy gospodarze +6,5 (31.12.2026: Pelicans 5,45 na wygraną i 2,90 z handicapem).
    const spread = { 1: `${t.home} (${signed(-line)})`, 2: `${t.away} (${signed(line)})` };
    if (kind === "football" && r.cs === 3 && name === "1X2") return pick("Wynik meczu", three);
    if (kind === "football" && r.cs === 7989 && name === "U/O") return pick("Liczba goli", sum, line);
    if (kind === "football" && r.cs === 18 && name === "GG/NG") return pick("Obie drużyny strzelą", { 1: "Tak", 2: "Nie" });
    if (kind === "nhl" && r.cs === 293) return pick("Wynik meczu", three);
    if (kind === "nhl" && r.cs === 2 && name === "TESTA A TESTA") return pick(US.nhl.winner, two);
    if (kind === "tennis" && r.cs === 20540) return pick(TENNIS.winner, two);
    if (us && r.cs === 110 && name === "T/T") return pick(US[kind].winner, two);
    if (us && r.cs === 26 && name === "T/T INFO1 HANDICAP") return pick(US[kind].handicap, spread);
    if (us && r.cs === 14863 && name === "U/O (INCL. OT)") return pick(US[kind].total, sum);
    return { name: unknown(`${r.cs} ${name} ${line || ""}`.trim()), outcomes: r.eqs.map((q) => ({ labels: [`${q.ce} ${q.dsl?.IT ?? ""}`.trim()], odds: odds(q) })) };
  });
}
export function betsson(raw: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const get = withRobots("betsson_it", raw), menu = remember(async () => JSON.parse(await get(API + "getMenuPrematch?" + new URLSearchParams(COMMON))) as Menu);
  const load = remember(async (k) => {
    const kind = k as Any, m = await menu("menu"); if (!Array.isArray(m.sps)) throw new Error("betsson_it: nieznana odpowiedź"); const { mine, seen } = leagues(m, kind), found = new Map<string, Found>();
    for (const l of mine) {
      const d = JSON.parse(await get(API + "getTorneoCentrale?" + new URLSearchParams({ ...COMMON, sportId: String(l.sport), categoryId: String(l.category), tournamentId: String(l.id), idAggregata: String(MAIN[kind]) }))) as { avs?: Event[] | null };
      for (const e of d.avs ?? []) found.set(id(e), { event: e, country: l.country, tournament: l.tournament });
    }
    return { found, seen };
  });
  const make = (kind: Any) => ({ ...base,
    async discover() { const { found, seen } = await load(kind); return { matches: matches(found.values()), seen: seen.slice(0, 80) }; },
    async markets(list: Array<{ id: string }>) { const { found } = await load(kind); return new Map(list.map((m) => { const f = found.get(m.id); return [m.id, f ? markets(f.event, kind) : new Error("not_in_offer")] as const; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
