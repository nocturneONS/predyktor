import { describe, expect, it } from "vitest";
import { buildMarketMoveSnapshot, limitMarketMoves, providerTimeline } from "./market-move";

const now = new Date("2026-12-19T12:00:00Z");
const book = (pairs: Array<[string, number, number]>) => {
  const hist = (i: 0 | 1) => pairs.map(([at, a, b]) => ({ odds: i === 0 ? a : b, updated_at: at }));
  const last = pairs[pairs.length - 1];
  return { markets: [{ canonical_market_id: "TENNIS_MATCH_WINNER", outcomes: [
    { canonical_selection: "PARTICIPANT_A", odds: last[1], updated_at: last[0], history: hist(0) },
    { canonical_selection: "PARTICIPANT_B", odds: last[2], updated_at: last[0], history: hist(1) },
  ] }] };
};
const ev = (books: Record<string, any>, extra: Record<string, any> = {}) => ({ event_id: "e1", event_start: "2026-12-19T18:00:00Z", status: "scheduled", home_player: "A", away_player: "B", bookmakers: books, ...extra });

describe("market move", () => {
  it("builds a de-margined timeline per bookmaker", () => {
    const tl = providerTimeline(
      { odds: 1.8, updated_at: "2026-12-19T08:00:00Z", history: [{ odds: 2.0, updated_at: "2026-12-18T08:00:00Z" }] },
      { odds: 2.0, updated_at: "2026-12-19T08:00:00Z", history: [{ odds: 1.8, updated_at: "2026-12-18T08:00:00Z" }] },
    );
    expect(tl.length).toBe(2);
    expect(tl[0].pA).toBeCloseTo(0.4737, 3);
    expect(tl[1].pA).toBeCloseTo(0.5263, 3);
  });

  it("detects agreeing moves, first mover and strength", () => {
    const r = buildMarketMoveSnapshot([ev({
      sts: book([["2026-12-18T00:00:00Z", 2.0, 1.8], ["2026-12-18T20:00:00Z", 1.7, 2.15]]),
      betclic: book([["2026-12-18T00:00:00Z", 2.0, 1.8], ["2026-12-19T04:00:00Z", 1.72, 2.1]]),
      superbet: book([["2026-12-18T00:00:00Z", 1.98, 1.82], ["2026-12-19T08:00:00Z", 1.75, 2.05]]),
      lvbet: book([["2026-12-18T00:00:00Z", 2.0, 1.8]]),
    })], now);
    expect(r.count).toBe(1);
    const m = r.events[0].move;
    expect(m.side).toBe("player_a");
    expect(m.agreeing).toBe(3);
    expect(m.providers_total).toBe(4);
    expect(m.first_mover?.provider).toBe("sts");
    expect(m.shift_pp).toBeGreaterThan(3);
    expect(["moderate", "strong", "very_strong"]).toContain(m.strength);
  });

  it("ignores small, lone or past moves", () => {
    const small = { sts: book([["2026-12-18T00:00:00Z", 2.0, 1.8], ["2026-12-19T00:00:00Z", 1.96, 1.84]]), betclic: book([["2026-12-18T00:00:00Z", 2.0, 1.8]]), superbet: book([["2026-12-18T00:00:00Z", 2.0, 1.8]]) };
    expect(buildMarketMoveSnapshot([ev(small)], now).count).toBe(0);
    const lone = { sts: book([["2026-12-18T00:00:00Z", 2.0, 1.8], ["2026-12-19T00:00:00Z", 1.4, 2.9]]), betclic: book([["2026-12-18T00:00:00Z", 2.0, 1.8], ["2026-12-19T00:00:00Z", 1.5, 2.5]]), superbet: book([["2026-12-18T00:00:00Z", 2.0, 1.8]]), lvbet: book([["2026-12-18T00:00:00Z", 2.0, 1.8]]) };
    expect(buildMarketMoveSnapshot([ev(lone)], now).count).toBe(0);
    const moved = { sts: book([["2026-12-18T00:00:00Z", 2.0, 1.8], ["2026-12-19T00:00:00Z", 1.6, 2.3]]), betclic: book([["2026-12-18T00:00:00Z", 2.0, 1.8], ["2026-12-19T00:00:00Z", 1.6, 2.3]]), superbet: book([["2026-12-18T00:00:00Z", 2.0, 1.8], ["2026-12-19T00:00:00Z", 1.6, 2.3]]) };
    expect(buildMarketMoveSnapshot([ev(moved)], now).count).toBe(1);
    expect(buildMarketMoveSnapshot([ev(moved, { event_start: "2026-12-19T10:00:00Z" })], now).count).toBe(0);
    expect(limitMarketMoves([1, 2, 3, 4], 3)).toEqual([1, 2, 3]);
  });

  it("reports moves toward player B", () => {
    const toB = { sts: book([["2026-12-18T00:00:00Z", 1.8, 2.0], ["2026-12-19T00:00:00Z", 2.3, 1.6]]), betclic: book([["2026-12-18T00:00:00Z", 1.8, 2.0], ["2026-12-19T00:00:00Z", 2.2, 1.65]]), superbet: book([["2026-12-18T00:00:00Z", 1.8, 2.0], ["2026-12-19T00:00:00Z", 2.25, 1.62]]) };
    const m = buildMarketMoveSnapshot([ev(toB)], now).events[0].move;
    expect(m.side).toBe("player_b");
    expect(m.current_prob).toBeGreaterThan(m.open_prob);
    expect(m.providers[0].current_odds).toBeLessThan(m.providers[0].open_odds);
  });
});
