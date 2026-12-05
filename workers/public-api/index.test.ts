import { describe, expect, it } from "vitest";
import { orientOddsToCanonicalPlayers } from "./index";

const odds = {
  "1": { odds: 1.8, previous_odds: 1.9, updated_at: "2026-12-05T10:00:00Z", history: [] },
  "2": { odds: 2.1, previous_odds: 2.0, updated_at: "2026-12-05T10:00:00Z", history: [] },
};

describe("canonical bookmaker odds orientation", () => {
  it("keeps odds when provider and canonical player order match", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Josip Simundza", away_player: "Kunan Pantaratorn", odds },
      { home_player: "Josip Simundza", away_player: "Kunan Pantaratorn" },
    )).toEqual(odds);
  });

  it("swaps odds when provider order is reversed", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Kunan Pantaratorn", away_player: "Simundza J.", odds },
      { home_player: "Josip Simundza", away_player: "Kunan Pantaratorn" },
    )).toEqual({ "1": odds["2"], "2": odds["1"] });
  });

  it("does not guess when player identities cannot be resolved", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Unknown Player", away_player: "Kunan Pantaratorn", odds },
      { home_player: "Josip Simundza", away_player: "Kunan Pantaratorn" },
    )).toBeNull();
  });
});
