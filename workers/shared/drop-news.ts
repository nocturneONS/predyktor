// Powiadomienia na stronie o spadkach kursów (23.12.2026): po każdej partii porównujemy kursy z poprzednią.
// Wchodzi zakład, który u tego samego bukmachera spadł o co najmniej 5% od poprzedniej partii, albo właśnie trafił do Dropping odds.
export const DROP_STATE_KEY = "notify/drops.json";
export const NEWS_MIN_PCT = 5;
export const NEWS_MAX = 5;
type Book = { provider: string; opening_odds: number; current_odds: number };
type DropEvent = { sport?: string; event_start: unknown; home_player: unknown; away_player: unknown; drops: Array<Record<string, any>> };
export type DropNews = { sport: string; home: string; away: string; start: string; market: string; line: number | null; selection: string; provider: string; from: number; to: number; pct: number; since: "previous" | "opening" };
export type DropState = Record<string, Record<string, number>>;

export function dropNews(events: DropEvent[], before: DropState | null, now: number): { items: DropNews[]; state: DropState } {
  const state: DropState = {}, items: DropNews[] = [];
  for (const e of events) {
    const start = Date.parse(String(e.event_start)); if (!(start > now)) continue;
    for (const d of e.drops ?? []) {
      const market = String(d.market?.canonical_market_id ?? ""), line = d.market?.canonical_line == null ? null : Number(d.market.canonical_line), books: Book[] = Array.isArray(d.bookmakers) ? d.bookmakers : d.best_drop ? [d.best_drop] : [];
      const key = [e.sport ?? "tennis", e.home_player, e.away_player, new Date(start).toISOString().slice(0, 10), market, line ?? "", d.selection].join("|"), old = before?.[key];
      state[key] = Object.fromEntries(books.map((b) => [b.provider, Number(b.current_odds)]));
      if (!before) continue;  // pierwsze uruchomienie: nie ma z czym porównać
      const best = books.map((b) => { const from = Number(old ? old[b.provider] : b.opening_odds), to = Number(b.current_odds); return { provider: b.provider, from, to, pct: (from - to) / from * 100 }; })
        .filter((b) => b.from > 1 && b.to > 1 && b.pct >= NEWS_MIN_PCT).sort((x, y) => y.pct - x.pct)[0];
      if (best) items.push({ sport: e.sport ?? "tennis", home: String(e.home_player ?? ""), away: String(e.away_player ?? ""), start: new Date(start).toISOString(), market, line, selection: String(d.selection), provider: best.provider, from: best.from, to: best.to, pct: Math.round(best.pct * 10) / 10, since: old ? "previous" : "opening" });
    }
  }
  // Jeden wpis na mecz: spadek zwycięzcy i handicapu to zwykle ta sama wiadomość.
  const seen = new Set<string>();
  return { state, items: items.sort((x, y) => y.pct - x.pct).filter((i) => { const k = i.sport + i.home + i.away; return !seen.has(k) && !!seen.add(k); }).slice(0, NEWS_MAX) };
}
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> }
export async function refreshDropNews(bucket: Bucket, events: DropEvent[], now = Date.now()): Promise<DropNews[]> {
  const o = await bucket.get(DROP_STATE_KEY); let before: DropState | null = null;
  if (o) { const p = JSON.parse(await o.text()) as { at: number; state: DropState }; if (now - p.at < 12 * 3600e3) before = p.state; }
  const { items, state } = dropNews(events, before, now);
  await bucket.put(DROP_STATE_KEY, JSON.stringify({ at: now, state }), { httpMetadata: { contentType: "application/json" } });
  return items;
}
