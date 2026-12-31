// Polymarket US (31.12.2026, właściciel, 10:38): publiczne API giełdy, bez klucza (docs.polymarket.us). Tylko dla USA.
// Cena to szansa od 0 do 1: kurs = 1 / cena, po której można kupić (najlepsza oferta sprzedaży), bez prowizji. Druga strona kosztuje 1 − najlepsza oferta kupna.
import { type RawMarket, type RawMatch } from "../shared/football";
import { type League } from "../shared/nba";
import { TENNIS } from "../shared/tennis-book";
import { remember, withRobots, type Get } from "./http";
import { signed, unknown, US, type Kind } from "./names";
import type { Book } from "./index";

type Any = Kind | "tennis"; type Amount = { value: string } | null;
type Side = { description?: string; long?: boolean; tradable?: boolean; teamId?: number; quote?: Amount; price?: string };
export type Market = { slug: string; title?: string; question?: string; sportsMarketType?: string; line?: number | null; active?: boolean; closed?: boolean; hidden?: boolean; bestBidQuote?: Amount; bestAskQuote?: Amount; marketSides?: Side[] };
export type Event = { id: string; title?: string; slug?: string; startTime?: string; startDate?: string; live?: boolean; ended?: boolean; closed?: boolean; teams?: Array<{ id: number; name?: string; alias?: string; ordering?: string }>; markets?: Market[] };
export const ORIGIN = "https://gateway.polymarket.us", LIMIT = 50, MAX_PAGES = 6, GAP_US = 400;
const n = (a: Amount | undefined) => { const v = Number(a?.value); return a && Number.isFinite(v) ? v : null; };
/** Kurs dziesiętny z ceny; poza zakresem 0,01–0,99 nie ma sensownej oferty. */
export const decimal = (price: number | null) => (price !== null && price >= 0.01 && price <= 0.99 ? Math.round(1000 / price) / 1000 : null);
/** Ceny kupna obu stron. Zbyt szeroki rozstrzał (suma ponad 1,10) to pusty rynek, nie kurs. */
export function asks(m: Market): { long: number | null; short: number | null } {
  const ask = n(m.bestAskQuote), bid = n(m.bestBidQuote), short = bid === null ? null : Math.round((1 - bid) * 1e4) / 1e4; if (m.closed || m.hidden || m.active === false || ask === null || short === null || ask + short > 1.1) return { long: null, short: null };
  return { long: ask, short };
}
/** Ligi w Polymarket i ich nazwa u nas. */
const LEAGUES: Record<Any, Record<string, [country: string, tournament: string]>> = {
  football: { epl: ["Anglia", "Premier League"], lal: ["Hiszpania", "LaLiga"], bun: ["Niemcy", "Bundesliga"], sea: ["Włochy", "Serie A"], lig1: ["Francja", "Ligue 1"], fl1: ["Francja", "Ligue 1"], mls: ["USA", "MLS"] },
  nba: { nba: ["USA", "NBA"] }, nhl: { nhl: ["USA", "NHL"] }, nfl: { nfl: ["USA", "NFL"] }, euroleague: { euroleague: ["", "Euroleague"] }, tennis: { atp: ["", "ATP"], wta: ["", "WTA"] } };
