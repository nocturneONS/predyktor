// Dropping odds: piłka nożna (decyzja właściciela 23.12.2026). Zasada jak w tenisie: co najmniej 3 bukmacherów obniżyło
// kurs o min. 5% od pierwszego zapisanego u nich kursu. Remis pominięty, bo nigdy nie jest typem ani sygnałem.
// Liczone po każdej partii i zapisywane w prywatnym R2. Nie wpływa na Value Bets ani na wybór typów.
import { countryKey, HOME_COUNTRY, scoped, type Scope } from "./bookmakers";
import { footballRows } from "./football-country";
import { otherOdds, type DroppingOddsEvent, type OtherOdds } from "./dropping-odds";
import { footballGame } from "./value-differences";

export const FOOTBALL_DROPS_KEY = "value/football-drops.json";
export const DROP_MIN_BOOKS = 3, DROP_MIN_PCT = 5;
const MAX_AGE_MS = 12 * 3600e3;
const MARKETS = [["FOOTBALL_WINNER", "Zwycięzca meczu", null, ["home", "away"]], ["FOOTBALL_GOALS", "Liczba goli", 2.5, ["over25", "under25"]], ["FOOTBALL_BTTS", "Obie drużyny strzelą", null, ["btts_yes", "btts_no"]]] as const;

export type FootballDropRow = { id: string; provider: string; league: string; start_at: string; home: string; away: string; home_team: string; away_team: string;
  odds: Record<string, { price: number; open: number; at: string | null }> | null };
export type FootballDropEvent = DroppingOddsEvent & { sport: "football" };
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> }

export function buildFootballDrops(rows: FootballDropRow[], now: number): FootballDropEvent[] {
  const games = new Map<string, FootballDropRow[]>();
  for (const r of rows) if (Date.parse(r.start_at) > now) games.set(footballGame(r), [...(games.get(footballGame(r)) ?? []), r]);
  const events = [...games.values()].flatMap((g) => {
    const drops = MARKETS.flatMap(([id, name, line, picks]) => picks.flatMap((pick) => {
      const seen = new Set<string>(), offers: OtherOdds[] = [];
      const books = g.flatMap((r) => {
        const o = r.odds?.[pick]; if (!o || seen.has(r.provider) || !(o.open > 1) || !(o.price > 1)) return [];
        seen.add(r.provider); offers.push({ provider: r.provider, opening_odds: o.open, current_odds: o.price });
        const pct = (o.open - o.price) / o.open * 100;
        return pct >= DROP_MIN_PCT ? [{ provider: r.provider, opening_odds: o.open, current_odds: o.price, drop_pct: Number(pct.toFixed(2)), updated_at: o.at }] : [];
      }).sort((a, b) => b.drop_pct - a.drop_pct);
      return books.length < DROP_MIN_BOOKS ? [] : [{ market: { kind: id.toLowerCase(), name, canonical_market_id: id, canonical_line: line }, selection: pick, bookmaker_count: books.length, best_drop: books[0], bookmakers: books, others: otherOdds(offers, books) }];
    })).sort((a, b) => b.best_drop.drop_pct - a.best_drop.drop_pct);
    if (!drops.length) return [];
    const m = g.find((r) => r.provider === "superbet") ?? g[0];
    return [{ sport: "football" as const, event_id: m.id, event_start: new Date(m.start_at).toISOString(), event_name: `${m.home} - ${m.away}`, home_player: m.home, away_player: m.away, tournament_name: m.league, tour: null, category_name: null, drops }];
  });
  return events.sort((a, b) => b.drops[0].best_drop.drop_pct - a.drops[0].best_drop.drop_pct);
}

export async function refreshFootballDrops(sql: Sql, bucket: Bucket, now = new Date(), scope: Scope = HOME_COUNTRY): Promise<{ matches: number; drops: number }> {
  const rows = await scoped(scope, async (country) => country !== HOME_COUNTRY
    ? (await footballRows(sql, country)).map((r) => ({ ...r, odds: Object.fromEntries((r.prices ?? []).map((o) => [o.pick, { price: o.price, open: o.open_price, at: o.changed_at }])) }))
    : await sql`SELECT m.provider_match_id AS id, m.provider, m.league, m.start_at, m.home, m.away, p.home_team, p.away_team,
      (SELECT json_object_agg(o.pick, json_build_object('price', o.price::float8, 'open', o.open_price::float8, 'at', o.changed_at)) FROM public.football_odds o
        WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS odds
    FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id) WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active)` as any[]);
  const events = buildFootballDrops(rows as unknown as FootballDropRow[], now.getTime());
  await bucket.put(countryKey(FOOTBALL_DROPS_KEY, scope), JSON.stringify({ generated_at: now.toISOString(), events }), { httpMetadata: { contentType: "application/json" } });
  return { matches: events.length, drops: events.reduce((s, e) => s + e.drops.length, 0) };
}

export async function readFootballDrops(bucket: Pick<Bucket, "get">, now = Date.now(), scope: Scope = HOME_COUNTRY): Promise<FootballDropEvent[]> {
  const o = await bucket.get(countryKey(FOOTBALL_DROPS_KEY, scope)); if (!o) return [];
  const d = JSON.parse(await o.text()) as { generated_at: string; events: FootballDropEvent[] };
  return !Array.isArray(d.events) || now - Date.parse(d.generated_at) > MAX_AGE_MS ? [] : d.events.filter((e) => Date.parse(String(e.event_start)) > now);
}
