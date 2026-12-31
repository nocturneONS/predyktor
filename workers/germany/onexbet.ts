// 1xBet Hiszpania (31.12.2026): lista meczów ligi z kursami w zwykłym JSON, bez klucza. Rynek i stronę wskazują numery (G, T), linię P, kurs C.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { isLeague, type League } from "../shared/nba";
import { isTour, TENNIS } from "../shared/tennis-book";
import { remember, withRobots, type Get } from "./http";
import { signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Any = Kind | "tennis"; type Price = { G: number; T: number; P?: number; C: number; B?: boolean };
export type Game = { I: number; O1?: string; O2?: string; O1E?: string; O2E?: string; L?: string; LE?: string; LI?: number; S: number; TG?: string; PN?: string; V?: string; E?: Price[]; AE?: Array<{ G: number; ME: Price[] }> };
type Champ = { L?: string; LE?: string; LI: number; GC?: number; SC?: Champ[] };
export type Sports = { Value?: Array<{ I: number; L?: Champ[] }> };
export const ORIGIN = "https://1xbet.es", COUNT = 50;
const FEED = "/service/oldfeedline/", COMMON = { lng: "es", country: "78", partner: "229" }, SPORT: Record<Any, number> = { football: 1, nhl: 2, nba: 3, euroleague: 3, tennis: 4, nfl: 13 };
const COUNTRY: Record<string, string> = { England: "Anglia", Scotland: "Szkocja", Germany: "Niemcy", Italy: "Włochy", Spain: "Hiszpania", France: "Francja", Netherlands: "Holandia", Belgium: "Belgia", Portugal: "Portugalia", Turkey: "Turcja", Greece: "Grecja", USA: "USA",
  Inglaterra: "Anglia", Escocia: "Szkocja", Alemania: "Niemcy", Italia: "Włochy", "España": "Hiszpania", Francia: "Francja", "Países Bajos": "Holandia", Holanda: "Holandia", "Bélgica": "Belgia", "Turquía": "Turcja", Grecia: "Grecja", "EE. UU": "USA" };
export function competition(name: string): { country: string; tournament: string } {
  const i = name.indexOf(". "), land = i > 0 ? COUNTRY[name.slice(0, i).trim()] : undefined; return land ? { country: land, tournament: name.slice(i + 2).trim() } : { country: "", tournament: name.trim() };
}
const wanted = (name: string, kind: Any) => { const c = competition(name); return kind === "football" ? leagueCode(c.country, c.tournament) !== null : kind === "tennis" ? isTour(name.replace(/\./g, " ")) : isLeague(c.tournament, kind); };
export function champs(d: Sports, kind: Any) {
  const flat = (list: Champ[]): Champ[] => list.flatMap((c) => (c.SC?.length ? flat(c.SC) : [c])), all = flat((d.Value ?? []).filter((s) => s.I === SPORT[kind]).flatMap((s) => s.L ?? [])), name = (c: Champ) => c.LE ?? c.L ?? "";
  return { mine: [...new Map(all.filter((c) => wanted(name(c), kind)).map((c) => [c.LI, { id: c.LI, name: name(c) }])).values()], seen: [...new Set(all.map(name))] };
}
/** „Locales – Visitantes” i „Apuestas especiales” to sumy całej kolejki, a wpisy z TG, PN lub V to statystyki i części meczu. */
const real = (g: Game) => !!g.O1 && !!g.O2 && !g.TG && !g.PN && !g.V && ![g.O1, g.O2, g.O1E, g.O2E].some((v) => /^(locales?|visitantes?|home|away)\b|especial|special/i.test(v ?? ""));
export function matches(list: Iterable<Game>, kind: Any): RawMatch[] {
  return [...list].filter(real).map((g) => { const name = g.LE ?? g.L ?? "", c = kind === "tennis" ? { country: "", tournament: name.replace(/\./g, " ") } : competition(name); return { id: String(g.I), ...c, start: g.S, home: (g.O1E ?? g.O1)!.trim(), away: (g.O2E ?? g.O2)!.trim() }; });
}
export function markets(g: Game, kind: Any): RawMarket[] {
  const home = (g.O1E ?? g.O1 ?? "").trim(), away = (g.O2E ?? g.O2 ?? "").trim(), out = new Map<string, RawMarket>(), seen = new Set<string>(), us = kind === "nba" || kind === "nfl" || kind === "euroleague";
  const put = (name: string, label: string, p: Price, line?: number) => { const m = out.get(name) ?? { name, outcomes: [] }; out.set(name, m); m.outcomes.push({ labels: [label], odds: p.B ? null : p.C, ...(line === undefined ? {} : { line }) }); };
  for (const p of [...(g.E ?? []), ...(g.AE ?? []).flatMap((a) => a.ME.map((m) => ({ ...m, G: m.G ?? a.G })))]) {
    const line = p.P ?? 0, key = [p.G, p.T, line].join("|"); if (seen.has(key)) continue; seen.add(key); const dir = p.T === 9 ? "Powyżej" : "Poniżej";
    if (p.G === 1 && p.T >= 1 && p.T <= 3 && (kind === "football" || kind === "nhl")) put("Wynik meczu", ["1", "X", "2"][p.T - 1]!, p);
    else if (p.G === 1 && (p.T === 1 || p.T === 3) && kind === "tennis") put(TENNIS.winner, p.T === 1 ? "1" : "2", p);
    else if (p.G === 4 && (p.T === 9 || p.T === 10) && kind === "football") { if (line === 2.5) put("Liczba goli", `${dir} 2.5`, p, 2.5); }
    else if (p.G === 4 && (p.T === 9 || p.T === 10) && kind === "tennis") { if (line % 1 === 0.5) put(TENNIS.games, dir, p, line); }
    else if (p.G === 21 && (p.T === 180 || p.T === 181) && kind === "football") put("Obie drużyny strzelą", p.T === 180 ? "Tak" : "Nie", p);
    else if (us && p.G === 38 && (p.T === 401 || p.T === 402)) put(US[kind].winner, p.T === 401 ? "1" : "2", p);
    else if (us && p.G === 3 && (p.T === 7 || p.T === 8)) put(US[kind].handicap, `${p.T === 7 ? home : away} (${signed(line)})`, p);
    else if (us && p.G === 4 && (p.T === 9 || p.T === 10)) put(US[kind].total, `${dir} ${line}`, p);
    // Hokej: czy handicap i suma liczą dogrywkę, jeszcze nie wiemy; widać je tylko w podglądzie.
    else put(unknown(`G${p.G}`), `T${p.T}${p.P === undefined ? "" : " " + p.P}`, p);
  }
  return [...out.values()];
}
export function onexbet(raw: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const get = withRobots("onexbet_es", raw), load = remember(async (k) => {
    const kind = k as Any, { mine, seen } = champs(JSON.parse(await get(FEED + "GetSportsShortZip?" + new URLSearchParams({ sports: String(SPORT[kind]), ...COMMON, virtualSports: "true" }))) as Sports, kind), found = new Map<string, Game>();
    for (const c of mine) {
      const d = JSON.parse(await get(FEED + "Get1x2_VZip?" + new URLSearchParams({ sports: String(SPORT[kind]), champs: String(c.id), count: String(COUNT), ...COMMON, mode: "4", getEmpty: "true" }))) as { Value?: Game[]; Success?: boolean };
      if (!Array.isArray(d.Value)) throw new Error("onexbet_es: nieznana odpowiedź"); for (const g of d.Value) found.set(String(g.I), { ...g, LE: c.name });
    }
    return { found, seen };
  });
  const make = (kind: Any) => ({ ...base,
    async discover() { const { found, seen } = await load(kind); return { matches: matches(found.values(), kind), seen: seen.slice(0, 80) }; },
    async markets(list: Array<{ id: string }>) { const { found } = await load(kind); return new Map(list.map((m) => { const g = found.get(m.id); return [m.id, g ? markets(g, kind) : new Error("not_in_offer")] as const; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
