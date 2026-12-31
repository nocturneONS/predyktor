// 888 Włochy (31.12.2026): kursy z platformy Kambi, zwykły JSON bez klucza, nazwy po angielsku. Kurs i linia w tysięcznych.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { isLeague, type League } from "../shared/nba";
import { isTour, TENNIS } from "../shared/tennis-book";
import { remember, withRobots, type Get } from "./http";
import { signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Any = Kind | "tennis";
type Outcome = { englishLabel?: string; label?: string; type?: string; odds?: number; line?: number; status?: string };
type Offer = { criterion: { id: number; englishLabel?: string; label?: string }; betOfferType?: { englishName?: string }; suspended?: boolean; outcomes: Outcome[] };
export type Listed = { event: { id: number; englishName?: string; homeName?: string; awayName?: string; start: string; state?: string; tags?: string[] }; betOffers?: Offer[] };
type Group = { termKey?: string; englishName?: string; groups?: Group[] };
type Place = { path: string; country: string; tournament: string }; export type Found = { item: Listed } & Place;
export const ORIGIN = "https://eu.offering-api.kambicdn.com";
const API = "/offering/v2018/888it/", Q = "?" + new URLSearchParams({ lang: "it_IT", market: "IT", client_id: "200", channel_id: "1", useCombined: "true" });
const SPORT: Record<Any, string> = { football: "football", nba: "basketball", euroleague: "basketball", nhl: "ice_hockey", nfl: "american_football", tennis: "tennis" };
const COUNTRY: Record<string, string> = { england: "Anglia", scotland: "Szkocja", germany: "Niemcy", italy: "Włochy", spain: "Hiszpania", france: "Francja", netherlands: "Holandia", belgium: "Belgia", portugal: "Portugalia", turkey: "Turcja", greece: "Grecja", usa: "USA" };
/** Ligi z drzewa rozgrywek: „football/england/premier_league”. */
export function places(root: { group: Group }, kind: Any) {
  const all: Place[] = [], walk = (g: Group, keys: string[], names: string[]) => { const k = g.termKey ? [...keys, g.termKey] : keys, n = g.englishName && g.termKey ? [...names, g.englishName] : names; if (g.groups?.length) g.groups.forEach((x) => walk(x, k, n)); else if (k[0] === SPORT[kind] && k.length > 1) all.push({ path: k.join("/"), country: kind === "football" ? COUNTRY[k[1]!] ?? "" : "", tournament: (kind === "tennis" ? n.slice(1).join(" ") : n.at(-1) ?? "").replace(/^The Championship$/, "Championship") }); };
  walk(root.group, [], []); const ok = (p: Place) => (kind === "football" ? p.country !== "" && leagueCode(p.country, p.tournament) !== null : kind === "tennis" ? !/itf|doubles|tournament_bets/.test(p.path) && isTour(p.tournament) : isLeague(p.tournament, kind));
  return { mine: all.filter(ok), seen: all.map((p) => p.path) };
}
export function matches(list: Iterable<Found>): RawMatch[] {
  return [...list].flatMap(({ item: { event: e }, country, tournament }): RawMatch[] => (!e.homeName || !e.awayName || (e.state && e.state !== "NOT_STARTED") || (e.tags && !e.tags.includes("MATCH")) ? [] : [{ id: String(e.id), country, tournament, start: e.start, home: e.homeName, away: e.awayName }]));
}
export function markets(x: Listed, kind: Any): RawMarket[] {
  const home = x.event.homeName ?? "", away = x.event.awayName ?? "", us = kind === "nba" || kind === "nfl" || kind === "euroleague";
  return (x.betOffers ?? []).map((b): RawMarket => {
    const name = (b.criterion.englishLabel ?? b.criterion.label ?? "").trim(), odds = (o: Outcome) => (b.suspended || (o.status && o.status !== "OPEN") || !o.odds ? null : o.odds / 1000), line = (o: Outcome) => (o.line === undefined ? null : o.line / 1000);
    const one = (n: string): RawMarket => ({ name: n, outcomes: b.outcomes.map((o) => ({ labels: [({ OT_ONE: "1", OT_CROSS: "X", OT_TWO: "2" } as Record<string, string>)[o.type ?? ""] ?? ""], odds: odds(o) })) });
    const sum = (n: string): RawMarket => ({ name: n, outcomes: b.outcomes.flatMap((o) => { const d = o.type === "OT_OVER" ? "Powyżej" : o.type === "OT_UNDER" ? "Poniżej" : null, l = line(o); return d && l !== null ? [{ labels: [`${d} ${l}`], line: l, odds: odds(o) }] : []; }) });
    const spread = (n: string): RawMarket => ({ name: n, outcomes: b.outcomes.flatMap((o) => { const t = o.type === "OT_ONE" ? home : o.type === "OT_TWO" ? away : null, l = line(o); return t && l !== null ? [{ labels: [`${t} (${signed(l)})`], odds: odds(o) }] : []; }) });
    if (kind === "football" && name === "Full Time" && b.outcomes.length === 3) return one("Wynik meczu");
    if (kind === "football" && name === "Total Goals") return sum("Liczba goli");
    if (kind === "football" && name === "Both Teams To Score") return { name: "Obie drużyny strzelą", outcomes: b.outcomes.map((o) => ({ labels: [o.type === "OT_YES" ? "Tak" : o.type === "OT_NO" ? "Nie" : ""], odds: odds(o) })) };
    if (us && name === "Moneyline - Including Overtime") return one(US[kind].winner);
    if (us && name === "Point Spread - Including Overtime") return spread(US[kind].handicap);
    if (us && name === "Total Points - Including Overtime") return sum(US[kind].total);
    if (kind === "tennis" && name === "Match Odds" && b.outcomes.length === 2) return one(TENNIS.winner);
    return { name: unknown(`${b.criterion.id} ${name} | ${b.betOfferType?.englishName ?? ""}`), outcomes: b.outcomes.map((o) => ({ labels: [[o.type, o.englishLabel ?? o.label, line(o)].filter((v) => v != null && v !== "").join(" ")], odds: odds(o) })) };
  });
}
export function sport888(raw: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const get = withRobots("sport888_it", raw), tree = remember(async () => JSON.parse(await get(API + "group.json" + Q)) as { group: Group });
  const load = remember(async (k) => {
    const kind = k as Any, { mine, seen } = places(await tree("tree"), kind), found = new Map<string, Found>();
    for (const p of mine) {
      const d = JSON.parse(await get(API + "listView/" + p.path + "/all/matches.json" + Q)) as { events?: Listed[] }; if (!Array.isArray(d.events)) throw new Error("sport888_it: nieznana odpowiedź");
      for (const x of d.events) found.set(String(x.event.id), { item: x, ...p });
    }
    return { found, seen };
  });
  const make = (kind: Any) => ({ ...base,
    async discover() { const { found, seen } = await load(kind); return { matches: matches(found.values()), seen: seen.slice(0, 80) }; },
    async markets(list: Array<{ id: string }>) { const { found } = await load(kind); return new Map(list.map((m) => { const f = found.get(m.id); return [m.id, f ? markets(f.item, kind) : new Error("not_in_offer")] as const; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
