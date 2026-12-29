import { MATCH_INTELLIGENCE_KEY } from "./strategy-picks";
// Kursy dla opublikowanego typu (ekran Typy i szczegóły typu, UI v3):
// dla rynku i selekcji typu — kurs na otwarciu, aktualny i historia u każdego
// bukmachera, najwyższy aktualny kurs oraz alert „Massive” (decyzja właściciela 23.12.2026):
// WSZYSCY bukmacherzy, którzy mają ten zakład, obniżyli kurs o co najmniej 5%. Zakład musi mieć
// co najmniej 3 bukmacherów. Kafelek Dropping odds na Home ma osobną regułę (dropping-odds.ts).

export const MASSIVE_MIN_BOOKS = 3;
export const MASSIVE_MIN_PCT = 5;

const SIDES: Record<string, Record<string, "A" | "B">> = {
  TENNIS_MATCH_WINNER: { PARTICIPANT_A: "A", PARTICIPANT_B: "B" },
  TENNIS_MATCH_TOTAL_GAMES: { OVER: "A", UNDER: "B" },
  TENNIS_MATCH_TOTAL_SETS: { OVER: "A", UNDER: "B" },
};
const SELECTION_SIDE: Record<string, "A" | "B"> = { player_a: "A", player_b: "B", over: "A", under: "B", participant_a: "A", participant_b: "B" };

export interface TipOddsBook { provider: string; open: number; current: number; change_pct: number; history: Array<{ at: string; a: number; b: number }> }
export interface TipOdds {
  market: string; line: number | null; side: "A" | "B";
  books: TipOddsBook[];
  best: { provider: string; odds: number } | null;
  massive_alert: { active: boolean; dropped: number; books: number; min_books: number; min_pct: number };
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 1 ? n : null; };
const ts = (v: unknown) => { const n = Date.parse(String(v ?? "")); return Number.isFinite(n) ? n : NaN; };

function series(o: Record<string, any>) {
  const pts = (Array.isArray(o?.history) ? o.history : []).map((h: any) => ({ at: ts(h.updated_at), odds: num(h.odds) }))
    .filter((p: any) => Number.isFinite(p.at) && p.odds !== null) as Array<{ at: number; odds: number }>;
  const cur = num(o?.odds), at = ts(o?.updated_at);
  if (cur !== null && Number.isFinite(at) && (!pts.length || pts[pts.length - 1].odds !== cur || pts[pts.length - 1].at < at)) pts.push({ at, odds: cur });
  return pts.sort((x, y) => x.at - y.at);
}

export function normalizeMarketKey(key: unknown): string {
  const k = String(key ?? "").trim().toUpperCase();
  if (SIDES[k]) return k;
  if (k === "MATCH_WINNER" || k === "WINNER") return "TENNIS_MATCH_WINNER";
  if (k === "TOTAL_GAMES") return "TENNIS_MATCH_TOTAL_GAMES";
  if (k === "TOTAL_SETS") return "TENNIS_MATCH_TOTAL_SETS";
  return k;
}

export function buildTipOdds(event: Record<string, any> | undefined, marketKey: unknown, selectionKey: unknown, lineValue: unknown): TipOdds | null {
  if (!event) return null;
  const market = normalizeMarketKey(marketKey);
  const sides = SIDES[market];
  const side = SELECTION_SIDE[String(selectionKey ?? "").trim().toLowerCase()];
  if (!sides || !side) return null;
  const line = lineValue == null || lineValue === "" ? null : Number(lineValue);
  const books: TipOddsBook[] = [];
  for (const [provider, bm] of Object.entries(event.bookmakers ?? {}) as Array<[string, any]>) {
    const m = (bm?.markets ?? []).find((x: any) => x?.canonical_market_id === market
      && (line === null ? x.canonical_line == null : Number(x.canonical_line) === line));
    if (!m) continue;
    const byside: Record<string, any> = {};
    for (const o of m.outcomes ?? []) { const s = sides[String(o.canonical_selection ?? "")]; if (s && !byside[s]) byside[s] = o; }
    if (!byside.A || !byside.B) continue;
    const sa = series(byside.A), sb = series(byside.B);
    if (!sa.length || !sb.length) continue;
    const times = [...new Set([...sa, ...sb].map((p) => p.at))].sort((x, y) => x - y);
    const history: TipOddsBook["history"] = [];
    let ia = -1, ib = -1;
    for (const t of times) {
      while (ia + 1 < sa.length && sa[ia + 1].at <= t) ia++;
      while (ib + 1 < sb.length && sb[ib + 1].at <= t) ib++;
      if (ia >= 0 && ib >= 0) history.push({ at: new Date(t).toISOString(), a: sa[ia].odds, b: sb[ib].odds });
    }
    const mine = side === "A" ? byside.A : byside.B;
    const mySeries = side === "A" ? sa : sb;
    const current = mySeries[mySeries.length - 1].odds;
    const open = num(mine.first_update_odds) ?? mySeries[0].odds;
    books.push({ provider, open, current, change_pct: Number(((current - open) / open * 100).toFixed(2)), history: history.slice(-60) });
  }
  if (!books.length) return null;
  books.sort((x, y) => y.current - x.current);
  const dropped = books.filter((b) => -b.change_pct >= MASSIVE_MIN_PCT).length;
  return {
    market, line, side, books,
    best: { provider: books[0].provider, odds: books[0].current },
    massive_alert: { active: books.length >= MASSIVE_MIN_BOOKS && dropped === books.length, dropped, books: books.length, min_books: MASSIVE_MIN_BOOKS, min_pct: MASSIVE_MIN_PCT },
  };
}

