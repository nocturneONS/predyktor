// Etap 13 — Prediction Market Intelligence, sonda 1B (staging).
// Czyste funkcje: wybór rynków tenisowych, białe listy pól (bez adresów portfeli),
// deduplikacja i statystyki. Bez zależności od środowiska Workers.

export type PmTrade = {
  provider: "polymarket" | "kalshi";
  trade_id: string;
  market_id: string;
  selection: string | null;
  price: number | null;
  size: number | null;
  notional: number | null;
  side: string | null;
  side_quality: "exact" | "approximate" | "unknown";
  is_block: boolean | null;
  event_ts_ms: number | null;
  received_at_ms: number;
};

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Tagi tenisa z odpowiedzi Gamma `/sports`: tylko tagi, które nie występują w innych sportach. */
export function tennisTagIds(sports: Array<{ sport?: string; tags?: string }>): string[] {
  const isTennis = (s: string) => /^(atp|wta|tennis|itf|challenger|atp-challenger|wta-125)/i.test(s);
  const count = new Map<string, number>();
  const tennis = new Set<string>();
  for (const e of sports) {
    const tags = String(e.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean);
    for (const t of tags) count.set(t, (count.get(t) ?? 0) + 1);
    if (isTennis(String(e.sport ?? ""))) tags.forEach((t) => tennis.add(t));
  }
  // tag wspólny dla wielu sportów (np. ogólne „Sports”) nie jest tagiem tenisa
  const nonTennisUse = new Map<string, number>();
  for (const e of sports) {
    if (isTennis(String(e.sport ?? ""))) continue;
    for (const t of String(e.tags ?? "").split(",").map((x) => x.trim()).filter(Boolean)) nonTennisUse.set(t, (nonTennisUse.get(t) ?? 0) + 1);
  }
  return [...tennis].filter((t) => !nonTennisUse.has(t));
}

/** Biała lista pól transakcji Polymarket — adres portfela, nazwa i profil nigdy nie przechodzą dalej. */
export function polymarketTrade(raw: Record<string, unknown>, receivedAt: number): PmTrade | null {
  const g = (...k: string[]) => { for (const x of k) if (raw[x] !== undefined && raw[x] !== null) return raw[x]; return undefined; };
  const tx = String(g("transactionHash", "transaction_hash", "tx_hash") ?? "");
  const asset = String(g("asset", "asset_id", "token_id") ?? "");
  const market = String(g("conditionId", "condition_id", "market") ?? "");
  if (!tx || !market) return null;
  const price = num(g("price")), size = num(g("size", "amount"));
  const ts = num(g("timestamp", "match_time", "ts"));
  const tsAlt = ts === null ? Date.parse(String(g("created_at", "createdAt") ?? "")) : NaN;
  const side = g("side");
  const outcome = g("outcome");
  return {
    provider: "polymarket",
    trade_id: `${tx}:${asset}:${String(side ?? "")}:${String(g("size", "amount") ?? "")}:${String(g("price") ?? "")}`,
    market_id: market,
    selection: outcome === undefined ? null : String(outcome),
    price, size,
    notional: price !== null && size !== null ? +(price * size).toFixed(6) : null,
    side: side === undefined ? null : String(side),
    side_quality: "approximate",
    is_block: null,
    event_ts_ms: ts !== null ? (ts < 1e12 ? ts * 1000 : ts) : (Number.isFinite(tsAlt) ? tsAlt : null),
    received_at_ms: receivedAt,
  };
}

/** Biała lista pól transakcji Kalshi (publiczny feed nie zawiera danych uczestników). */
export function kalshiTrade(raw: Record<string, unknown>, receivedAt: number): PmTrade | null {
  const id = String(raw.trade_id ?? "");
  const ticker = String(raw.ticker ?? raw.market_ticker ?? "");
  if (!id || !ticker) return null;
  const yes = num(raw.yes_price_dollars), no = num(raw.no_price_dollars);
  const count = num(raw.count_fp ?? raw.count);
  const side = (raw.taker_outcome_side ?? raw.taker_side ?? null) as string | null;
  const price = side === "no" ? no : yes;
  const created = raw.created_time ? Date.parse(String(raw.created_time)) : NaN;
  return {
    provider: "kalshi",
    trade_id: id,
    market_id: ticker,
    selection: side,
    price, size: count,
    notional: price !== null && count !== null ? +(price * count).toFixed(6) : null,
    side: side === null ? null : String(side),
    side_quality: side ? "exact" : "unknown",
    is_block: typeof raw.is_block_trade === "boolean" ? raw.is_block_trade : null,
    event_ts_ms: Number.isFinite(created) ? created : num(raw.ts_ms),
    received_at_ms: receivedAt,
  };
}

/** Czy seria / wydarzenie Kalshi dotyczy tenisa. */
export function isKalshiTennis(s: { ticker?: string; title?: string; category?: string; tags?: unknown }): boolean {
  const t = `${s.ticker ?? ""} ${s.title ?? ""} ${Array.isArray(s.tags) ? s.tags.join(" ") : ""}`;
  return /tennis|\bATP\b|\bWTA\b|challenger|\bITF\b|KXATP|KXWTA|KXITF|KXCHALL/i.test(t);
}

