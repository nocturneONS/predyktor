// Betano.de (30.12.2026): strona sama pobiera ofertę z /api/… w JSON; robots.txt tego nie zamyka. Lista lig → liga → mecz.
import { leagueCode, norm, type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isLeague, type League } from "../shared/nba";
import { remember, type Get } from "./http";
import { league, unknown, type Kind } from "./names";
import type { Book } from "./index";

type Selection = { name: string; price: number; handicap?: number };
export type BetanoMarket = { type: string; name: string; handicap?: number; selections?: Selection[]; tableLayout?: { rows?: Array<{ groupSelections?: Array<{ selections?: Selection[] }> }> } };
export type BetanoEvent = { id: string; url?: string; startTime: number; liveNow?: boolean; regionName: string; leagueName: string; participants?: Array<{ name: string }>; markets?: BetanoMarket[] };
type Catalogue = { regionGroups?: Array<{ regions?: Array<{ name: string; leagues?: Array<{ name: string; url: string }> }> }> };
export const ORIGIN = "https://www.betano.de";
/** Adresy sportów sprawdzone 30.12.2026; NFL dopiszemy, gdy zobaczymy adres. */
const SPORT: Partial<Record<Kind | "tennis", string>> = { football: "fussball", nba: "basketball", euroleague: "basketball", nhl: "eishockey", tennis: "tennis" };

export const leagues = (c: Catalogue) => (c.regionGroups ?? []).flatMap((g) => g.regions ?? []).flatMap((r) => (r.leagues ?? []).map((l) => ({ region: r.name, name: l.name, url: l.url })));
export function wanted(kind: Kind | "tennis", l: { region: string; name: string }): boolean {
  if (kind === "tennis") return !/\((D|M)\)|doppel|mixed|h2h|itf|utr/i.test(l.name); // debel i spotkania drużynowe odpadają
  const x = league(l.region, l.name); return kind === "football" ? leagueCode(x.country, x.tournament) !== null : isLeague(l.name, kind);
}
export function matches(events: BetanoEvent[], kind: Kind | "tennis"): RawMatch[] {
  return events.flatMap((e): RawMatch[] => { const [h, a, more] = e.participants ?? []; if (e.liveNow || !h || !a || more || !e.url?.startsWith("/quoten/")) return [];
    const x = league(e.regionName, e.leagueName); return [{ id: e.id, country: kind === "tennis" ? e.regionName : x.country, tournament: x.tournament, start: e.startTime, home: h.name.trim(), away: a.name.trim() }]; });
}
/** Adres meczu to nazwy drużyn i numer, np. /quoten/leeds-united-everton-fc/97053866/. */
export const path = (m: { id: string; home: string; away: string }) => `/api/quoten/${norm(m.home + " " + m.away).replace(/ /g, "-")}/${m.id}/`;
const all = (m: BetanoMarket) => [...(m.selections ?? []), ...(m.tableLayout?.rows ?? []).flatMap((r) => (r.groupSelections ?? []).flatMap((g) => g.selections ?? []))];
export function markets(e: BetanoEvent, kind: Kind | "tennis"): RawMarket[] {
  return (e.markets ?? []).map((m): RawMarket => {
    const outs = all(m);
    if (kind === "football" && m.type === "MRES") return { name: "Wynik meczu", outcomes: outs.map((o) => ({ labels: [o.name], odds: o.price })) };
    if (kind === "football" && m.type === "BTSC") return { name: "Obie drużyny strzelą", outcomes: outs.map((o) => ({ labels: [o.name === "Ja" ? "Tak" : o.name === "Nein" ? "Nie" : ""], odds: o.price })) };
    if (kind === "football" && m.type === "HCTG") return { name: "Liczba goli", outcomes: outs.flatMap((o) => { const x = /^(Über|Unter) (\d+(?:[.,]\d+)?)$/.exec(o.name), line = x && Number(x[2]!.replace(",", ".")); return x && line === o.handicap ? [{ labels: [`${x[1] === "Über" ? "Powyżej" : "Poniżej"} ${line}`], line, odds: o.price }] : []; }) };
    return { name: unknown(`${m.type} ${m.name}`), line: m.handicap || undefined, outcomes: outs.map((o) => ({ labels: [o.name + (o.handicap ? ` [${o.handicap}]` : "")], odds: o.price })) };
  });
}
export function betano(get: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const json = async (p: string) => { const d = JSON.parse(await get(p)) as { data?: any }; if (!d.data) throw new Error("betano_de: nieznana odpowiedź"); return d.data; };
  const list = remember((sport) => json(`/api/sport/${sport}/`) as Promise<Catalogue>);
  const make = (kind: Kind | "tennis") => ({ ...base,
    async discover() {
      const sport = SPORT[kind]; if (!sport) return { matches: [], seen: [kind + ": adres sportu nieznany"] };
      const known = leagues(await list(sport)), ours = known.filter((l) => wanted(kind, l)), out: RawMatch[] = [];
      for (const l of ours.slice(0, 20)) { const d = await json("/api" + l.url) as { blocks?: Array<{ events?: BetanoEvent[] }> }; out.push(...matches((d.blocks ?? []).flatMap((b) => b.events ?? []), kind)); }
      return { matches: out, seen: (ours.length ? ours : known).map((l) => l.region + ": " + l.name) };
    },
    markets: (refs: Array<{ id: string; home: string; away: string }>) => oneByOne(refs, async (m) => {
      const d = await json(path(m)), e = (d.event ?? d) as BetanoEvent; if (String(e.id) !== m.id) throw new Error("betano_de: inny mecz pod adresem"); return e.liveNow ? [] : markets(e, kind); }) });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
