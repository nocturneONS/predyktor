import { describe, expect, it } from "vitest";
import { classifyApprovedMarket, filterApprovedMarkets } from "./market-catalogue";

describe("approved odds market catalogue", () => {
  it("keeps match winner and correct score markets", () => {
    expect(classifyApprovedMarket({ name: "Match Winner" })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "Moneyline" })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "1X2" })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "To Win" })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "Game Winner" })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "Dokładny wynik" })).toBe("correct_score");
    expect(classifyApprovedMarket({ name: "Wynik w setach", kind: "correct_score" })).toBe("correct_score");
    expect(classifyApprovedMarket({ name: "Łączna liczba gemów", specifiers: { line: "22.5" }, outcomes: [{ name: "Powyżej", odds: 2.1 }, { name: "Poniżej", odds: 1.8 }] })).toBe("total_games");
  });

  it("does not treat promotional BOOST labels as approved market types", () => {
    expect(classifyApprovedMarket({ name: "Odds Boost" })).toBeNull();
    expect(classifyApprovedMarket({ name: "BOOST Special" })).toBeNull();
  });

  it("allows only total sets lines 2.5, 3.5 and 4.5", () => {
    for (const line of ["2.5", "3.5", "4.5"]) {
      expect(classifyApprovedMarket({ name: "Total Sets", specifiers: { line } })).toBe("total_sets");
    }
    expect(classifyApprovedMarket({ name: "Total Sets", specifiers: { line: "1.5" } })).toBeNull();
  });

  it("keeps every total games line with both sides in the inclusive odds band", () => {
    for (const line of ["12.5", "22.5", "35.5"]) {
      expect(classifyApprovedMarket({
        name: "Total Games", specifiers: { line },
        outcomes: [{ name: "Over", odds: 2.5 }, { name: "Under", odds: 1.5 }],
      })).toBe("total_games");
    }
  });

  it("supports configurable inclusive Total Games odds bounds", () => {
    const market = { name: "Total Games", specifiers: { line: "22.5" }, outcomes: [{ name: "Over", odds: 1.8 }, { name: "Under", odds: 2.2 }] };
    expect(classifyApprovedMarket(market, { minTotalGamesOdds: 1.8, maxTotalGamesOdds: 2.2 })).toBe("total_games");
    expect(classifyApprovedMarket(market, { minTotalGamesOdds: 1.81, maxTotalGamesOdds: 2.2 })).toBeNull();
  });

  it("rejects a total games line when either side is absent or outside the odds band", () => {
    const base = { name: "Total Games", specifiers: { line: "22.5" } };
    expect(classifyApprovedMarket({ ...base, outcomes: [{ name: "Over", odds: 1.8 }] })).toBeNull();
    expect(classifyApprovedMarket({ ...base, outcomes: [{ name: "Over", odds: 1.49 }, { name: "Under", odds: 2.2 }] })).toBeNull();
    expect(classifyApprovedMarket({ ...base, outcomes: [{ name: "Over", odds: 2.2 }, { name: "Under", odds: 2.51 }] })).toBeNull();
    expect(classifyApprovedMarket({ ...base, outcomes: [
      { name: "Over", odds: 1.8 }, { name: "Over", odds: 1.9 }, { name: "Under", odds: 2.1 },
    ] })).toBeNull();
    expect(classifyApprovedMarket({ ...base, outcomes: [
      { name: "Over", odds: 1.8 }, { name: "Under", odds: 2.1 }, { name: "Under", odds: 2.2 },
    ] })).toBeNull();
  });

  it("fails closed for unknown markets and preserves approved source records", () => {
    const winner = { id: "mw-1", name: "Match Winner", outcomes: [] };
    const total = { id: "tg-22.5", name: "Total Games", specifiers: { line: "22.5" }, outcomes: [
      { name: "Over", odds: 2.1 }, { name: "Under", odds: 1.8 },
    ] };
    const unknown = { id: "x", name: "Player to win first game" };
    expect(filterApprovedMarkets([winner, total, unknown])).toEqual([winner, total]);
  });
});
