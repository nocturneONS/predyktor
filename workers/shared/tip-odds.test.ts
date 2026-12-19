import { describe, expect, it } from "vitest";
import { buildTipOdds, normalizeMarketKey } from "./tip-odds";

const book = (aOpen: number, aCur: number, bOpen: number, bCur: number) => ({ markets: [{ canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null, outcomes: [
  { canonical_selection: "PARTICIPANT_A", odds: aCur, first_update_odds: aOpen, updated_at: "2026-12-19T08:00:00Z", history: [{ odds: aOpen, updated_at: "2026-12-18T08:00:00Z" }, { odds: aCur, updated_at: "2026-12-19T08:00:00Z" }] },
  { canonical_selection: "PARTICIPANT_B", odds: bCur, first_update_odds: bOpen, updated_at: "2026-12-19T08:00:00Z", history: [{ odds: bOpen, updated_at: "2026-12-18T08:00:00Z" }, { odds: bCur, updated_at: "2026-12-19T08:00:00Z" }] },
] }] });

describe("tip odds", () => {
  it("maps market keys", () => {
    expect(normalizeMarketKey("match_winner")).toBe("TENNIS_MATCH_WINNER");
    expect(normalizeMarketKey("TENNIS_MATCH_TOTAL_GAMES")).toBe("TENNIS_MATCH_TOTAL_GAMES");
  });

  it("builds per-bookmaker odds, best odds and the dropping alert", () => {
    const ev = { bookmakers: { sts: book(1.8, 1.66, 2.0, 2.2), betclic: book(1.8, 1.6, 2.0, 2.3), lvbet: book(1.75, 1.62, 2.05, 2.25), superbet: book(1.7, 1.72, 2.1, 2.05) } };
    const r = buildTipOdds(ev, "TENNIS_MATCH_WINNER", "player_a", null)!;
    expect(r.side).toBe("A");
    expect(r.best).toEqual({ provider: "superbet", odds: 1.72 });
    expect(r.books.map((b) => b.provider)).toEqual(["superbet", "sts", "lvbet", "betclic"]);
    expect(r.books[1].change_pct).toBeCloseTo(-7.78, 1);
    expect(r.books[0].history.length).toBe(2);
    expect(r.dropping_alert.active).toBe(true);
    expect(r.dropping_alert.books).toBe(3);
  });

  it("returns the other side for player_b and nothing for unknown markets", () => {
    const ev = { bookmakers: { sts: book(1.8, 1.66, 2.0, 2.2) } };
    expect(buildTipOdds(ev, "TENNIS_MATCH_WINNER", "player_b", null)!.best).toEqual({ provider: "sts", odds: 2.2 });
    expect(buildTipOdds(ev, "TENNIS_SET_1_WINNER", "player_a", null)).toBeNull();
    expect(buildTipOdds(undefined, "TENNIS_MATCH_WINNER", "player_a", null)).toBeNull();
  });
});
