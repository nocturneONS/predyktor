// Value Bets: zbiera z bazy wszystkie linie (tenis, piłka, NBA z zawodnikami, NHL, CS2) i szuka spóźnionych bukmacherów po każdej partii kursów.
import { HOME_COUNTRY, type Country } from "../shared/bookmakers";
import { lateItems, saveLate, type LateBet, type LateItem, type LateQuote } from "../shared/late-odds";
import { loadTennisBooks, tennisRows } from "../shared/tennis-country";
import { buildTennisOffers, tennisOffers, type RowOffer } from "./rule-runner";
import { loadOffers, type Offer } from "./sport-tips";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> }
const num = (v: number) => String(v).replace(".", ",");
/** Typowy rozrzut wyniku wokół linii: tylko do ustawienia kolejności kafelków. */
const SCALE: Record<string, number> = { NBA_TOTAL_POINTS: 18, NBA_HANDICAP: 13.5, NBA_Q1_TOTAL: 8.2, NBA_Q1_HANDICAP: 8.2, NHL_TOTAL_GOALS: 2.4, NHL_TOTAL_GOALS_60: 2.4, NHL_HANDICAP: 2.4 };
const STATS: Record<string, [name: string, unit: string, scale: number]> = { pts: ["Punkty zawodnika", "punktu", 6.5], reb: ["Zbiórki zawodnika", "zbiórki", 2.7], ast: ["Asysty zawodnika", "asysty", 2.3], "3pt": ["Trójki zawodnika", "trójki", 1.4], stl: ["Przechwyty zawodnika", "przechwytu", 1], blk: ["Bloki zawodnika", "bloku", 1],
  pr: ["Punkty i zbiórki zawodnika", "pkt i zb.", 7.5], pa: ["Punkty i asysty zawodnika", "pkt i as.", 7.5], ra: ["Zbiórki i asysty zawodnika", "zb. i as.", 3.8], pra: ["Punkty, zbiórki i asysty zawodnika", "pkt, zb. i as.", 8.5] };

/** Zakłady jednego meczu: ten sam rynek i strona na wszystkich liniach razem. */
export function betsFromOffer(o: RowOffer): LateBet[] {
  const out = new Map<string, LateBet & { labels: Map<number | null, string> }>();
  for (const m of o.markets) for (const s of m.selections) {
    // Tenis ma wiele linii gemów naraz, a zakład łączony kilka warunków: porównujemy tylko tę samą linię.
    const own = o.sport === "tennis" || o.sport === "cs2" || m.market_key === "NBA_WINNER_TOTAL" || !(m.market_key in SCALE), key = [m.market_key, s.selection_key, own ? s.line ?? "" : ""].join("|");
    const b = out.get(key) ?? { sport: o.sport, event_id: o.event_id ?? o.sport + ":" + o.match_key, event_start: o.start_at, home: o.home, away: o.away, competition: o.league, market: m.market_key, market_name: m.name, side: s.selection_key,
      harder: own ? 0 : s.selection_key === "over" ? 1 : -1, scale: SCALE[m.market_key] ?? 1, labels: new Map<number | null, string>(), label: (l: number | null) => b.labels.get(l) ?? s.label, quotes: [] as LateQuote[] } as LateBet & { labels: Map<number | null, string> };
    out.set(key, b); b.labels.set(s.line, s.label);
    for (const q of s.books) b.quotes.push({ provider: q.provider, line: s.line, odds: q.current, open_line: q.open_line === undefined ? s.line : q.open_line, open: q.first ?? q.open, checked_at: q.checked_at ?? null });
  }
  return [...out.values()];
}

type Line = [number, number | null, number | null];
export type LinesRow = { provider: string; id: string; open: Record<string, Line>; current: Record<string, Line>; checked_at: string };
/** Linie zawodników NBA. Bez pewnego imienia i nazwiska zawodnika nie pokazujemy. */
export function betsFromPlayers(o: Offer, rows: LinesRow[], names: Map<string, string>): LateBet[] {
  const mine = rows.filter((x) => o.refs.some((f) => f.provider === x.provider && f.id === x.id));
  return [...new Set(mine.flatMap((x) => Object.keys(x.current)))].flatMap((id) => {
    const [key, stat] = id.split("|") as [string, string], name = names.get(key); if (!name) return [];
    const double = stat === "dd" ? "double-double" : stat === "td" ? "triple-double" : null, def = STATS[stat]; if (!double && !def) return [];
    return ([[1, "over"], [2, "under"]] as const).map(([i, side]): LateBet => ({ sport: "nba", event_id: "nba:" + o.match_key, event_start: o.start_at, home: o.home, away: o.away, competition: o.league, market: "NBA_PLAYER_" + stat.toUpperCase(), market_name: double ? "Statystyki zawodnika" : def![0], side: key + "|" + side, harder: double ? 0 : side === "over" ? 1 : -1, scale: def?.[2] ?? 1,
      label: (l) => (double ? `${name}: ${side === "over" ? "" : "bez "}${double}` : `${name} ${side === "over" ? "powyżej" : "poniżej"} ${num(l!)} ${def![1]}`),
      quotes: mine.flatMap((x) => { const c = x.current[id], a = x.open[id], odds = c?.[i]; return c && odds ? [{ provider: x.provider, line: c[0], odds, open_line: a?.[0] ?? c[0], open: a?.[i] ?? odds, checked_at: new Date(x.checked_at).toISOString() }] : []; }) }));
  });
}

export async function runLate(sql: Sql, bucket: Bucket, now = new Date(), country: Country = HOME_COUNTRY): Promise<{ bets: number; items: number; by_sport: Record<string, number>; errors: string[] }> {
  const items: LateItem[] = [], errors: string[] = [], by_sport: Record<string, number> = {}; let bets = 0;
  const home = country === HOME_COUNTRY, sports = (["tennis", "football", "nba", "nhl", "cs2"] as const).filter((s) => home || s !== "cs2");
  for (const sport of sports) try {
    const offers: RowOffer[] = sport === "tennis" ? (home ? await tennisOffers(sql) : buildTennisOffers(tennisRows(await loadTennisBooks(sql, country)))) : await loadOffers(sql, sport, true, country), list = offers.flatMap(betsFromOffer);
    if (sport === "nba" && offers.length) {
      const rows = await sql`SELECT p.provider, p.provider_match_id AS id, p.open, p.current, p.checked_at FROM public.nba_player_lines p JOIN public.nba_matches m USING (provider, provider_match_id) WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active)` as LinesRow[];
      const names = new Map((await sql`SELECT key, name FROM public.nba_form WHERE key LIKE 'player:%'`).map((x) => [String(x.key).slice(7), String(x.name)] as const));
      list.push(...(offers as Offer[]).flatMap((o) => betsFromPlayers(o, rows, names)));
    }
    const got = lateItems(list); bets += list.length; items.push(...got); by_sport[sport] = got.length;
  } catch (e) { errors.push(sport + ": " + (e instanceof Error ? e.message : String(e)).slice(0, 200)); }
  // Gdy nie dało się policzyć niczego, zostaje poprzednia lista (starsza niż 12 godzin i tak znika).
  if (errors.length < sports.length) await saveLate(bucket, items.sort((a, b) => b.score - a.score), now, country);
  return { bets, items: items.length, by_sport, errors };
}
