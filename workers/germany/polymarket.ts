// Polymarket US (31.12.2026, właściciel, 10:38): publiczne API giełdy, bez klucza (docs.polymarket.us). Tylko dla USA.
// Cena to szansa od 0 do 1: kurs = 1 / cena, po której można kupić (najlepsza oferta sprzedaży), bez prowizji. Druga strona kosztuje 1 − najlepsza oferta kupna.
import { type RawMarket, type RawMatch } from "../shared/football";
import { type League } from "../shared/nba";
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
  football: { epl: ["Anglia", "Premier League"], lal: ["Hiszpania", "LaLiga"], bun: ["Niemcy", "Bundesliga"], sea: ["Włochy", "Serie A"], lg1: ["Francja", "Ligue 1"], ere: ["Holandia", "Eredivisie"], ligpor: ["Portugalia", "Liga Portugal"], mls: ["USA", "MLS"] },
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
const FULL = /^(basketball|football|hockey)_team_full_game_(winner|spread|total)$/;
export function markets(e: Event, kind: Any): RawMarket[] {
  const t = teams(e, isUs(kind)), list = e.markets ?? []; if (!t) return [];
  // Drużyna strony: numer drużyny z rynku na zwycięzcę, a jego strony po nazwie („Spurs” kończy „SA Spurs”), gdy pasuje tylko do jednej z nich.
  const named = (v: string | undefined) => { const d = (v ?? "").trim().toLowerCase(), fit = (x: string) => { const y = x.toLowerCase(); return !!d && (y === d || y.endsWith(" " + d) || d.endsWith(" " + y)); }, h = fit(t.home), a = fit(t.away); return h === a ? "" : h ? "1" : "2"; };
  const ids = new Map<number, string>(); for (const m of list) if (/_full_game_winner$/.test(m.sportsMarketType ?? "")) for (const s of m.marketSides ?? []) if (s.teamId && named(s.description)) ids.set(s.teamId, named(s.description));
  // Lista drużyn ma kolejność z tytułu; w piłce rynek bywa podpisany inną nazwą klubu („Rayo Vallecano” i „Rayo Vallecano de Madrid”).
  if (!isUs(kind) && e.teams?.length === 2) e.teams.forEach((x, i) => { const n = named(x.name); if (!n || n === String(i + 1)) ids.set(x.id, String(i + 1)); });
  const out: RawMarket[] = [], regular: RawMarket["outcomes"] = [];
  for (const m of list) {
    const p = asks(m), sides = m.marketSides ?? [], odds = (s: Side) => decimal(s.long ? p.long : p.short), type = m.sportsMarketType ?? "", title = (m.title ?? m.question ?? "").trim(), yes = sides.find((s) => s.long), line = m.line ?? null;
    const kindOf = isUs(kind) ? FULL.exec(type)?.[2] : undefined, us = US[kind as "nba"];
    const sum = (name: string) => ({ name, ...(line === null ? {} : { line }), outcomes: sides.flatMap((s) => (line !== null && /^(over|under)$/i.test(s.description ?? "") ? [{ labels: [`${/^over$/i.test(s.description!) ? "Powyżej" : "Poniżej"} ${line}`], line, odds: odds(s) }] : [])) });
    if (kindOf === "winner" && sides.length === 2) { out.push({ name: us.winner, outcomes: sides.map((s) => ({ labels: [named(s.description)], odds: odds(s) })) }); continue; }
    if (kindOf === "spread") { out.push({ name: us.handicap, outcomes: sides.flatMap((s) => { const i = ids.get(s.teamId ?? 0), h = Number(s.description); return i && s.description && Number.isFinite(h) ? [{ labels: [`${i === "1" ? t.home : t.away} (${signed(h)})`], odds: odds(s) }] : []; }) }); continue; }
    if (kindOf === "total") { out.push(sum(us.total)); continue; }
    // Wynik po czasie gry to trzy osobne rynki tak/nie: gospodarze, remis, goście. Bierzemy cenę „tak”.
    if ((type === "soccer_team_full_time_winner" && kind === "football") || (type === "hockey_team_regulation_winner" && kind === "nhl")) { const who = title.replace(/\s*\([^)]*\)\s*$/, ""), l = /^(tie|draw)$/i.test(who) ? "X" : named(who) || ids.get(yes?.teamId ?? 0) || ""; if (yes && l) { regular.push({ labels: [l], odds: odds(yes) }); continue; } }
    if (kind === "football" && type === "soccer_team_full_game_total") { out.push(sum("Liczba goli")); continue; }
    if (kind === "football" && type === "soccer_game_btts") { out.push({ name: "Obie drużyny strzelą", outcomes: sides.map((s) => ({ labels: [/^yes$/i.test(s.description ?? "") ? "Tak" : /^no$/i.test(s.description ?? "") ? "Nie" : ""], odds: odds(s) })) }); continue; }
    out.push({ name: unknown([type, title, line].filter((v) => v != null && v !== "").join(" | ")), outcomes: sides.map((s) => ({ labels: [`${s.long ? "long" : "short"} ${s.description ?? ""}`], odds: odds(s) })) });
  }
  if (regular.length === 3 && new Set(regular.map((o) => o.labels[0])).size === 3) out.unshift({ name: "Wynik meczu", outcomes: regular });
  return out.sort((a, b) => Number(a.name.startsWith("de: ")) - Number(b.name.startsWith("de: ")));
}
export function polymarket(raw: Get, base: Pick<Book["football"], "provider" | "role">): Book {
  const get = withRobots("polymarket_us", raw), slugs = remember(async () => { const all: Array<{ name?: string; slug: string }> = []; for (let i = 0; i < 5; i++) { const l = (JSON.parse(await get(`/v2/leagues?limit=50&offset=${i * 50}`)) as { leagues?: typeof all }).leagues ?? []; all.push(...l); if (l.length < 50) break; } return all; });
  const load = remember(async (k) => {
    const kind = k as Any, all = await slugs("l"), found = new Map<string, Found>();
    for (const [slug, [country, tournament]] of Object.entries(LEAGUES[kind])) {
      // Spis lig bywa niepełny (31.12.2026 bez NBA), więc pytamy wprost; ligi, której nie ma, nie liczymy jako błędu.
      for (let i = 0; i < MAX_PAGES; i++) {
        const text = await get(`/v2/leagues/${slug}/events?` + new URLSearchParams({ limit: String(LIMIT), offset: String(i * LIMIT), type: "sport" })).catch((e) => { if (/HTTP 404$/.test(String(e?.message))) return null; throw e; }); if (text === null) break; const d = JSON.parse(text) as { events?: Event[] }; if (!Array.isArray(d.events)) throw new Error("polymarket_us: nieznana odpowiedź");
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
        try { const full = f.event.slug ? await detail(f.event.slug) : f.event; out.set(m.id, markets({ ...full, title: f.event.title, teams: f.event.teams ?? full.teams }, kind)); } catch (e) { out.set(m.id, e instanceof Error ? e : new Error(String(e))); } }
      return out;
    } });
  return { football: make("football"), us: (l: League) => make(l), tennis: make("tennis") };
}
