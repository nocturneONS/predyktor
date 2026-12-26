import { describe, expect, it } from "vitest";
import { parseHistoryRange, summariseTipHistory, marketKind, tipStatistics } from "./tip-history";

describe("tip history summary", () => {
  it("counts losses and voids and computes flat-stake profit on publication odds", () => {
    const summary = summariseTipHistory([
      { status: "settled", result: "won", publication_odds: "2.10" },
      { status: "settled", result: "won", publication_odds: 1.5 },
      { status: "settled", result: "lost", publication_odds: 1.8 },
      { status: "settled", result: "void", publication_odds: 1.9 },
      { status: "withdrawn", result: null, publication_odds: 2 },
    ]);
    expect(summary.counts).toEqual({ total: 5, settled: 4, won: 2, lost: 1, void: 1, withdrawn: 1 });
    expect(summary.hit_rate).toBe(0.6667);
    expect(summary.profit_units).toBe(0.6);
    expect(summary.yield).toBe(0.2);
  });
  it("returns null rates with no decided tips", () => {
    expect(summariseTipHistory([{ status: "settled", result: "void", publication_odds: 2 }])).toMatchObject({ hit_rate: null, yield: null, profit_units: 0 });
  });
  it("parses and validates the date range", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    expect(parseHistoryRange(new URL("https://x/history"), now)).toEqual({ from: "2026-01-01T00:00:00.000Z", to: "2026-12-19T12:00:00.000Z" });
    expect(parseHistoryRange(new URL("https://x/history?from=2026-12-10&to=2026-12-01"), now)).toBeNull();
    expect(parseHistoryRange(new URL("https://x/history?from=nonsense"), now)).toBeNull();
  });
});

describe("tipStatistics (25.12.2026)", () => {
  const r = (result: string | null, odds: number | null, at: string, sport = "tennis", market = "TENNIS_MATCH_WINNER", status = "settled") => ({ result, publication_odds: odds, at, sport, market, status });
  it("liczy przegrane tak samo jak wygrane, zwrot bez wpływu, wycofane osobno", () => {
    const s = tipStatistics([r("won", 2.5, "2026-12-31T23:30:00Z", "nba", "NBA_HANDICAP"), r("lost", 1.8, "2026-12-20T10:00:00Z"), r("void", 1.9, "2026-12-20T12:00:00Z"), r(null, 1.7, "2026-12-21T10:00:00Z", "tennis", "X", "withdrawn")]);
    expect(s.total).toEqual({ key: "all", won: 1, lost: 1, void: 1, hit_rate: 0.5, profit_units: 0.5, yield: 0.25, average_odds: 2.07 }); expect(s.withdrawn).toBe(1); expect(s.form).toEqual(["lost", "void", "won"]);
    expect(s.series).toEqual([{ day: "2026-12-20", units: -1, hit_rate: 0 }, { day: "2027-01-01", units: 0.5, hit_rate: 0.5 }]); expect(s.months.map((m) => m.key)).toEqual(["2027-01", "2026-12"]);
    expect(s.odds.map((o) => o.key)).toEqual(["1.51-1.80", "1.81-2.20", "2.21-3.00"]); expect(s.sports.map((x) => x.key)).toEqual(["tennis", "nba"]);
  });
  it("puste dane i rodzaje zakładów", () => {
    expect(tipStatistics([]).total).toMatchObject({ won: 0, hit_rate: null, yield: null, average_odds: null });
    expect(["TENNIS_MATCH_TOTAL_GAMES", "TENNIS_MATCH_SET_SCORE", "FOOTBALL_BTTS", "NHL_REGULATION", "FOOTBALL_GOALS", "match_winner", null].map(marketKind)).toEqual(["total", "score", "btts", "winner", "total", "winner", "other"]);
  });
});
