import { footballDifferences, type FootballOffer } from "../shared/value-differences";
// Panel admina „Piłka”: nadchodzące prognozy, sygnały i skuteczność. Remis nigdy nie jest typem.
export type FootballRow = {
  id: string; provider: string; league: string; start_at: string; home: string; away: string; home_team: string; away_team: string; model: string; predicted_at: string;
  p_home: number; p_away: number; p_over25: number; p_under25: number; p_btts_yes: number; p_btts_no: number;
  hg: number | null; ag: number | null;
  odds: Record<string, { price: number; open: number; active: boolean; provider?: string }> | null;
  providers?: string[];
  signals: Array<{ provider?: string; type: string; pick: string; price: number; detail: Record<string, unknown>; first_seen: string }> | null;
};
const PAIRS = { "1x2": ["home", "away"], goals: ["over25", "under25"], btts: ["btts_yes", "btts_no"] } as const;
export const STEPS = [0, 0.55, 0.6, 0.65, 0.7];
const p = (r: FootballRow, pick: string) => Number((r as any)["p_" + pick]);
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

export function won(pick: string, hg: number, ag: number): boolean {
  switch (pick) {
    case "home": return hg > ag;
    case "away": return ag > hg;
    case "over25": return hg + ag > 2;
    case "under25": return hg + ag < 3;
    case "btts_yes": return hg > 0 && ag > 0;
    case "btts_no": return hg === 0 || ag === 0;
    default: throw new Error("unknown_pick: " + pick);
  }
}

/** Ten sam mecz u kilku bukmacherów -> jeden wiersz z najlepszym aktywnym kursem na każdy typ. */
export function mergeBooks(rows: FootballRow[]): FootballRow[] {
  const groups = new Map<string, FootballRow[]>();
  for (const r of rows) {
    const near = [...groups.values()].find((g) => g[0].league === r.league && g[0].model === r.model && g[0].home_team === r.home_team && g[0].away_team === r.away_team && Math.abs(Date.parse(g[0].start_at) - Date.parse(r.start_at)) < 36 * 3600e3);
    if (near) near.push(r); else groups.set(r.provider + r.id + r.model, [r]);
  }
  return [...groups.values()].map((g) => {
    const main = g.find((r) => r.provider === "superbet") ?? g[0]; const odds: NonNullable<FootballRow["odds"]> = {};
    for (const r of g) for (const [pick, o] of Object.entries(r.odds ?? {})) {
      const best = odds[pick];
      if (!best || (o.active && !best.active) || (o.active === best.active && o.price > best.price)) odds[pick] = { ...o, provider: r.provider };
    }
    const signals = g.flatMap((r) => (r.signals ?? []).map((s) => ({ ...s, provider: r.provider })));
    const done = g.find((r) => r.hg !== null);
    return { ...main, odds, providers: g.filter((r) => Object.values(r.odds ?? {}).some((o) => o.active)).map((r) => r.provider), signals: signals.length ? signals : null, hg: done?.hg ?? null, ag: done?.ag ?? null };
  });
}

/** Kto miał rację, gdy model i bukmacherzy się rozeszli: ostatnia prognoza i ostatnie kursy przed meczem. */
export function differenceReport(input: FootballRow[]) {
  const done = input.filter((r) => r.hg !== null && r.ag !== null);
  const offers = done.map((r) => ({ ...r, odds: Object.fromEntries(Object.entries(r.odds ?? {}).map(([k, o]) => [k, o.price])) })) as unknown as FootballOffer[];
  const all = footballDifferences(offers, 0).map((d) => { const r = done.find((x) => x.id === d.event_id)!; return { ...d, hit: won(d.selection, r.hg!, r.ag!) }; });
  return ([["plus", 3, 10], ["plus", 10, 100], ["minus", 3, 10], ["minus", 10, 100]] as const).map(([sign, from, to]) => {
    const g = all.filter((d) => (sign === "plus") === (d.diff_pp > 0) && Math.abs(d.diff_pp) >= from && Math.abs(d.diff_pp) < to);
    const avg = (f: (d: typeof g[number]) => number) => g.length ? round(g.reduce((s, d) => s + f(d), 0) / g.length) : null;
    return { sign, from, to: to === 100 ? null : to, n: g.length, model_pct: avg((d) => d.model_pct), market_pct: avg((d) => d.market_pct), hit_pct: avg((d) => d.hit ? 100 : 0) };
  });
}

export function footballSummary(input: FootballRow[], now: number) {
  const rows = mergeBooks(input);
  const settled = rows.filter((r) => r.hg !== null && r.ag !== null);
  const accuracy = Object.entries(PAIRS).flatMap(([market, picks]) => {
    const best = settled.map((r) => { const pick = p(r, picks[0]) >= p(r, picks[1]) ? picks[0] : picks[1]; return { prob: p(r, pick), hit: won(pick, r.hg!, r.ag!) }; });
    return STEPS.map((min) => {
      const g = best.filter((b) => b.prob >= min);
      return { market, min_pct: Math.round(min * 100), n: g.length, hit_pct: g.length ? round(100 * g.filter((b) => b.hit).length / g.length) : null, expected_pct: g.length ? round(100 * g.reduce((s, b) => s + b.prob, 0) / g.length) : null };
    });
  });
  const all = rows.flatMap((r) => (r.signals ?? []).map((s) => {
    const done = r.hg !== null && r.ag !== null;
    return { ...s, price: Number(s.price), match_id: r.id, league: r.league, home: r.home, away: r.away, start_at: r.start_at, outcome: done ? (won(s.pick, r.hg!, r.ag!) ? "won" : "lost") : null,
      last_price: Date.parse(r.start_at) <= now ? r.odds?.[s.pick]?.price ?? null : null };
  }));
  const signals = [...new Set(all.map((s) => s.type))].map((type) => {
    const g = all.filter((s) => s.type === type), d = g.filter((s) => s.outcome);
    const profit = d.reduce((sum, s) => sum + (s.outcome === "won" ? s.price - 1 : -1), 0);
    return { type, n: g.length, settled: d.length, won: d.filter((s) => s.outcome === "won").length, profit_units: round(profit, 2), roi_pct: d.length ? round(100 * profit / d.length) : null };
  });
  return {
    differences: differenceReport(input),
    upcoming: rows.filter((r) => Date.parse(r.start_at) > now).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at)),
    settled: settled.sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at)).slice(0, 100),
    waiting: rows.filter((r) => Date.parse(r.start_at) <= now && r.hg === null).length, accuracy, signals, signal_items: all.sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at)).slice(0, 200),
  };
}
