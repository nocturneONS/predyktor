// Polymarket US (31.12.2026, właściciel, 10:38): publiczne API giełdy, bez klucza (docs.polymarket.us). Tylko dla USA.
// Cena to szansa od 0 do 1: kurs = 1 / cena, po której można kupić (najlepsza oferta sprzedaży), bez prowizji. Druga strona kosztuje 1 − najlepsza oferta kupna.
import { leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { isLeague, type League } from "../shared/nba";
import { TENNIS } from "../shared/tennis-book";
import { remember, withRobots, type Get } from "./http";
import { signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Any = Kind | "tennis"; type Amount = { value: string } | null;
type Side = { description?: string; long?: boolean; tradable?: boolean; teamId?: number; quote?: Amount; price?: string };
export type Market = { slug: string; title?: string; question?: string; sportsMarketType?: string; line?: number | null; active?: boolean; closed?: boolean; hidden?: boolean; bestBidQuote?: Amount; bestAskQuote?: Amount; marketSides?: Side[] };
export type Event = { id: string; title?: string; slug?: string; startTime?: string; startDate?: string; live?: boolean; ended?: boolean; closed?: boolean; teams?: Array<{ id: number; name?: string; alias?: string; ordering?: string }>; markets?: Market[] };
export const ORIGIN = "https://gateway.polymarket.us", LIMIT = 50, MAX_PAGES = 6;
const n = (a: Amount | undefined) => { const v = Number(a?.value); return a && Number.isFinite(v) ? v : null; };
/** Kurs dziesiętny z ceny; poza zakresem 0,01–0,99 nie ma sensownej oferty. */
export const decimal = (price: number | null) => (price !== null && price >= 0.01 && price <= 0.99 ? Math.round(1000 / price) / 1000 : null);
/** Ceny kupna obu stron. Zbyt szeroki rozstrzał (suma ponad 1,10) to pusty rynek, nie kurs. */
export function asks(m: Market): { long: number | null; short: number | null } {
  const ask = n(m.bestAskQuote), bid = n(m.bestBidQuote), short = bid === null ? null : Math.round((1 - bid) * 1e4) / 1e4; if (m.closed || m.hidden || m.active === false || ask === null || short === null || ask + short > 1.1) return { long: null, short: null };
  return { long: ask, short };
}
const SPORT: Record<Any, string> = { football: "", nba: "nba", euroleague: "", nhl: "nhl", nfl: "nfl", tennis: "" };
export function teams(e: Event): { home: string; away: string } | null {
  const by = (o: string) => e.teams?.find((t) => t.ordering?.toLowerCase() === o)?.name; const h = by("home"), a = by("away"); if (h && a) return { home: h, away: a };
  // Amerykański zapis: „goście vs. gospodarze”; do potwierdzenia w podglądzie.
  const t = (e.title ?? "").split(/ (?:vs\.?|@|at) /i).map((v) => v.trim()); return t.length === 2 && t[0] && t[1] ? { home: t[1], away: t[0] } : null;
}
export function matches(list: Iterable<Event>, tournament: string): RawMatch[] {
  return [...list].flatMap((e): RawMatch[] => { const t = teams(e), start = e.startTime ?? e.startDate; return !t || !start || e.live || e.ended || e.closed ? [] : [{ id: String(e.id), country: "USA", tournament, start, ...t }]; });
}
export function markets(e: Event, _kind: Any): RawMarket[] {
  return (e.markets ?? []).map((m): RawMarket => { const p = asks(m); return { name: unknown([m.sportsMarketType, m.title ?? m.question, m.line].filter((v) => v != null && v !== "").join(" | ")), outcomes: (m.marketSides ?? []).map((s) => ({ labels: [`${s.long ? "long" : "short"} ${s.description ?? ""} t${s.teamId ?? "-"} q${s.quote?.value ?? "-"}`], odds: decimal(s.long ? p.long : p.short) })) }; });
}
export function polymarket(raw: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const get = withRobots("polymarket_us", raw), leagues = remember(async () => (JSON.parse(await get("/v2/leagues?limit=50")) as { leagues?: Array<{ name?: string; slug: string }> }).leagues ?? []);
  const load = remember(async (k) => {
    const kind = k as Any, all = await leagues("l"), found = new Map<string, Event>(), seen = all.map((l) => `${l.slug} (${l.name ?? ""})`);
    if (SPORT[kind]) for (let i = 0; i < MAX_PAGES; i++) {
      const d = JSON.parse(await get(`/v2/leagues/${SPORT[kind]}/events?` + new URLSearchParams({ limit: String(LIMIT), offset: String(i * LIMIT), type: "sport" }))) as { events?: Event[] }; if (!Array.isArray(d.events)) throw new Error("polymarket_us: nieznana odpowiedź");
      for (const e of d.events) found.set(String(e.id), e); if (d.events.length < LIMIT) break;
    }
    const first = [...found.values()][0], sample = first ? JSON.stringify({ ...first, markets: undefined, description: undefined, tags: undefined, image: undefined }).slice(0, 2500) : "";
    return { found, seen: [...(sample ? [sample] : []), ...seen] };
  });
  const make = (kind: Any) => ({ ...base,
    async discover() { const { found, seen } = await load(kind); return { matches: matches(found.values(), kind.toUpperCase()), seen: seen.slice(0, 80) }; },
    async markets(list: Array<{ id: string }>) { const { found } = await load(kind); return new Map(list.map((m) => { const e = found.get(m.id); return [m.id, e ? markets(e, kind) : new Error("not_in_offer")] as const; })); } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
void [leagueCode, isLeague, TENNIS, signed, US];
