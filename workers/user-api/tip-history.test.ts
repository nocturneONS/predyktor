import { describe, expect, it } from "vitest";
import { tipOfTheDay, parseHistoryRange, summariseTipHistory, marketKind, tipStatistics, voteStats } from "./tip-history";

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

describe("typ dnia (28.12.2026)", () => {
  const t = (id: string, up: number, down: number, at = "2026-12-28T18:00:00Z") => ({ id, up, down, scheduled_at: at, result: null });
  it("każdy kciuk w dół znosi jeden w górę", () => { expect(tipOfTheDay([t("a", 9, 6), t("b", 5, 1), t("c", 0, 0)])!.id).toBe("b"); expect(tipOfTheDay([t("a", 0, 2), t("b", 0, 1)])!.id).toBe("b"); });
  it("przy remisie więcej głosów w górę, potem wcześniejszy mecz; bez typów pusto", () => { expect(tipOfTheDay([t("a", 3, 1), t("b", 5, 3)])!.id).toBe("b"); expect(tipOfTheDay([t("a", 1, 0), t("b", 1, 0, "2026-12-28T12:00:00Z")])!.id).toBe("b"); expect(tipOfTheDay([])).toBeNull(); });
});

describe("moje statystyki (28.12.2026, 12:05)", () => {
  const now = new Date("2026-12-28T12:00:00Z"), v = (vote: string, start_at: string, result: string | null) => ({ vote, start_at, result });
  it("kciuk w dół przy przegranym zakładzie jest trafiony; dni w strefie czytelnika", () => {
    const rows = [v("up", "2026-12-10T12:00:00Z", "won"), v("down", "2026-12-11T12:00:00Z", "lost"), v("down", "2026-12-12T12:00:00Z", "won"), v("up", "2026-11-30T23:30:00Z", "won"), v("up", "2026-10-01T12:00:00Z", "lost")];
    expect(voteStats(rows, "Europe/Warsaw", now)).toEqual({ votes: 5, hits: 3, waiting: 0, unsettled: 0, days: { "2026-12-10": [1, 0], "2026-12-11": [1, 0], "2026-12-12": [0, 1], "2026-12-01": [1, 0], "2026-10-01": [0, 1] }, sports: {} });
    expect(voteStats([{ ...rows[0]!, sport: "nba" }, { ...rows[0]!, sport: "tennis" }], "Europe/Warsaw", now)).toMatchObject({ votes: 2, sports: { nba: { "2026-12-10": [1, 0] }, tennis: { "2026-12-10": [1, 0] } } });
    expect(voteStats(rows, "UTC", now).days["2026-11-30"]).toEqual([1, 0]);
  });
  it("zwroty i stare mecze bez wyniku nie wchodzą do sumy", () => {
    expect(voteStats([v("up", "2026-12-20T12:00:00Z", "void"), v("up", "2026-12-20T12:00:00Z", null), v("up", "2026-12-27T12:00:00Z", null), v("up", "2026-12-29T12:00:00Z", null)], "UTC", now)).toEqual({ votes: 0, hits: 0, waiting: 2, unsettled: 2, days: {}, sports: {} });
  });
});
