// Ruch rynku — wariant A z planu (6.B.4): szacunek z ruchu kursów, NIE wolumeny
// ani pieniądze. Polscy bukmacherzy nie publikują kwot postawionych na selekcję.
//
// Dla rynku zwycięzcy meczu, u każdego bukmachera: prawdopodobieństwo bez marży
// (para A/B) na otwarciu i teraz. Konsensus = mediana bukmacherów.
// Sygnał, gdy konsensus przesunął się o co najmniej MIN_SHIFT_PP punktów
// procentowych i co najmniej MIN_AGREEING bukmacherów przesunęło się w tę samą stronę.
// Dodatkowo: kto ruszył pierwszy (pierwszy ruch ≥ 1 pp w kierunku konsensusu)
// i tempo (zmiana konsensusu w ostatnich 24 h).

export const MARKET_MOVE_FREE_LIMIT = 3;
export const MIN_SHIFT_PP = 3;
export const MIN_PROVIDERS = 3;
export const MIN_AGREEING = 3;
const STEP_PP = 1;
const DAY_MS = 86400e3;

type Point = { at: number; pA: number; oddsA: number; oddsB: number };

export interface MarketMoveProvider { provider: string; open_odds: number; current_odds: number; open_prob: number; current_prob: number; shift_pp: number }
export interface MarketMoveEvent {
  event_id: string;
  event_start: unknown;
  event_name: unknown;
  home_player: unknown;
  away_player: unknown;
  tournament_name: unknown;
  tour: unknown;
  category_name: unknown;
  move: {
    market: "TENNIS_MATCH_WINNER";
    side: "player_a" | "player_b";
    open_prob: number;
    current_prob: number;
    shift_pp: number;
    shift_24h_pp: number;
    agreeing: number;
    providers_total: number;
    strength: "moderate" | "strong" | "very_strong";
    first_mover: { provider: string; at: string } | null;
    providers: MarketMoveProvider[];
  };
}

const ts = (v: unknown) => { const n = Date.parse(String(v ?? "")); return Number.isFinite(n) ? n : NaN; };
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r = (n: number, d = 4) => Number(n.toFixed(d));

function series(outcome: Record<string, any>): Array<{ at: number; odds: number }> {
  const h = Array.isArray(outcome?.history) ? outcome.history : [];
  const pts = h.map((x: any) => ({ at: ts(x.updated_at), odds: Number(x.odds) }))
    .filter((x: any) => Number.isFinite(x.at) && Number.isFinite(x.odds) && x.odds > 1);
  const cur = Number(outcome?.odds), at = ts(outcome?.updated_at);
  if (Number.isFinite(cur) && cur > 1 && Number.isFinite(at)) pts.push({ at, odds: cur });
  return pts.sort((a: any, b: any) => a.at - b.at);
}

/** Linia czasu prawdopodobieństwa bez marży dla zawodnika A u jednego bukmachera. */
export function providerTimeline(outcomeA: Record<string, any>, outcomeB: Record<string, any>): Point[] {
  const a = series(outcomeA), b = series(outcomeB);
  const times = [...new Set([...a, ...b].map((p) => p.at))].sort((x, y) => x - y);
  const out: Point[] = [];
  let ia = -1, ib = -1;
  for (const t of times) {
    while (ia + 1 < a.length && a[ia + 1].at <= t) ia++;
    while (ib + 1 < b.length && b[ib + 1].at <= t) ib++;
    if (ia < 0 || ib < 0) continue;
    const ra = 1 / a[ia].odds, rb = 1 / b[ib].odds;
    out.push({ at: t, pA: ra / (ra + rb), oddsA: a[ia].odds, oddsB: b[ib].odds });
  }
  return out;
}

const at = (tl: Point[], t: number) => { let p: Point | null = null; for (const x of tl) { if (x.at <= t) p = x; else break; } return p; };

