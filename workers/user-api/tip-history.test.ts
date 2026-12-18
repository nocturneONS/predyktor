import { describe, expect, it } from "vitest";
import { parseHistoryRange, summariseTipHistory } from "./tip-history";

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