export type Found = { event: Event; country: string; tournament: string };
/** Tytuł w ligach amerykańskich to „goście vs. gospodarze” (NBA, NFL i NHL, 31.12.2026); w piłce i tenisie pierwszy stoi gospodarz. Pełne nazwy bierzemy z listy drużyn. */
export function teams(e: Event, us: boolean): { home: string; away: string } | null {
  const t = (e.title ?? "").split(/ vs\.? /i).map((v) => v.trim()); if (t.length !== 2 || !t[0] || !t[1]) return null; return us ? { home: t[1], away: t[0] } : { home: t[0], away: t[1] };
}
const isUs = (kind: Any) => kind === "nba" || kind === "nhl" || kind === "nfl";
export function matches(list: Iterable<Found>, kind: Any): RawMatch[] {
  return [...list].flatMap(({ event: e, country, tournament }): RawMatch[] => { const t = teams(e, isUs(kind)), start = e.startTime ?? e.startDate; return !t || !start || e.live || e.ended || e.closed ? [] : [{ id: String(e.id), country, tournament, start, ...t }]; });
}
export function markets(e: Event, kind: Any): RawMarket[] {
  const t = teams(e, isUs(kind)); if (!t) return [];
  return (e.markets ?? []).map((m): RawMarket => {
    const p = asks(m), sides = m.marketSides ?? [], odds = (s: Side) => decimal(s.long ? p.long : p.short), type = m.sportsMarketType ?? "";
    // Drużyna strony: jej nazwa („Spurs”) kończy nazwę gości albo gospodarzy z tytułu („SA Spurs”), ale tylko jednej z nich.
    const side = (s: Side) => { const d = (s.description ?? "").toLowerCase(), h = !!d && t.home.toLowerCase().endsWith(d), a = !!d && t.away.toLowerCase().endsWith(d); return h === a ? "" : h ? "1" : "2"; };
    if (/_team_full_game_winner$/.test(type) && isUs(kind) && sides.length === 2) return { name: US[kind as "nba"].winner, outcomes: sides.map((s) => ({ labels: [side(s)], odds: odds(s) })) };
    return { name: unknown([type, m.title ?? m.question, m.line].filter((v) => v != null && v !== "").join(" | ")), outcomes: sides.map((s) => ({ labels: [`${s.long ? "long" : "short"} ${s.description ?? ""} t${s.teamId ?? "-"} q${s.quote?.value ?? "-"} b${m.bestBidQuote?.value ?? "-"} a${m.bestAskQuote?.value ?? "-"}`], odds: odds(s) })) };
  }).sort((a, b) => Number(/full_game|match_/.test(b.name)) - Number(/full_game|match_/.test(a.name)));
}
export function polymarket(raw: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const get = withRobots("polymarket_us", raw), slugs = remember(async () => { const all: Array<{ name?: string; slug: string }> = []; for (let i = 0; i < 5; i++) { const l = (JSON.parse(await get(`/v2/leagues?limit=50&offset=${i * 50}`)) as { leagues?: typeof all }).leagues ?? []; all.push(...l); if (l.length < 50) break; } return all; });
  const load = remember(async (k) => {
    const kind = k as Any, all = await slugs("l"), found = new Map<string, Found>();
    for (const [slug, [country, tournament]] of Object.entries(LEAGUES[kind])) { if (!all.some((l) => l.slug === slug)) continue;
      for (let i = 0; i < MAX_PAGES; i++) {
        const d = JSON.parse(await get(`/v2/leagues/${slug}/events?` + new URLSearchParams({ limit: String(LIMIT), offset: String(i * LIMIT), type: "sport" }))) as { events?: Event[] }; if (!Array.isArray(d.events)) throw new Error("polymarket_us: nieznana odpowiedź");
        for (const event of d.events) found.set(String(event.id), { event, country, tournament }); if (d.events.length < LIMIT) break;
      } }
    return { found, seen: all.map((l) => `${l.slug} (${l.name ?? ""})`) };
  });
  // Lista ma tylko główny rynek meczu; handicap i suma są w szczegółach.
  const detail = remember(async (slug) => { const d = JSON.parse(await get("/v1/events/slug/" + encodeURIComponent(slug))) as { event?: Event } & Event; return d.event ?? d; });
  const make = (kind: Any) => ({ ...base,
    async discover() { const { found, seen } = await load(kind); return { matches: matches(found.values(), kind), seen }; },
    async markets(list: Array<{ id: string }>) {
      const { found } = await load(kind), out = new Map<string, RawMarket[] | Error>();
      for (const m of list) { const f = found.get(m.id); if (!f) { out.set(m.id, new Error("not_in_offer")); continue; }
        try { const full = f.event.slug ? await detail(f.event.slug) : f.event; out.set(m.id, markets({ ...full, title: f.event.title }, kind)); } catch (e) { out.set(m.id, e instanceof Error ? e : new Error(String(e))); } }
      return out;
    } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
void [TENNIS, signed];