export function buildMarketMoveSnapshot(catalogueEvents: Array<Record<string, any>>, now = new Date()): { count: number; events: MarketMoveEvent[] } {
  const nowMs = now.getTime();
  const events: MarketMoveEvent[] = [];
  for (const event of catalogueEvents) {
    const start = ts(event.event_start);
    if (!Number.isFinite(start) || start <= nowMs || String(event.status ?? "scheduled").toLowerCase() !== "scheduled") continue;
    const lines: Array<{ provider: string; tl: Point[] }> = [];
    for (const [provider, bookmaker] of Object.entries(event.bookmakers ?? {}) as Array<[string, any]>) {
      const market = (bookmaker?.markets ?? []).find((m: any) => m?.canonical_market_id === "TENNIS_MATCH_WINNER");
      if (!market) continue;
      const oa = (market.outcomes ?? []).find((o: any) => o.canonical_selection === "PARTICIPANT_A");
      const ob = (market.outcomes ?? []).find((o: any) => o.canonical_selection === "PARTICIPANT_B");
      if (!oa || !ob) continue;
      const tl = providerTimeline(oa, ob);
      if (tl.length) lines.push({ provider, tl });
    }
    if (lines.length < MIN_PROVIDERS) continue;
    const open = median(lines.map((l) => l.tl[0].pA));
    const current = median(lines.map((l) => l.tl[l.tl.length - 1].pA));
    const shiftA = (current - open) * 100;
    if (Math.abs(shiftA) < MIN_SHIFT_PP) continue;
    const dir = Math.sign(shiftA);
    const providers: MarketMoveProvider[] = lines.map((l) => {
      const f = l.tl[0], c = l.tl[l.tl.length - 1];
      const sideOdds = (p: Point) => (dir > 0 ? p.oddsA : p.oddsB);
      const sideProb = (p: Point) => (dir > 0 ? p.pA : 1 - p.pA);
      return { provider: l.provider, open_odds: sideOdds(f), current_odds: sideOdds(c), open_prob: r(sideProb(f)), current_prob: r(sideProb(c)), shift_pp: r((sideProb(c) - sideProb(f)) * 100, 2) };
    });
    const agreeing = providers.filter((p) => p.shift_pp >= STEP_PP).length;
    if (agreeing < MIN_AGREEING) continue;
    // Kto ruszył pierwszy: najwcześniejszy ruch ≥ 1 pp względem własnego otwarcia, w kierunku konsensusu.
    let first: { provider: string; at: number } | null = null;
    for (const l of lines) {
      const base = l.tl[0].pA;
      const hit = l.tl.find((p) => (p.pA - base) * 100 * dir >= STEP_PP);
      if (hit && (!first || hit.at < first.at)) first = { provider: l.provider, at: hit.at };
    }
    const dayAgo = nowMs - DAY_MS;
    const then = lines.map((l) => at(l.tl, dayAgo)?.pA).filter((x): x is number => typeof x === "number");
    const shift24 = then.length >= MIN_PROVIDERS ? (current - median(then)) * 100 * dir : (current - open) * 100 * dir;
    const abs = Math.abs(shiftA);
    events.push({
      event_id: String(event.event_id), event_start: event.event_start, event_name: event.event_name,
      home_player: event.home_player, away_player: event.away_player, tournament_name: event.tournament_name,
      tour: event.tour, category_name: event.category_name,
      move: {
        market: "TENNIS_MATCH_WINNER",
        side: dir > 0 ? "player_a" : "player_b",
        open_prob: r(dir > 0 ? open : 1 - open), current_prob: r(dir > 0 ? current : 1 - current),
        shift_pp: r(abs, 2), shift_24h_pp: r(shift24, 2),
        agreeing, providers_total: providers.length,
        strength: abs >= 10 ? "very_strong" : abs >= 6 ? "strong" : "moderate",
        first_mover: first ? { provider: first.provider, at: new Date(first.at).toISOString() } : null,
        providers: providers.sort((a, b) => b.shift_pp - a.shift_pp),
      },
    });
  }
  events.sort((a, b) => b.move.shift_pp - a.move.shift_pp);
  return { count: events.length, events };
}

export function limitMarketMoves<T>(events: T[], limit: number | null): T[] {
  return limit === null ? events : events.slice(0, Math.max(0, limit));
}

interface SnapshotBucket { get(key: string): Promise<{ text(): Promise<string> } | null> }

export async function readMarketMovesFromSnapshots(bucket: SnapshotBucket, now = new Date()): Promise<
  { ok: true; generated_at: string | null; events: MarketMoveEvent[] } | { ok: false; error: string }
> {
  const manifestObject = await bucket.get("current/manifest.json");
  if (!manifestObject) return { ok: false, error: "snapshot_not_published" };
  const manifest = JSON.parse(await manifestObject.text()) as { files?: { catalogue?: string }; published_at?: string };
  const key = manifest.files?.catalogue;
  if (!key || !key.startsWith("snapshots/") || key.includes("..")) return { ok: false, error: "snapshot_manifest_invalid" };
  const object = await bucket.get(key);
  if (!object) return { ok: false, error: "snapshot_object_missing" };
  const catalogue = JSON.parse(await object.text()) as { events?: Array<Record<string, any>> };
  return { ok: true, generated_at: manifest.published_at ?? null, events: buildMarketMoveSnapshot(Array.isArray(catalogue.events) ? catalogue.events : [], now).events };
}
