// Zakłady na zawodników NBA, NFL i NHL (public.nba_player_lines, public.nfl_player_lines, public.nhl_player_lines): wspólne nazwy dla Value Bets i dla „Dodaj typ” (właściciel, 27.12.2026).
// Dokładamy je tylko tam, gdzie admin wybiera lub ma już wybrany zakład; reguły i Value Bets czytają linie osobno. Wynik takiego typu admin wpisuje ręcznie.
import { HOME_COUNTRY } from "../shared/bookmakers";
import type { Book, Market, Offer } from "./sport-tips";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
type Line = [number, number | null, number | null];
export type LinesRow = { provider: string; id: string; open: Record<string, Line>; current: Record<string, Line>; checked_at: string };
const num = (v: number) => String(v).replace(".", ",");
/** Nazwa rynku, jednostka i typowy rozrzut wyniku wokół linii. */
export const STATS: Record<string, [name: string, unit: string, scale: number]> = { pts: ["Punkty zawodnika", "punktu", 6.5], reb: ["Zbiórki zawodnika", "zbiórki", 2.7], ast: ["Asysty zawodnika", "asysty", 2.3], "3pt": ["Trójki zawodnika", "trójki", 1.4], stl: ["Przechwyty zawodnika", "przechwytu", 1], blk: ["Bloki zawodnika", "bloku", 1],
  pr: ["Punkty i zbiórki zawodnika", "pkt i zb.", 7.5], pa: ["Punkty i asysty zawodnika", "pkt i as.", 7.5], ra: ["Zbiórki i asysty zawodnika", "zb. i as.", 3.8], pra: ["Punkty, zbiórki i asysty zawodnika", "pkt, zb. i as.", 8.5],
  pass_yds: ["Jardy podaniami zawodnika", "jarda podaniami", 65], pass_cmp: ["Celne podania zawodnika", "celnego podania", 5.5], pass_att: ["Próby podań zawodnika", "próby podania", 8], pass_td: ["Podania na przyłożenie zawodnika", "podania na przyłożenie", 1], rush_yds: ["Jardy biegiem zawodnika", "jarda biegiem", 21], carries: ["Biegi zawodnika", "biegu", 4], rec_yds: ["Jardy po przyjęciu zawodnika", "jarda po przyjęciu", 20], rec: ["Przyjęcia zawodnika", "przyjęcia", 1.6],
  goals: ["Gole zawodnika", "gola", 0.6], assists: ["Asysty zawodnika", "asysty", 0.7], points: ["Punkty zawodnika", "punktu", 0.9], shots: ["Celne strzały zawodnika", "celnego strzału", 1.6] };
const DOUBLE: Record<string, string> = { dd: "double-double", td: "triple-double" };
export const statName = (stat: string): string | null => (DOUBLE[stat] ? "Statystyki zawodnika" : STATS[stat]?.[0] ?? null);
export const playerLabel = (name: string, stat: string, side: string, line: number | null) =>
  DOUBLE[stat] ? `${name}: ${side === "over" ? "" : "bez "}${DOUBLE[stat]}` : `${name} ${side === "over" ? "powyżej" : "poniżej"} ${num(line!)} ${STATS[stat]![1]}`;
/** Punkty mają klucz z wcześniejszych typów i reguł. */
export const playerMarketKey = (stat: string, sport = "nba") => (sport !== "nba" ? sport.toUpperCase() + "_PLAYER_" + stat.toUpperCase() : stat === "pts" ? "NBA_PLAYER_POINTS" : "NBA_PLAYER_" + stat.toUpperCase());
export const isPlayerMarket = (key: string) => /^(NBA|NFL|NHL)_PLAYER_/.test(key);

/** Rynki zawodników jednego meczu; każda linia osobno, zawodnicy bez pewnego imienia i nazwiska pominięci. */
export function playerMarkets(o: Offer, rows: LinesRow[], names: Map<string, string>): Market[] {
  const mine = rows.filter((x) => o.refs.some((f) => f.provider === x.provider && f.id === x.id)), out = new Map<string, Market & { order: string }>();
  for (const x of mine) for (const [id, [line, ...prices]] of Object.entries(x.current)) {
    const [key, stat] = id.split("|") as [string, string], name = names.get(key), market = statName(stat); if (!name || !market) continue;
    for (const [i, side] of [[0, "over"], [1, "under"]] as const) {
      const odds = prices[i]; if (!odds || !(odds > 1)) continue;
      const m = out.get(id + line) ?? { market_key: playerMarketKey(stat, o.sport), line, name: market, selections: [], order: `${String(Object.keys(STATS).concat("dd", "td").indexOf(stat)).padStart(2, "0")} ${name}` }; out.set(id + line, m);
      let s = m.selections.find((q) => q.selection_key === key + "|" + side);
      if (!s) m.selections.push(s = { selection_key: key + "|" + side, line, label: playerLabel(name, stat, side, line), best: null, books: [] });
      const a = x.open[id], was = a?.[0] === line ? a[i + 1] : null, open = was && was > 1 ? was : odds;  // przy innej linii kurs otwarcia nie jest porównywalny
      s.books.push({ provider: x.provider, open, current: odds, change_pct: Number(((odds - open) / open * 100).toFixed(2)), history: [] } as Book);
    }
  }
  for (const m of out.values()) { m.selections.sort((a, b) => (a.selection_key.endsWith("over") ? 0 : 1) - (b.selection_key.endsWith("over") ? 0 : 1)); for (const s of m.selections) { s.books.sort((a, b) => b.current - a.current); s.best = { provider: s.books[0]!.provider, odds: s.books[0]!.current }; } }
  return [...out.values()].sort((a, b) => a.order.localeCompare(b.order, "pl") || a.line! - b.line!).map(({ order: _order, ...m }) => m);
}

/** Świeże linie zawodników z nadchodzących meczów. */
export const playerRows = async (sql: Sql, sport: "nba" | "nfl" | "nhl"): Promise<LinesRow[]> => (sport === "nba" ? await sql`SELECT p.provider, p.provider_match_id AS id, p.open, p.current, p.checked_at FROM public.nba_player_lines p JOIN public.nba_matches m USING (provider, provider_match_id) WHERE m.start_at > now() AND p.checked_at > now() - interval '8 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active)`
  : sport === "nfl" ? await sql`SELECT p.provider, p.provider_match_id AS id, p.open, p.current, p.checked_at FROM public.nfl_player_lines p JOIN public.nfl_matches m USING (provider, provider_match_id) WHERE m.start_at > now() AND p.checked_at > now() - interval '8 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active)`
  : await sql`SELECT p.provider, p.provider_match_id AS id, p.open, p.current, p.checked_at FROM public.nhl_player_lines p JOIN public.nhl_matches m USING (provider, provider_match_id) WHERE m.start_at > now() AND p.checked_at > now() - interval '8 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active)`) as LinesRow[];

export async function withPlayerMarkets(sql: Sql, offers: Offer[]): Promise<Offer[]> {
  const sport = (["nba", "nfl", "nhl"] as const).find((s) => offers.some((o) => o.sport === s)); if (!sport) return offers;
  const rows = await playerRows(sql, sport), names = new Map((sport === "nba" ? await sql`SELECT substr(key, 8) AS key, name FROM public.nba_form WHERE key LIKE 'player:%'` : await sql`SELECT key, name FROM public.player_form WHERE sport = ${sport}`).map((x) => [String(x.key), String(x.name)] as const));
  return offers.map((o) => (o.sport === sport ? { ...o, markets: [...o.markets, ...playerMarkets(o, rows, names)] } : o));
}
