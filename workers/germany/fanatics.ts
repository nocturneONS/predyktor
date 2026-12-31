// Fanatics Markets (31.12.2026, właściciel, 12:59: „przeliczaj kurs, tak jak z polymarket”). Rynek predykcyjny, tylko dla USA. Odpowiedź bez klucza, robots.txt otwarty.
// Podaje samą szansę („probability”), bez ceny kupna: kurs = 1 / szansa. To wartość szacunkowa, bez marży i prowizji; prawdziwa cena kupna bywa gorsza.
import { type RawMarket, type RawMatch } from "../shared/football";
import { type League } from "../shared/nba";
import { remember, withRobots, type Get } from "./http";
import type { Book } from "./index";
import { signed, unknown, US, type Kind } from "./names";
import { decimal } from "./polymarket";

type Any = Kind | "tennis";
export type Market = { title?: string; probability?: number | null; line?: number | null; outcomeType?: string; periodType?: string; marketGroupTypeName?: string; tradeStatus?: string };
type Side = { name?: string; homeAway?: string };
export type Event = { id: string; title?: string; startTime?: number; status?: string; isOver?: boolean; matchupProps?: { sideA?: Side; sideB?: Side } | null; markets?: Record<string, Market[]> };
export const ORIGIN = "https://api.fanaticsmarkets.com", GAP_FAN = 700, LIMIT = 50, MAX_PAGES = 3;
const LEAGUES: Record<Any, Array<[topic: string, series: string, country: string, tournament: string]>> = {
  football: [["soccer", "epl", "Anglia", "Premier League"], ["soccer", "laliga", "Hiszpania", "LaLiga"], ["soccer", "bundesliga", "Niemcy", "Bundesliga"], ["soccer", "serie-a", "Włochy", "Serie A"], ["soccer", "ligue-1", "Francja", "Ligue 1"]],
  nba: [["basketball", "nba", "USA", "NBA"]], nhl: [["hockey", "nhl", "USA", "NHL"]], nfl: [["football", "nfl", "USA", "NFL"]], euroleague: [], tennis: [] };
export type Found = { event: Event; country: string; tournament: string };
export function teams(e: Event): { home: string; away: string } | null {
  const s = [e.matchupProps?.sideA, e.matchupProps?.sideB], h = s.find((x) => x?.homeAway === "HOME")?.name, a = s.find((x) => x?.homeAway === "AWAY")?.name; return h && a ? { home: h, away: a } : null;
}
export const matches = (list: Iterable<Found>): RawMatch[] => [...list].flatMap(({ event: e, country, tournament }): RawMatch[] => { const t = teams(e); return !t || !e.startTime || e.isOver || e.status !== "UPCOMING" ? [] : [{ id: String(e.id), country, tournament, start: new Date(e.startTime).toISOString(), ...t }]; });
export function markets(e: Event, kind: Any): RawMarket[] {
  const t = teams(e), out: RawMarket[] = []; if (!t || kind === "tennis") return out;
  const p = (m: Market | undefined) => (m?.tradeStatus === "TRADEABLE" && typeof m.probability === "number" ? m.probability : null), not = (v: number | null) => (v === null ? null : Math.round((1 - v) * 1e4) / 1e4);
  const full = (group: string) => (e.markets?.[group] ?? []).filter((m) => m.periodType === "Full Game"), us = kind === "football" ? null : US[kind];
  // Szanse wszystkich stron muszą się sumować do mniej więcej 1. Inaczej któraś jest nieaktualna i z żadnej nie robimy kursu.
  const main = full("moneyline"), by = (o: string) => main.filter((m) => m.outcomeType === o), sides = [["1", by("HOME")], ...(us ? [] : [["X", by("DRAW")]]), ["2", by("AWAY")]] as Array<[string, Market[]]>;
  const all = sides.map(([, m]) => p(m[0])), sum = all.reduce<number>((s, v) => s + (v ?? 0), 0), ok = all.every((v) => v !== null) && sum >= 0.97 && sum <= 1.06;
  if (sides.every(([, m]) => m.length === 1)) out.push({ name: us ? us.winner : "Wynik meczu", outcomes: sides.map(([l], i) => ({ labels: [l], odds: ok ? decimal(all[i]!) : null })) });
  // Suma i handicap to pytania tak/nie: „nie” dla powyżej to poniżej, a „nie” dla −5,5 to +5,5 rywala.
  for (const m of full("over_and_under")) { const l = m.line; if (typeof l === "number" && m.outcomeType === "OVER") out.push({ name: us ? us.total : "Liczba goli", outcomes: ([["Powyżej", p(m)], ["Poniżej", not(p(m))]] as const).map(([d, v]) => ({ labels: [`${d} ${l}`], line: l, odds: decimal(v) })) }); }
  for (const m of full("spread")) { const l = m.line, home = m.outcomeType === "HOME"; if (us && typeof l === "number" && (home || m.outcomeType === "AWAY")) out.push({ name: us.handicap, outcomes: [{ labels: [`${home ? t.home : t.away} (${signed(l)})`], odds: decimal(p(m)) }, { labels: [`${home ? t.away : t.home} (${signed(-l)})`], odds: decimal(not(p(m))) }] }); }
  for (const [group, list] of Object.entries(e.markets ?? {})) if (!["moneyline", "over_and_under", "spread"].includes(group)) for (const m of list.slice(0, 6)) out.push({ name: unknown([group, m.marketGroupTypeName, m.periodType].filter(Boolean).join(" | ")), outcomes: [{ labels: [`${m.title ?? ""} ${m.line ?? ""}`.trim()], odds: decimal(p(m)) }] });
  return out;
}
export function fanatics(raw: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const get = withRobots(base.provider, raw), load = remember(async (k) => {
    const found = new Map<string, Found>(), seen: string[] = [];
    for (const [topic, series, country, tournament] of LEAGUES[k as Any]) {
      let cursor = "";
      for (let i = 0; i < MAX_PAGES; i++) {
        const d = JSON.parse(await get("/events/summary?" + new URLSearchParams({ category: "sports", topic, series, limit: String(LIMIT), marketGroups: "moneyline,spread,over_and_under", sort: "startTime", ...(cursor ? { cursor } : {}) }))) as { data?: Event[]; nextCursor?: string }; if (!Array.isArray(d.data)) throw new Error("fanatics_us: nieznana odpowiedź");
        const before = found.size; for (const event of d.data) found.set(String(event.id), { event, country, tournament }); cursor = d.nextCursor ?? ""; if (!cursor || d.data.length < LIMIT || found.size === before) break;
      }
      seen.push(series + " " + [...found.values()].filter((f) => f.tournament === tournament && f.country === country).length);
    }
    return { found, seen };
  });
  const make = (kind: Any) => ({ ...base,
    async discover() { const { found, seen } = await load(kind); return { matches: matches(found.values()), seen }; },
    async markets(list: Array<{ id: string }>) { const { found } = await load(kind); return new Map(list.map((m): [string, RawMarket[] | Error] => { const f = found.get(m.id); return [m.id, f ? markets(f.event, kind) : new Error("not_in_offer")]; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
