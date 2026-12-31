// Sportingbet.de i bwin.de (31.12.2026), pisemna zgoda obu firm według właściciela: lista meczów sportu od razu z głównymi rynkami w JSON, jedna platforma. robots.txt nie zamyka /cds-api/.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { isLeague, type League } from "../shared/nba";
import { TENNIS } from "../shared/tennis-book";
import { remember, type Get } from "./http";
import { league, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Name = { value: string; short?: string }; type Any = Kind | "tennis";
type Option = { name: Name; sourceName?: Name; status: string; totalsPrefix?: string; price?: { odds?: number }; parameters?: { optionTypes?: string[] } };
type Market = { name: Name; attr?: string; status: string; parameters?: Array<{ key: string; value: string }>; options: Option[] };
type Game = { name: Name; attr?: string; visibility?: string; results?: Array<{ name: Name; sourceName?: Name; totalsPrefix?: string; odds?: number; visibility?: string }> };
export type Fixture = { id: string; name: Name; startDate: string; stage: string; isOpenForBetting?: boolean; isVirtual?: boolean; region: { name: Name }; competition: { name: Name }; participants: Array<{ name: Name; properties?: { type?: string } }>; optionMarkets?: Market[]; games?: Game[] };
export const ORIGIN = "https://www.sportingbet.de", BWIN = "https://www.bwin.de", TAKE = 50, MAX_PAGES = 12;
/** Identyfikator strony (jawny, ten sam dla każdego gościa) podaje wrangler; bez niego serwis odpowiada błędem 400. */
export const headers = (origin: string) => ({ accept: "application/json, text/plain, */*", referer: origin + "/de/sports", "x-bwin-browser-url": origin + "/de/sports", "x-device-type": "desktop" });
const SPORT: Record<Any, number> = { football: 4, tennis: 5, nba: 7, euroleague: 7, nfl: 11, nhl: 12 };

/** Drużyny w kolejności z tytułu. „A - B”: gospodarz pierwszy; „A bei B”: goście pierwsi. */
export function sides(f: Fixture): { first: string; second: string; swapped: boolean } | null {
  const swapped = f.name.value.includes(" bei "), t = f.name.value.split(swapped ? " bei " : " - ").map((v) => v.trim()), of = (type: string) => f.participants.filter((p) => p.properties?.type === type).map((p) => p.name.value.trim());
  const [h, a] = [of("HomeTeam"), of("AwayTeam")]; if (!swapped && h.length === 1 && a.length === 1) return { first: h[0]!, second: a[0]!, swapped };
  return t.length === 2 && t.every((v) => f.participants.some((p) => p.name.value.trim() === v)) ? { first: t[0]!, second: t[1]!, swapped } : null;
}
/** „Dino Prizmic (CRO)” → „Dino Prizmic”. */
const bareName = (v: string) => v.replace(/\s*\([A-Z]{3}\)$/, "").trim();
export function matches(list: Fixture[]): RawMatch[] {
  return list.flatMap((f): RawMatch[] => { const s = sides(f); if (f.stage !== "PreMatch" || f.isVirtual || !s) return [];
    return [{ id: f.id, ...league(f.region.name.value, f.competition.name.value), start: f.startDate, home: bareName(s.swapped ? s.second : s.first), away: bareName(s.swapped ? s.first : s.second) }]; });
}
/** Starszy zapis („games”) ma te same nazwy i pola, tylko inaczej ułożone. */
const all = (f: Fixture): Market[] => [...(f.optionMarkets ?? []), ...(f.games ?? []).map((g): Market => ({ name: g.name, attr: g.attr, status: g.visibility ?? "Visible", options: (g.results ?? []).map((r) => ({ name: r.name, sourceName: r.sourceName, totalsPrefix: r.totalsPrefix, status: r.visibility ?? "Visible", price: { odds: r.odds } })) }))];
const num = (v: unknown) => { const n = Number(String(v ?? "").replace(",", ".")); return v == null || v === "" || !Number.isFinite(n) ? null : n; };
export function markets(f: Fixture, kind: Any): RawMarket[] {
  const s = sides(f); if (!s) return []; const home = s.swapped ? s.second : s.first, away = s.swapped ? s.first : s.second;
  return all(f).map((m): RawMarket => {
    const p = (k: string) => m.parameters?.find((x) => x.key === k)?.value, name = m.name.value.trim(), odds = (o: Option) => (f.isOpenForBetting !== false && m.status === "Visible" && o.status === "Visible" ? o.price?.odds ?? null : null);
    // Strona: numer z tytułu, a gdy go nie ma, dokładna nazwa. Nazwa skrócona („NO Illinois -7,5”) wynika z kolejności: pierwsza drużyna z tytułu stoi pierwsza.
    const bare = (o: Option) => o.name.value.replace(/\s\(?[+-]?\d+(?:,\d+)?\)?$/, "").trim(), exact = (o: Option) => (bare(o) === s.first ? 0 : bare(o) === s.second ? 1 : null);
    const pos = (o: Option): number | null => { const n = o.sourceName?.value; if (n === "1" || n === "2") return Number(n) - 1; const e = exact(o); if (e !== null || m.options.length !== 2) return e; const other = m.options[o === m.options[0] ? 1 : 0]!, x = exact(other); return x !== null ? 1 - x : m.options.indexOf(o); };
    const label = (o: Option) => { const i = pos(o); return i === null ? "" : (i === 0) !== s.swapped ? "1" : "2"; }, draw = (o: Option) => o.name.value === "X" || !!o.parameters?.optionTypes?.includes("Draw");
    const one = (n: string): RawMarket => ({ name: n, outcomes: m.options.map((o) => ({ labels: [draw(o) ? "X" : label(o)], odds: odds(o) })) });
    const sum = (n: string): RawMarket => ({ name: n, outcomes: m.options.flatMap((o) => { const d = /^(Mehr|Weniger) als (\d+(?:,\d+)?)$/.exec(o.name.value.trim()), l = num(d?.[2]); return d && l !== null ? [{ labels: [`${d[1] === "Mehr" ? "Powyżej" : "Poniżej"} ${l}`], line: l, odds: odds(o) }] : []; }) });
    const spread = (n: string): RawMarket => ({ name: n, outcomes: m.options.flatMap((o) => { const h = /\s\(?([+-]?\d+(?:,\d+)?)\)?$/.exec(o.name.value)?.[1], t = label(o); return h && t ? [{ labels: [`${t === "1" ? home : away} (${h.replace(",", ".")})`], odds: odds(o) }] : []; }) });
    if (kind === "football" && p("Period") === "RegularTime" && p("Happening") === "Goal") {
      if (p("MarketType") === "3way" && name === "Spielresultat") return one("Wynik meczu");
      if (p("MarketType") === "BTTS" && name === "Beide Teams treffen") return { name: "Obie drużyny strzelą", outcomes: m.options.map((o) => ({ labels: [o.name.value === "Ja" ? "Tak" : o.name.value === "Nein" ? "Nie" : ""], odds: odds(o) })) };
      if (p("MarketType") === "Over/Under" && name === "Gesamtanzahl Tore") return sum("Liczba goli");
    }
    if (kind === "nhl") {
      if (name === "2-Weg (inkl. Verl. und Pen.)") return one(US.nhl.winner);
      if (name === "3-Weg (reguläre Spielzeit)") return one("Wynik meczu");
      if (name === "Handicap (inkl. Verlängerung und Penaltyschießen)") return spread(US.nhl.handicap);
      if (name === "Gesamt (inkl. Verlängerung und Penalties)") return sum(US.nhl.total);
    }
    if (kind === "nba" || kind === "nfl" || kind === "euroleague") {
      // Nazwy z podglądu 31.12.2026, 0:34 (NBA „Siegerwette”, NFL po angielsku) i starszy zapis z meczów uczelnianych. Sumy drużyn mają inne nazwy i nie wchodzą.
      const type = p("MarketType"), full = type === undefined || p("Period") === "FullTime", q1 = kind === "nba" && p("Period") === "FirstQuarter";
      if (full && /^(Siegwette|Siegerwette|Moneyline)$/.test(name) && m.options.length === 2) return one(US[kind].winner);
      if (full && (type === "2wayHandicap" || name === "Spread")) return spread(US[kind].handicap);
      if (full && /^(Gesamt|Gesamtzahl|Totals)$/.test(name)) return sum(US[kind].total);
      if (q1 && type === "2wayHandicap") return spread("1. kwarta handicap");
      if (q1 && name === "1. Viertel gesamt") return sum("1. kwarta liczba punktów");
    }
    // Tenis: „D. Prizmic” przy „Dino Prizmic (CRO)”, więc stronę wskazuje nazwisko, a nie kolejność.
    if (kind === "tennis" && name === "Sieger" && m.options.length === 2) {
      const last = (v: string) => bareName(v).split(/[\s.]+/).pop()!, [h, a] = [last(home), last(away)];
      return { name: TENNIS.winner, outcomes: m.options.map((o) => { const l = last(o.name.value); return { labels: [h === a ? "" : l === h ? "1" : l === a ? "2" : ""], odds: odds(o) }; }) };
    }
    return { name: unknown([p("MarketType"), p("Period"), p("TemplateId"), name, m.attr].filter(Boolean).join(" ")), outcomes: m.options.map((o) => ({ labels: [o.name.value], odds: odds(o) })) };
  });
}
export function sportingbet(get: Get, base: Pick<Book["football"], "provider" | "role">, env: { SPORTINGBET_ACCESS_ID?: string; BWIN_ACCESS_ID?: string }): Book {
  const access = base.provider === "bwin_de" ? env.BWIN_ACCESS_ID : env.SPORTINGBET_ACCESS_ID;
  const load = remember(async (sport) => {
    if (!access) throw new Error(base.provider + ": brak identyfikatora strony"); const found = new Map<string, Fixture>();
    for (let i = 0; i < MAX_PAGES; i++) {
      const q = new URLSearchParams({ "x-bwin-accessid": access, lang: "de", country: "DE", userCountry: "DE", state: "Latest", offerMapping: "Filtered", offerCategories: "Gridable", fixtureCategories: "Gridable,NonGridable,Other", fixtureTypes: "Standard,PairGame", sportIds: sport, isPriceBoost: "false", statisticsModes: "None", skip: String(i * TAKE), take: String(TAKE), sortBy: "Tags" });
      const d = JSON.parse(await get("/cds-api/bettingoffer/fixtures?" + q)) as { fixtures?: Fixture[]; totalCount?: number }; if (!Array.isArray(d.fixtures)) throw new Error(base.provider + ": nieznana odpowiedź");
      for (const f of d.fixtures) found.set(f.id, f); if (d.fixtures.length < TAKE || (i + 1) * TAKE >= Number(d.totalCount ?? 0)) break;
    }
    return found;
  });
  const make = (kind: Any) => ({ ...base,
    async discover() { const m = matches([...(await load(String(SPORT[kind]))).values()]), mine = m.filter((x) => (kind === "football" ? leagueCode(x.country, x.tournament) !== null : kind === "tennis" || isLeague(x.tournament, kind))); return { matches: mine, seen: [...new Set(m.map((x) => x.country + ": " + x.tournament))].slice(0, 80) }; },
    async markets(list: Array<{ id: string }>) { const l = await load(String(SPORT[kind])); return new Map(list.map((m) => { const f = l.get(m.id); return [m.id, f ? markets(f, kind) : new Error("not_in_offer")] as const; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
