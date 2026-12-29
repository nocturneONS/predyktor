// Valuebety (OT-ADR-17, decyzja właściciela 19.12.2026).
//
// Dwie sekcje:
//  1. Value rynkowe — kurs bukmachera vs kurs „bez marży” z mediany co najmniej
//     MIN_REFERENCE innych bukmacherów (ten sam rynek kanoniczny, ta sama linia).
//     EV = kurs × p_rynku − 1. Działa od razu, liczone z katalogu kursów w R2.
//  2. Value modelowe — średni kurs rynku vs prawdopodobieństwo z modelu.
//     Wyłączone, dopóki model nie przejdzie walidacji (bramka G1–G6); sekcja
//     zwraca tylko status.
//
// Typ sygnału rynkowego:
//  - "stale_bookmaker" (spóźniony bukmacher): kurs tego bukmachera nie zmienił
//    się od dłuższego czasu, a reszta rynku już się przesunęła. W przeglądzie
//    archiwum z 19.12 to były sensowne sygnały — domyślnie idą do alertów.
//  - "own_move": przewagę dał świeży ruch kursu samego bukmachera. W archiwum
//    był to szum; pokazujemy z oznaczeniem, bez alertu domyślnego.
//
// Pełna lista to treść planu Premium: zakres przycina serwer przez
// limitMarketValue(), nigdy sam interfejs.

export const MARKET_VALUE_FREE_LIMIT = 3;
export const MIN_EV = 0.03;
export const MIN_ODDS = 1.30;
export const MAX_ODDS = 6.00;
export const MIN_REFERENCE = 3;
// Katalog odświeża się partiami co ~4 h; starszy kurs uznajemy za nieaktualny.
export const MAX_QUOTE_AGE_MS = 6 * 3600e3;
// Kurs „stoi”, jeśli jego ostatnia zmiana jest o tyle starsza niż ostatnia zmiana na rynku.
export const STALE_GAP_MS = 2 * 3600e3;

type Side = "A" | "B";
const TWO_WAY: Record<string, Record<string, Side>> = {
  TENNIS_MATCH_WINNER: { PARTICIPANT_A: "A", PARTICIPANT_B: "B" },
  TENNIS_MATCH_TOTAL_GAMES: { OVER: "A", UNDER: "B" },
  TENNIS_MATCH_TOTAL_SETS: { OVER: "A", UNDER: "B" },
};
const SELECTION_LABEL: Record<string, string> = { PARTICIPANT_A: "player_a", PARTICIPANT_B: "player_b", OVER: "over", UNDER: "under" };

type Quote = { odds: number; updated: number; lastChange: number };
type ProviderPair = { provider: string; A?: Quote; B?: Quote; ids: Record<Side, string> };

export interface MarketValueSignal {
  market: { canonical_market_id: string; canonical_line: number | null; name: string };
  selection: string;
  provider: string;
  odds: number;
  fair_prob: number;
  fair_odds: number;
  ev_pct: number;
  reference_count: number;
  market_average_odds: number;
  signal_type: "stale_bookmaker" | "own_move";
  quote_last_change_at: string | null;
  market_last_change_at: string | null;
}

