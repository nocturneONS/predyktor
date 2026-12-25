// Value Bets (24.12.2026, decyzja właściciela 22:01): bukmacher, który spóźnia się względem reszty. Wszystkie zbierane linie, wszyscy bukmacherzy.
// Sam wyższy kurs nie wystarcza (bukmacher z niższą marżą płaci więcej zawsze): reszta musi się ruszyć, a on nie.
//  "price": ta sama linia, co najmniej 3 innych obniżyło kurs, a ten stoi albo spadł o mniej niż połowę i płaci wyraźnie więcej.
//  "line":  co najmniej 3 innych przesunęło linię na trudniejszą, a ten został na starej i płaci co najmniej tyle samo.
// Remis nigdy nie jest sygnałem. Dawna sekcja o tej nazwie (model kontra bukmacherzy) to teraz Market Edge (value-differences.ts).
import { countryKey, HOME_COUNTRY, type Country } from "./bookmakers";
export const LATE_KEY = "value/late-odds.json";
export const LATE = { others: 3, drop_pct: 2, gap_pct: 3, max_gap_pct: 25, min_odds: 1.3, max_odds: 6, fresh_ms: 75 * 60e3 };
const MAX_AGE_MS = 12 * 3600e3;

export type LateQuote = { provider: string; line: number | null; odds: number; open_line: number | null; open: number; checked_at: string | null };
/** Jeden zakład (rynek i strona) u wszystkich bukmacherów. harder: w którą stronę zmiana linii utrudnia zakład (over: +1, under i handicap: −1). */
export type LateBet = { sport: string; event_id: string; event_start: string; home: string; away: string; competition: string; market: string; market_name: string; side: string; harder: 1 | -1 | 0; scale: number; label(line: number | null): string; quotes: LateQuote[] };
export type LateItem = { id: string; sport: string; event_id: string; event_start: string; home: string; away: string; competition: string; market: string; market_name: string; label: string; kind: "price" | "line";
  provider: string; odds: number; line: number | null; gap_pct: number; rest_odds: number; rest_line: number | null; rest_move_pct: number | null; rest_moved: number; score: number; books: Array<Omit<LateQuote, "checked_at">> };

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const r = (v: number, d = 1) => Number(v.toFixed(d));
const E = 1e-9;

export function lateItem(bet: LateBet): LateItem | null {
  const times = bet.quotes.map((q) => Date.parse(q.checked_at ?? "")).filter(Number.isFinite), newest = Math.max(...times);
  // Kurs, którego nie odczytaliśmy w tej samej partii, wyglądałby jak spóźniony, więc odpada.
  const all = bet.quotes.filter((q, i) => q.odds > 1 && Date.parse(q.checked_at ?? "") >= newest - LATE.fresh_ms && bet.quotes.findIndex((x) => x.provider === q.provider && x.line === q.line) === i);
  const move = (q: LateQuote) => (q.open_line === q.line && q.open > 1 ? (q.odds / q.open - 1) * 100 : null);
  const found: LateItem[] = [];
  for (const q of all) {
    if (q.odds < LATE.min_odds || q.odds > LATE.max_odds) continue;
    const others = all.filter((x) => x.provider !== q.provider), same = others.filter((x) => x.line === q.line), mine = move(q);
    const base = { id: [bet.sport, bet.event_id, bet.market, bet.side, q.line ?? ""].join(":"), sport: bet.sport, event_id: bet.event_id, event_start: bet.event_start, home: bet.home, away: bet.away, competition: bet.competition, market: bet.market, market_name: bet.market_name, label: bet.label(q.line), provider: q.provider, odds: q.odds, line: q.line };
    const books = (list: LateQuote[]) => [q, ...list].map(({ checked_at: _c, ...x }) => x).sort((a, b) => b.odds - a.odds);
    const moves = same.map(move).filter((v): v is number => v !== null), down = moves.filter((v) => v <= -LATE.drop_pct + E);
    if (same.length >= LATE.others && down.length >= LATE.others && mine !== null) {
      const rest = median(same.map((x) => x.odds)), gap = (q.odds / rest - 1) * 100, shift = median(moves);
      if (shift <= -LATE.drop_pct + E && mine > shift / 2 && gap >= LATE.gap_pct - E && gap <= LATE.max_gap_pct)
        found.push({ ...base, kind: "price", gap_pct: r(gap), rest_odds: r(rest, 2), rest_line: q.line, rest_move_pct: r(shift), rest_moved: down.length, score: gap, books: books(same) });
    }
    if (bet.harder && q.line !== null && q.open_line === q.line) {
      const ahead = others.filter((x) => x.line !== null && x.open_line !== null && (x.line - q.line!) * bet.harder > E && (x.line - x.open_line) * bet.harder > E);
      if (ahead.length >= LATE.others && ahead.length > others.length / 2) {
        const rest = median(ahead.map((x) => x.odds)), line = median(ahead.map((x) => x.line!)), gap = (q.odds / rest - 1) * 100;
        // Łatwiejsza linia za co najmniej ten sam kurs. Szacunek przewagi służy tylko do kolejności.
        if (gap >= -E && gap <= LATE.max_gap_pct) found.push({ ...base, kind: "line", gap_pct: r(gap), rest_odds: r(rest, 2), rest_line: line, rest_move_pct: null, rest_moved: ahead.length, score: gap + Math.abs(line - q.line) / bet.scale * 80, books: books(others) });
      }
    }
  }
  return found.sort((a, b) => b.score - a.score || b.odds - a.odds)[0] ?? null;
}
export const lateItems = (bets: LateBet[]): LateItem[] => bets.map(lateItem).filter((x): x is LateItem => x !== null).sort((a, b) => b.score - a.score);

interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> }
export async function saveLate(bucket: Bucket, items: LateItem[], now = new Date(), country: Country = HOME_COUNTRY): Promise<void> {
  await bucket.put(countryKey(LATE_KEY, country), JSON.stringify({ generated_at: now.toISOString(), items }), { httpMetadata: { contentType: "application/json" } });
}
export async function readLate(bucket: Pick<Bucket, "get">, now = Date.now(), country: Country = HOME_COUNTRY): Promise<{ generated_at: string | null; items: LateItem[] }> {
  const o = await bucket.get(countryKey(LATE_KEY, country)); if (!o) return { generated_at: null, items: [] };
  const d = JSON.parse(await o.text()) as { generated_at: string; items: LateItem[] };
  return !Array.isArray(d.items) || now - Date.parse(d.generated_at) > MAX_AGE_MS ? { generated_at: null, items: [] } : { ...d, items: d.items.filter((i) => Date.parse(i.event_start) > now) };
}
