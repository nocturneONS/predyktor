import { describe, expect, it } from "vitest";
import { quoteFor } from "./market-value";
import { clvPct, settle, summarize, totalGames, trackKey, type TrackRow } from "./value-tracking";
import { trackValue } from "../telegram-bot/value-track";

const fresh = "2026-12-19T09:00:00Z";
const winner = (a: number, b: number) => ({ markets: [{ canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null, outcomes: [
  { canonical_selection: "PARTICIPANT_A", odds: a, updated_at: fresh, history: [{ odds: a, updated_at: fresh }] },
  { canonical_selection: "PARTICIPANT_B", odds: b, updated_at: fresh, history: [{ odds: b, updated_at: fresh }] }] }] });
const event = { event_id: "e1", event_start: "2026-12-19T18:00:00Z", status: "scheduled", home_player: "A", away_player: "B",
  bookmakers: { sts: winner(2.3, 1.6), betclic: winner(1.9, 1.9), lvbet: winner(1.9, 1.9), superbet: winner(1.9, 1.9) } };

describe("śledzenie Value Bets", () => {
  it("liczy gemy z wyniku i rozlicza rynki", () => {
    expect(totalGames("6-3 4-6 7-6(5)")).toBe(32);
    expect(totalGames("6-4 3-6 10-8")).toBe(20);
    expect(totalGames("6-3 ret.")).toBeNull();
    const r = { result_type: "regular", winner_side: "B", set_score_a: 1, set_score_b: 2, score_raw: "6-3 4-6 4-6" };
    expect(settle({ market: "TENNIS_MATCH_WINNER", line: null, selection: "player_b" }, r)).toBe("won");
    expect(settle({ market: "TENNIS_MATCH_WINNER", line: null, selection: "player_a" }, r)).toBe("lost");
    expect(settle({ market: "TENNIS_MATCH_TOTAL_GAMES", line: 28.5, selection: "over" }, r)).toBe("won");
    expect(settle({ market: "TENNIS_MATCH_TOTAL_SETS", line: 2.5, selection: "under" }, r)).toBe("lost");
    expect(settle({ market: "TENNIS_MATCH_TOTAL_GAMES", line: 29, selection: "over" }, r)).toBe("void");
    expect(settle({ market: "TENNIS_MATCH_WINNER", line: null, selection: "player_a" }, { result_type: "retired", winner_side: "A" })).toBe("void");
    expect(settle({ market: "TENNIS_MATCH_WINNER", line: null, selection: "player_a" }, null)).toBeNull();
  });
  it("podsumowanie: trafienia, ROI płaskiej stawki i CLV", () => {
    const base = { fair_first: 0.5, ev_first: 5, close_odds: 2.0, close_fair: 0.5 } as Partial<TrackRow>;
    const rows = [
      { ...base, odds_first: 2.2, outcome: "won" }, { ...base, odds_first: 2.1, outcome: "lost" },
      { ...base, odds_first: 2.0, outcome: "void" }, { ...base, odds_first: 2.0, outcome: null, close_fair: null },
    ] as Array<TrackRow & { outcome: any }>;
    const s = summarize(rows);
    expect(s).toMatchObject({ signals: 4, settled: 2, void: 1, pending: 1, won: 1, hit_rate_pct: 50, profit_units: 0.2, roi_pct: 10, with_close: 3 });
    expect(clvPct({ odds_first: 2.2, close_fair: 0.5 })).toBe(10);
  });
  it("kurs zamknięcia: kurs bukmachera i p rynku z pozostałych", () => {
    const q = quoteFor(event, "TENNIS_MATCH_WINNER", null, "player_a", "sts", Date.parse("2026-12-19T12:00:00Z"));
    expect(q).toEqual({ odds: 2.3, fair: 0.5, refs: 3 });
    expect(quoteFor(event, "TENNIS_MATCH_WINNER", null, "player_a", "nieznany", Date.parse("2026-12-19T12:00:00Z"))).toBeNull();
  });
  it("zapis do D1: nowy sygnał, potem aktualizacja zamknięcia", async () => {
    const statements: Array<{ sql: string; args: unknown[] }> = [];
    const db: any = {
      prepare: (sql: string) => ({ sql, args: [] as unknown[], bind(...a: unknown[]) { this.args = a; return this; },
        all: async () => ({ results: sql.startsWith("SELECT key") ? [{ key: trackKey("e1", "TENNIS_MATCH_WINNER", null, "player_a", "sts"), event_id: "e1", market: "TENNIS_MATCH_WINNER", line: null, selection: "player_a", provider: "sts" }] : [] }) }),
      batch: async (list: any[]) => { list.forEach((x) => statements.push({ sql: x.sql, args: x.args })); return []; },
    };
    const catalogue = { events: [event] };
    const bucket = { get: async (k: string) => ({ text: async () => JSON.stringify(k === "current/manifest.json" ? { files: { catalogue: "snapshots/x.json" } } : catalogue) }) };
    const r = await trackValue(db, bucket, new Date("2026-12-19T12:00:00Z"));
    expect(r).toMatchObject({ ok: true, signals: 1, closes: 1 });
    const ins = statements.find((s) => s.sql.includes("INSERT INTO value_track"))!;
    expect(ins.args.slice(0, 2)).toEqual([trackKey("e1", "TENNIS_MATCH_WINNER", null, "player_a", "sts"), "e1"]);
    expect(statements.find((s) => s.sql.startsWith("UPDATE value_track"))!.args.slice(0, 3)).toEqual([2.3, 0.5, 3]);
  });
});