interface SnapshotBucket { get(key: string): Promise<{ text(): Promise<string> } | null> }

export async function readCatalogueEvents(bucket: SnapshotBucket): Promise<Map<string, Record<string, any>>> {
  const out = new Map<string, Record<string, any>>();
  const m = await bucket.get("current/manifest.json");
  if (!m) return out;
  const key = (JSON.parse(await m.text()) as any)?.files?.catalogue;
  if (!key || !String(key).startsWith("snapshots/") || String(key).includes("..")) return out;
  const o = await bucket.get(key);
  if (!o) return out;
  const cat = JSON.parse(await o.text()) as { events?: any[] };
  for (const e of Array.isArray(cat.events) ? cat.events : []) if (e?.event_id) out.set(String(e.event_id), e);
  return out;
}


/**
 * H2H i statystyki do typu: kopia match_intelligence z katalogu kursów (pipeline liczy ją
 * dla każdego nadchodzącego meczu, niezależnie od tego, czy typ dodał silnik czy admin).
 * Zwraca null, gdy pipeline nie ma danych dla meczu.
 */
export function tipStatisticsFromEvent(event: Record<string, any> | undefined | null): Record<string, unknown> | null {
  const mi = event?.match_intelligence;
  if (!mi || typeof mi !== "object") return null;
  const player = (p: any) => p && typeof p === "object" ? {
    name: p.name ?? null,
    ranking: p.ranking ?? null,
    stats: p.stats ?? null,
    form: Array.isArray(p.form) ? p.form.slice(0, 10) : [],
  } : null;
  return {
    source: "match_intelligence",
    tour: mi.tour ?? null,
    ranking_date: mi.ranking_date ?? null,
    head_to_head: mi.head_to_head ?? null,
    players: { a: player(mi.players?.a), b: player(mi.players?.b) },
  };
}

type Recent = Record<string, [string | null, number | null][]>;
const words = (v: unknown) => String(v ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/ł/g, "l").replace(/ø/g, "o").replace(/đ/g, "d").split(/[^a-z0-9]+/).filter((w) => w.length > 1);
/**
 * Minuty na korcie: zawsze 7 dni wstecz od dnia, w którym ktoś patrzy (właściciel, 29.12.2026, 15:18), nie od publikacji typu.
 * null: nie znamy dnia albo czasu któregoś meczu, albo grał ktoś o tym nazwisku, kogo pipeline nie rozpoznał. Ta sama reguła co week_minutes w src/match_intelligence.py.
 */
export function weekMinutes(recent: Recent | undefined, player: any, now = new Date()): number | null {
  const id = player?.stats?.archive_id; if (!recent || !id) return null;
  const name = new Set(words(player.name)); if (Object.keys(recent).some((k) => k.startsWith("?") && words(k).some((w) => name.has(w)))) return null;
  const day = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Warsaw" }), today = day(now), first = new Date(Date.parse(today) - 7 * 864e5).toISOString().slice(0, 10), rows = recent[id] ?? [];
  if (rows.some(([d]) => !d)) return null;
  const week = rows.filter(([d]) => d! > first && d! <= today).map(([, m]) => m);
  return week.includes(null) ? null : week.reduce<number>((sum, m) => sum + m!, 0);
}
/** Mecze z ostatnich tygodni z eksportu pipeline'u. Starszy niż 36 godzin nie pokaże ostatnich meczów, więc go nie używamy. */
export async function readRecentMinutes(bucket: SnapshotBucket, now = new Date()): Promise<Record<string, Recent> | null> {
  const o = await bucket.get(MATCH_INTELLIGENCE_KEY); if (!o) return null;
  const d = JSON.parse(await o.text()) as { generated_at?: string; recent_minutes?: Record<string, Recent> };
  return d.recent_minutes && now.getTime() - Date.parse(String(d.generated_at)) < 36 * 36e5 ? d.recent_minutes : null;
}
export function withWeekMinutes<T extends Record<string, any>>(tip: T, recent: Record<string, Recent> | null, now = new Date()): T {
  const st = tip.publication_snapshot?.statistics; if (!st?.players) return tip;
  const side = (p: any) => (p?.stats ? { ...p, stats: { ...p.stats, minutes_7d: weekMinutes(recent?.[String(st.tour)], p, now) } } : p);
  return { ...tip, publication_snapshot: { ...tip.publication_snapshot, statistics: { ...st, players: { a: side(st.players.a), b: side(st.players.b) } } } };
}

/** Dokłada statistics do snapshotu, jeśli ich nie ma; nie nadpisuje danych podanych przy publikacji. */
export async function withTipStatistics(bucket: SnapshotBucket | undefined, eventId: string, snapshot: Record<string, any>): Promise<Record<string, any>> {
  if (!bucket || snapshot.statistics) return snapshot;
  try {
    const stats = tipStatisticsFromEvent((await readCatalogueEvents(bucket)).get(eventId));
    return stats ? { ...snapshot, statistics: stats } : snapshot;
  } catch (error) {
    console.error("PREDYKTOR tip statistics lookup failed", error);
    return snapshot;
  }
}