export interface MarketValueEvent {
  event_id: string;
  event_start: unknown;
  event_name: unknown;
  home_player: unknown;
  away_player: unknown;
  tournament_name: unknown;
  tour: unknown;
  category_name: unknown;
  signals: MarketValueSignal[];
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const ts = (v: unknown) => { const n = Date.parse(String(v ?? "")); return Number.isFinite(n) ? n : NaN; };
const round = (n: number, d: number) => Number(n.toFixed(d));

function quoteOf(outcome: Record<string, any>): Quote | null {
  const odds = Number(outcome.odds);
  const updated = ts(outcome.updated_at);
  if (!Number.isFinite(odds) || odds <= 1 || !Number.isFinite(updated)) return null;
  // Ostatnia zmiana ceny: najnowszy wpis historii z inną ceną niż poprzedni.
  const hist = Array.isArray(outcome.history) ? outcome.history
    .map((h: any) => ({ odds: Number(h.odds), at: ts(h.updated_at) }))
    .filter((h: any) => Number.isFinite(h.odds) && Number.isFinite(h.at))
    .sort((a: any, b: any) => a.at - b.at) : [];
  let lastChange = hist.length ? hist[0].at : updated;
  for (let i = 1; i < hist.length; i++) if (hist[i].odds !== hist[i - 1].odds) lastChange = hist[i].at;
  return { odds, updated, lastChange };
}

const devigA = (p: ProviderPair) => { const a = 1 / p.A!.odds, b = 1 / p.B!.odds; return a / (a + b); };

/** Rynki dwudrogowe zdarzenia: dla każdej pary (rynek, linia) bukmacherzy ze świeżymi kursami obu stron. */
export type MarketGroup = { id: string; line: number | null; name: string; providers: ProviderPair[] };
export function marketGroups(event: Record<string, any>, nowMs: number): Map<string, MarketGroup> {
  const groups = new Map<string, MarketGroup>();
  for (const [provider, bookmaker] of Object.entries(event.bookmakers ?? {}) as Array<[string, any]>) {
    for (const market of Array.isArray(bookmaker?.markets) ? bookmaker.markets : []) {
      const id = String(market.canonical_market_id ?? "");
      const sides = TWO_WAY[id];
      if (!sides) continue;
      const line = market.canonical_line == null ? null : Number(market.canonical_line);
      if (line !== null && !Number.isFinite(line)) continue;
      const key = `${id}|${line ?? ""}`;
      const group = groups.get(key) ?? { id, line, name: String(market.label || market.name || id), providers: [] };
      if (group.providers.some((p) => p.provider === provider)) continue;
      const pair: ProviderPair = { provider, ids: { A: "", B: "" } };
      for (const outcome of Array.isArray(market.outcomes) ? market.outcomes : []) {
        const side = sides[String(outcome.canonical_selection ?? "")];
        if (!side || pair[side]) continue;
        const q = quoteOf(outcome);
        if (!q || nowMs - q.updated > MAX_QUOTE_AGE_MS) continue;
        pair[side] = q; pair.ids[side] = String(outcome.canonical_selection);
      }
      if (pair.A && pair.B) { group.providers.push(pair); groups.set(key, group); }
    }
  }
  return groups;
}

/** Kurs bukmachera i „uczciwe” prawdopodobieństwo rynku (mediana pozostałych bez marży) dla jednej strony. */
export function quoteFor(event: Record<string, any>, marketId: string, line: number | null, selection: string, provider: string, nowMs: number): { odds: number; fair: number; refs: number } | null {
  const g = marketGroups(event, nowMs).get(`${marketId}|${line ?? ""}`);
  if (!g) return null;
  const p = g.providers.find((x) => x.provider === provider);
  const others = g.providers.filter((x) => x.provider !== provider);
  if (!p || !others.length) return null;
  const side: Side | null = selection === "player_a" || selection === "over" ? "A" : selection === "player_b" || selection === "under" ? "B" : null;
  if (!side) return null;
  const fairA = median(others.map(devigA));
  return { odds: p[side]!.odds, fair: round(side === "A" ? fairA : 1 - fairA, 4), refs: others.length };
}

export function buildMarketValueSnapshot(catalogueEvents: Array<Record<string, any>>, now = new Date()): { count: number; events: MarketValueEvent[] } {
  const nowMs = now.getTime();
  const events: MarketValueEvent[] = [];
  for (const event of catalogueEvents) {
    const start = ts(event.event_start);
    if (!Number.isFinite(start) || start <= nowMs || String(event.status ?? "scheduled").toLowerCase() !== "scheduled") continue;
    const groups = marketGroups(event, nowMs);
    const signals: MarketValueSignal[] = [];
    for (const g of groups.values()) {
      if (g.providers.length < MIN_REFERENCE + 1) continue;
      for (const p of g.providers) {
        const others = g.providers.filter((o) => o !== p);
        const fairA = median(others.map(devigA));
        const marketLastChange = Math.max(...others.flatMap((o) => [o.A!.lastChange, o.B!.lastChange]));
        for (const side of ["A", "B"] as Side[]) {
          const q = p[side]!;
          if (q.odds < MIN_ODDS || q.odds > MAX_ODDS) continue;
          const fair = side === "A" ? fairA : 1 - fairA;
          const ev = q.odds * fair - 1;
          if (ev < MIN_EV) continue;
          const avg = others.reduce((s, o) => s + o[side]!.odds, 0) / others.length;
          signals.push({
            market: { canonical_market_id: g.id, canonical_line: g.line, name: g.name },
            selection: SELECTION_LABEL[p.ids[side]] ?? p.ids[side],
            provider: p.provider,
            odds: q.odds,
            fair_prob: round(fair, 4),
            fair_odds: round(1 / fair, 3),
            ev_pct: round(ev * 100, 2),
            reference_count: others.length,
            market_average_odds: round(avg, 3),
            signal_type: marketLastChange - q.lastChange >= STALE_GAP_MS ? "stale_bookmaker" : "own_move",
            quote_last_change_at: Number.isFinite(q.lastChange) ? new Date(q.lastChange).toISOString() : null,
            market_last_change_at: Number.isFinite(marketLastChange) ? new Date(marketLastChange).toISOString() : null,
          });
        }
      }
    }
    if (!signals.length) continue;
    signals.sort((a, b) => b.ev_pct - a.ev_pct);
    events.push({ event_id: String(event.event_id), event_start: event.event_start, event_name: event.event_name,
      home_player: event.home_player, away_player: event.away_player, tournament_name: event.tournament_name,
      tour: event.tour, category_name: event.category_name, signals });
  }
  // Najsilniejszy sygnał najpierw; „spóźniony bukmacher” przed „własnym ruchem” przy tym samym EV.
  const rank = (e: MarketValueEvent) => Math.max(...e.signals.map((s) => s.ev_pct + (s.signal_type === "stale_bookmaker" ? 1000 : 0)));
  events.sort((a, b) => rank(b) - rank(a));
  return { count: events.length, events };
}

/** Sekcja value modelowego: wyłączona do walidacji modelu (G1–G6). */
export const MODEL_VALUE_STATUS = {
  status: "disabled",
  reason: "model_not_validated",
  method: "market_average_odds × model_probability − 1",
} as const;

export function limitMarketValue<T>(events: T[], limit: number | null): T[] {
  if (limit === null) return events;
  return events.slice(0, Math.max(0, limit));
}

interface SnapshotBucket { get(key: string): Promise<{ text(): Promise<string> } | null> }

/** Bieżący katalog kursów z R2 (ten sam, z którego liczone są sygnały). */
export async function readCatalogueEvents(bucket: SnapshotBucket): Promise<{ ok: true; generated_at: string | null; events: Array<Record<string, any>> } | { ok: false; error: string }> {
  const manifestObject = await bucket.get("current/manifest.json");
  if (!manifestObject) return { ok: false, error: "snapshot_not_published" };
  const manifest = JSON.parse(await manifestObject.text()) as { files?: { catalogue?: string }; published_at?: string };
  const key = manifest.files?.catalogue;
  if (!key || !key.startsWith("snapshots/") || key.includes("..")) return { ok: false, error: "snapshot_manifest_invalid" };
  const object = await bucket.get(key);
  if (!object) return { ok: false, error: "snapshot_object_missing" };
  const catalogue = JSON.parse(await object.text()) as { events?: Array<Record<string, any>> };
  return { ok: true, generated_at: manifest.published_at ?? null, events: Array.isArray(catalogue.events) ? catalogue.events : [] };
}

export async function readMarketValueFromSnapshots(bucket: SnapshotBucket, now = new Date()): Promise<
  { ok: true; generated_at: string | null; events: MarketValueEvent[] } | { ok: false; error: string }
> {
  const manifestObject = await bucket.get("current/manifest.json");
  if (!manifestObject) return { ok: false, error: "snapshot_not_published" };
  const manifest = JSON.parse(await manifestObject.text()) as { files?: { catalogue?: string }; published_at?: string };
  const key = manifest.files?.catalogue;
  if (!key || !key.startsWith("snapshots/") || key.includes("..")) return { ok: false, error: "snapshot_manifest_invalid" };
  const object = await bucket.get(key);
  if (!object) return { ok: false, error: "snapshot_object_missing" };
  const catalogue = JSON.parse(await object.text()) as { events?: Array<Record<string, any>> };
  const result = buildMarketValueSnapshot(Array.isArray(catalogue.events) ? catalogue.events : [], now);
  return { ok: true, generated_at: manifest.published_at ?? null, events: result.events };
}