/** Deduplikacja z ograniczoną pamięcią ostatnich identyfikatorów. */
export function dedupe(trades: PmTrade[], seen: string[], keep = 5000): { fresh: PmTrade[]; seen: string[] } {
  const set = new Set(seen);
  const fresh: PmTrade[] = [];
  for (const t of trades) {
    if (set.has(t.trade_id)) continue;
    set.add(t.trade_id);
    fresh.push(t);
  }
  const all = [...seen, ...fresh.map((t) => t.trade_id)];
  return { fresh, seen: all.slice(Math.max(0, all.length - keep)) };
}

export type HourStats = { trades: number; notional: number; lag_sum_ms: number; lag_n: number; lag_max_ms: number; buckets: number[]; block: number; markets: Record<string, number> };
export const BUCKETS = [1, 10, 50, 100, 500, 1000, 5000, 10000, 50000];

export function addStats(h: HourStats | undefined, trades: PmTrade[]): HourStats {
  const s: HourStats = h ?? { trades: 0, notional: 0, lag_sum_ms: 0, lag_n: 0, lag_max_ms: 0, buckets: new Array(BUCKETS.length + 1).fill(0), block: 0, markets: {} };
  for (const t of trades) {
    s.trades += 1;
    s.notional += t.notional ?? 0;
    if (t.event_ts_ms) { const lag = t.received_at_ms - t.event_ts_ms; if (lag >= 0) { s.lag_sum_ms += lag; s.lag_n += 1; s.lag_max_ms = Math.max(s.lag_max_ms, lag); } }
    const v = t.notional ?? 0; let i = BUCKETS.findIndex((b) => v < b); if (i < 0) i = BUCKETS.length; s.buckets[i] += 1;
    if (t.is_block) s.block += 1;
    s.markets[t.market_id] = (s.markets[t.market_id] ?? 0) + 1;
  }
  return s;
}

/** Wybór rynków do odpytania w tym przebiegu: rotacja, priorytet dla meczów w ciągu 36 h. */
export function pickRound<T extends { id: string; start_ms: number | null }>(markets: T[], offset: number, max: number, now: number): { picked: T[]; next: number } {
  const soon = markets.filter((m) => m.start_ms === null || (m.start_ms > now - 6 * 3600e3 && m.start_ms < now + 36 * 3600e3));
  const list = soon.length ? soon : markets;
  if (!list.length) return { picked: [], next: 0 };
  const picked: T[] = [];
  for (let i = 0; i < Math.min(max, list.length); i++) picked.push(list[(offset + i) % list.length]);
  return { picked, next: (offset + picked.length) % list.length };
}

// ---- 21.12.2026: tylko najbliższe mecze w aktywnych turniejach (bez rynków długoterminowych) ----

/** Seria Kalshi z rynkami na pojedyncze mecze tenisa (np. KXATPMATCH, KXATPCHALLENGERMATCH, KXITFWMATCH). */
export function isKalshiTennisMatchSeries(s: { ticker?: string; title?: string; tags?: unknown }): boolean {
  const ticker = String(s.ticker ?? "");
  const text = `${ticker} ${s.title ?? ""} ${Array.isArray(s.tags) ? s.tags.join(" ") : ""}`;
  if (/table tennis|ITTF|padel|pickleball/i.test(text)) return false;
  // Pokazówki, debel i rynki na dokładny wynik nie są meczami z naszej oferty.
  if (/EXACT|DOUBLES|LAVERCUP|SIXKINGS|WTTTEAM/i.test(ticker)) return false;
  return isKalshiTennis(s) && /MATCH$/i.test(ticker);
}

// Kolejność: najpierw główne cykle, potem Challengery/ITF, na końcu turnieje drużynowe.
const SERIES_PRIORITY = [/^KXATPMATCH$/i, /^KXWTAMATCH$/i, /ATPCHALLENGER/i, /WTACHALLENGER/i, /CHALLENGER/i, /^KXITF/i, /UNITEDCUP/i, /DAVISCUP|BJK/i];
export function seriesRank(ticker: string): number {
  const i = SERIES_PRIORITY.findIndex((re) => re.test(ticker));
  return i < 0 ? SERIES_PRIORITY.length : i;
}

/** Okno „najbliższych spotkań”: od 6 h przed (mecz trwa) do `aheadH` godzin naprzód. */
export function inUpcomingWindow(ms: number | null, now: number, aheadH = 48): boolean {
  return ms !== null && Number.isFinite(ms) && ms > now - 6 * 3600e3 && ms < now + aheadH * 3600e3;
}

/** Rynek Polymarket na pojedynczy mecz (ma godzinę meczu, nie jest zakładem na zwycięzcę turnieju). */
export function isPolymarketMatchMarket(m: { gameStartTime?: unknown; question?: unknown; sportsMarketType?: unknown }): boolean {
  if (!m.gameStartTime) return false;
  const q = String(m.question ?? "");
  if (/\bwin the\b|\bwinner\b|champion|tournament|ranked|#1/i.test(q)) return false;
  return true;
}

/** Kolejność odpytywania przy ograniczonym budżecie zapytań: najdawniej odpytane najpierw, potem najbliższe mecze. */
export function pollOrder<T extends { id: string; start_ms: number | null }>(markets: T[], lastPolled: Record<string, number>): T[] {
  return [...markets].sort((a, b) => (lastPolled[a.id] ?? 0) - (lastPolled[b.id] ?? 0) || (a.start_ms ?? Infinity) - (b.start_ms ?? Infinity));
}
