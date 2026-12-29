import { MIN_DIFF_PP, fairProbs } from "../shared/value-differences";
// Panel admina „Model tenisa” (tryb próbny): prosty model obok obecnych. Cel właściciela (24.12.2026): model jak najbliżej kursów,
// żeby duża różnica była anomalią do sprawdzenia. Dlatego główną miarą jest odległość od kursów.
export type TennisModelRow = {
  id: string; tour: string; tournament: string | null; start_at: string; player_a: string; player_b: string; surface: string | null; predicted_at: string;
  simple: number; v1: number | null; v2: number | null; open: number | null;
  quotes: Array<{ provider: string; a: number; b: number }> | null;
  status: string; result_type: string | null; winner_side: string | null;
};
type Name = "simple" | "v1" | "v2";
type Ready = TennisModelRow & { market: number | null; books: number; diff_pp: number | null; won_a: boolean | null };
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Szansa zawodnika A z kursów bez marży: mediana bukmacherów. Bez kompletu kursów = null. */
export function prepare(r: TennisModelRow): Ready {
  const fair = (r.quotes ?? []).flatMap((q) => { const p = fairProbs([q.a, q.b]); return p ? [p[0]] : []; });
  const market = fair.length ? median(fair) : null;
  const regular = r.status === "settled" && r.result_type === "regular" && (r.winner_side === "A" || r.winner_side === "B");
  return { ...r, market, books: fair.length, diff_pp: market === null ? null : round((r.simple - market) * 100), won_a: regular ? r.winner_side === "A" : null };
}

/** Te same mecze dla wszystkich porównywanych modeli; bez kursów albo bez którejś prognozy mecz wypada. */
export function compare(rows: Ready[], models: Name[]) {
  const same = rows.filter((r) => r.market !== null && models.every((m) => r[m] !== null));
  const done = same.filter((r) => r.won_a !== null);
  const line = (name: Name | "market") => {
    const p = (r: Ready) => (name === "market" ? r.market : r[name]) as number;
    return {
      name, gap_pp: name === "market" || !same.length ? null : round(mean(same.map((r) => Math.abs(p(r) - r.market!) * 100))),
      hit_pct: done.length ? round(100 * mean(done.map((r) => ((p(r) > 0.5) === r.won_a ? 1 : 0)))) : null,
      logloss: done.length ? round(-mean(done.map((r) => Math.log(r.won_a ? p(r) : 1 - p(r)))), 3) : null,
    };
  };
  return { matches: same.length, settled: done.length, lines: [...models.map(line), line("market")] };
}

/** Anomalie: co dawał model, co kursy i ile razy naprawdę wygrał zawodnik, którego model cenił wyżej. */
export function anomalies(rows: Ready[]) {
  const done = rows.filter((r) => r.won_a !== null && r.diff_pp !== null);
  return ([[MIN_DIFF_PP, 10], [10, 20], [20, null]] as const).map(([from, to]) => {
    const g = done.filter((r) => Math.abs(r.diff_pp!) >= from && (to === null || Math.abs(r.diff_pp!) < to))
      .map((r) => (r.diff_pp! > 0 ? { model: r.simple, market: r.market!, won: r.won_a! } : { model: 1 - r.simple, market: 1 - r.market!, won: !r.won_a! }));
    const pct = (f: (x: typeof g[number]) => number) => (g.length ? round(100 * mean(g.map(f))) : null);
    return { from, to, n: g.length, model_pct: pct((x) => x.model), market_pct: pct((x) => x.market), won_pct: pct((x) => (x.won ? 1 : 0)) };
  });
}

export function tennisModelSummary(input: TennisModelRow[], now: number) {
  const rows = input.map(prepare), start = (r: Ready) => Date.parse(r.start_at);
  const item = ({ quotes: _quotes, ...r }: Ready) => r;
  return {
    min_diff_pp: MIN_DIFF_PP,
    all: compare(rows, ["simple", "v1"]), with_v2: compare(rows, ["simple", "v1", "v2"]), anomalies: anomalies(rows),
    upcoming: rows.filter((r) => start(r) > now).sort((a, b) => start(a) - start(b)).map(item),
    settled: rows.filter((r) => r.won_a !== null).sort((a, b) => start(b) - start(a)).slice(0, 100).map(item),
  };
}
