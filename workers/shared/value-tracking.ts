// Śledzenie skuteczności Value Bets (22.12.2026, tylko wewnętrznie — panel admina).
// Zapis: bot Telegram po każdej partii kursów (D1 predyktor-alerts, tabela value_track):
//  - pierwszy kurs i EV sygnału (moment wykrycia),
//  - ostatnia obserwacja przed startem meczu (kurs bukmachera i „uczciwe” p rynku) — przybliżenie kursu zamknięcia.
// Rozliczenie: User API przy odczycie, z wyniku meczu w Neon (tennis_events.metadata.result).
// Stawka płaska 1 j. na sygnał; zwrot (void) = 0. To statystyka sygnałów, nie zakładów użytkowników.

export interface TrackRow {
  key: string; event_id: string; event_start: number; home_player: string; away_player: string; tournament: string | null; tour: string | null;
  market: string; line: number | null; selection: string; provider: string; signal_type: string;
  first_seen: number; odds_first: number; fair_first: number; ev_first: number;
  last_seen: number; ev_max: number; seen_count: number;
  close_odds: number | null; close_fair: number | null; close_at: number | null; close_refs: number | null;
}
export interface MatchResult { result_type?: string; winner_side?: string; set_score_a?: number; set_score_b?: number; score_raw?: string }
export type Outcome = "won" | "lost" | "void" | null;

export const trackKey = (eventId: string, market: string, line: number | null, selection: string, provider: string) =>
  [eventId, market, line ?? "", selection, provider].join("|");

/** Gemy z wyniku „6-3 4-6 7-6(5)”; tie-break meczowy (np. 10-8) liczony jako 1 gem. */
export function totalGames(scoreRaw: string | undefined): number | null {
  const sets = String(scoreRaw ?? "").replace(/\([^)]*\)/g, "").trim().split(/\s+/).filter(Boolean);
  if (!sets.length) return null;
  let total = 0;
  for (const s of sets) {
    const m = s.match(/^(\d{1,2})-(\d{1,2})$/);
    if (!m) return null;
    const a = Number(m[1]), b = Number(m[2]);
    total += Math.max(a, b) >= 10 ? 1 : a + b;
  }
  return total;
}

/** Wynik sygnału. Krecz, walkower, odwołanie → void (reguły bukmacherów różnią się; tu upraszczamy). */
export function settle(row: Pick<TrackRow, "market" | "line" | "selection">, r: MatchResult | null | undefined): Outcome {
  if (!r || !r.result_type) return null;
  if (r.result_type !== "regular") return "void";
  if (row.market === "TENNIS_MATCH_WINNER") {
    if (r.winner_side !== "A" && r.winner_side !== "B") return null;
    return (row.selection === "player_a") === (r.winner_side === "A") ? "won" : "lost";
  }
  let value: number | null = null;
  if (row.market === "TENNIS_MATCH_TOTAL_SETS") value = Number.isFinite(r.set_score_a) && Number.isFinite(r.set_score_b) ? Number(r.set_score_a) + Number(r.set_score_b) : null;
  if (row.market === "TENNIS_MATCH_TOTAL_GAMES") value = totalGames(r.score_raw);
  if (value === null || row.line === null) return null;
  if (value === row.line) return "void";
  return (row.selection === "over") === (value > row.line) ? "won" : "lost";
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** CLV względem zamknięcia: kurs wzięty × p rynku na zamknięciu − 1 (w %). */
export const clvPct = (row: Pick<TrackRow, "odds_first" | "close_fair">) => row.close_fair ? r2((row.odds_first * row.close_fair - 1) * 100) : null;

export function summarize(rows: Array<TrackRow & { outcome: Outcome }>) {
  const settled = rows.filter((r) => r.outcome === "won" || r.outcome === "lost");
  const won = settled.filter((r) => r.outcome === "won");
  const profit = settled.reduce((s, r) => s + (r.outcome === "won" ? r.odds_first - 1 : -1), 0);
  const withClose = rows.filter((r) => r.close_fair);
  const clvs = withClose.map((r) => clvPct(r)!);
  const beat = withClose.filter((r) => r.close_odds && r.odds_first > r.close_odds).length;
  const avg = (xs: number[]) => xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
  return {
    signals: rows.length,
    settled: settled.length,
    void: rows.filter((r) => r.outcome === "void").length,
    pending: rows.filter((r) => r.outcome === null).length,
    won: won.length,
    hit_rate_pct: settled.length ? r2(won.length / settled.length * 100) : null,
    expected_hit_rate_pct: settled.length ? r2(settled.reduce((s, r) => s + r.fair_first, 0) / settled.length * 100) : null,
    profit_units: r2(profit),
    roi_pct: settled.length ? r2(profit / settled.length * 100) : null,
    avg_ev_first_pct: avg(rows.map((r) => r.ev_first)),
    avg_clv_pct: avg(clvs),
    clv_positive_pct: withClose.length ? r2(clvs.filter((c) => c > 0).length / withClose.length * 100) : null,
    beat_close_pct: withClose.length ? r2(beat / withClose.length * 100) : null,
    with_close: withClose.length,
  };
}
