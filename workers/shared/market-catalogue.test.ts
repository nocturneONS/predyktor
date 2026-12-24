import { describe, expect, it } from "vitest";
import { classifyApprovedMarket, filterApprovedMarkets, marketCatalogueOptionsForFixture, marketCatalogueOptionsFromEnv, marketStoragePayload, mergeMarketCatalogueSummaries, summarizeMarketCatalogue } from "./market-catalogue";

describe("approved odds market catalogue", () => {
  it("keeps match winner and correct score markets", () => {
    const winnerOutcomes = [{ name: "Katie Boulter" }, { name: "Player B" }];
    expect(classifyApprovedMarket({ name: "Match Winner", outcomes: winnerOutcomes })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "Moneyline", outcomes: winnerOutcomes })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "1X2", outcomes: winnerOutcomes })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "To Win", outcomes: winnerOutcomes })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "Game Winner", outcomes: winnerOutcomes })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "Match Winner", outcomes: [{ name: "Player A" }, { name: "Draw" }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Zwycięzca seta", kind: "winner", outcomes: [{ name: "Player A" }, { name: "Player B" }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Winner of Set", outcomes: [{ name: "Player A" }, { name: "Player B" }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Dokładny wynik" })).toBeNull();
    expect(classifyApprovedMarket({ name: "Dokładny wynik meczu", outcomes: [{ name: "2:0" }] })).toBe("correct_score");
    expect(classifyApprovedMarket({ name: "Wynik w setach", kind: "correct_score", outcomes: [{ name: "2:1" }] })).toBe("correct_score");
    expect(classifyApprovedMarket({ name: "Set 1 Correct Score", outcomes: [{ name: "6:4" }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Łączna liczba gemów", specifiers: { line: "22.5" }, outcomes: [{ name: "Powyżej", odds: 2.1 }, { name: "Poniżej", odds: 1.8 }] })).toBe("total_games");
  });

  it("does not treat promotional BOOST labels as approved market types", () => {
    expect(classifyApprovedMarket({ name: "Odds Boost" })).toBeNull();
    expect(classifyApprovedMarket({ name: "BOOST Special" })).toBeNull();
  });

  it("allows only total sets lines 2.5, 3.5 and 4.5", () => {
    expect(classifyApprovedMarket({ name: "Total Sets", specifiers: { line: "2.5" }, outcomes: [{ name: "Over" }, { name: "Under" }] })).toBe("total_sets");
    for (const line of ["3.5", "4.5"]) {
      expect(classifyApprovedMarket({ name: "Total Sets", specifiers: { line }, outcomes: [{ name: "Over" }, { name: "Under" }] })).toBeNull();
      expect(classifyApprovedMarket({ name: "Total Sets", specifiers: { line }, outcomes: [{ name: "Over" }, { name: "Under" }] }, { bestOf: 5 })).toBe("total_sets");
    }
    expect(classifyApprovedMarket({ name: "Total Sets", specifiers: { line: "1.5" }, outcomes: [{ name: "Over" }, { name: "Under" }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Total Sets", specifiers: { line: "2.5" }, outcomes: [{ name: "Over" }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Total Sets", outcomes: [{ name: "Over 2.5" }, { name: "Under 2.5" }] })).toBe("total_sets");
    expect(classifyApprovedMarket({ name: "Total Sets", outcomes: [{ name: "Over 2.5" }, { name: "Under 3.5" }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Total Sets", specifiers: { line: "2.5" }, outcomes: [{ name: "Over 2.5" }, { name: "Under 3.5" }] })).toBeNull();
  });

  it("keeps every total games line with both sides in the inclusive odds band", () => {
    for (const line of ["12.5", "22.5", "35.5"]) {
      expect(classifyApprovedMarket({
        name: "Total Games", specifiers: { line },
        outcomes: [{ name: "Over", odds: 2.5 }, { name: "Under", odds: 1.5 }],
      })).toBe("total_games");
    }
    for (const pair of [[1.6, 2.0], [1.85, 1.85]]) {
      expect(classifyApprovedMarket({
        name: "Total Games", specifiers: { line: "22.5" },
        outcomes: [{ name: "Over", odds: pair[0] }, { name: "Under", odds: pair[1] }],
      })).toBe("total_games");
    }
  });

  it("reads Total Games odds thresholds from runtime environment bindings", () => {
    expect(marketCatalogueOptionsFromEnv({})).toEqual({ minTotalGamesOdds: 1.5, maxTotalGamesOdds: 2.5 });
    expect(marketCatalogueOptionsFromEnv({ TOTAL_GAMES_MIN_ODDS: "1.65", TOTAL_GAMES_MAX_ODDS: "2.45" }))
      .toEqual({ minTotalGamesOdds: 1.65, maxTotalGamesOdds: 2.45 });
    expect(() => marketCatalogueOptionsFromEnv({ TOTAL_GAMES_MIN_ODDS: "2.6", TOTAL_GAMES_MAX_ODDS: "2.5" }))
      .toThrow("must not exceed");
    expect(() => marketCatalogueOptionsFromEnv({ TOTAL_GAMES_MIN_ODDS: "not-a-price" }))
      .toThrow("finite decimal odds");
  });

  it("infers ATP Grand Slam main-draw format but keeps qualifying and WTA at best-of-three", () => {
    expect(marketCatalogueOptionsForFixture({}, { categoryName: "ATP", tournamentName: "Australian Open" }).bestOf).toBe(5);
    expect(marketCatalogueOptionsForFixture({}, { categoryName: "ATP", tournamentName: "Roland-Garros" }).bestOf).toBe(5);
    expect(marketCatalogueOptionsForFixture({}, { categoryName: "ATP", tournamentName: "Australian Open Qualifying" }).bestOf).toBe(3);
    expect(marketCatalogueOptionsForFixture({}, { categoryName: "WTA", tournamentName: "Australian Open" }).bestOf).toBe(3);
    expect(marketCatalogueOptionsForFixture({}, { raw: { match_format: "best_of_5" } }).bestOf).toBe(5);
  });
  it("keeps only tennis match scores possible for the available match format", () => {
    const market = {
      name: "Correct Score",
      outcomes: [
        { name: "2:0" }, { name: "2:1" }, { name: "3:0" }, { name: "3:1" }, { name: "3:2" },
        { name: "0:2" }, { name: "1:2" }, { name: "0:3" }, { name: "1:3" }, { name: "2:3" },
        { name: "1:0" }, { name: "2:2" }, { name: "3:3" }, { name: "4:0" },
      ],
    };
    expect(filterApprovedMarkets([market])[0].outcomes?.map((outcome) => outcome.name))
      .toEqual(["2:0", "2:1", "0:2", "1:2"]);

    const bestOfThree = marketCatalogueOptionsForFixture({}, { raw: { best_of: 3 } });
    expect(filterApprovedMarkets([market], bestOfThree)[0].outcomes?.map((outcome) => outcome.name))
      .toEqual(["2:0", "2:1", "0:2", "1:2"]);

    const bestOfFive = marketCatalogueOptionsForFixture({}, { raw: { best_of: 5 } });
    expect(filterApprovedMarkets([market], bestOfFive)[0].outcomes?.map((outcome) => outcome.name))
      .toEqual(["3:0", "3:1", "3:2", "0:3", "1:3", "2:3"]);
    const marketExplicitBestOfFive = { ...market, best_of: 5 };
    const defaultFixtureFormat = marketCatalogueOptionsForFixture({}, {});
    expect(filterApprovedMarkets([marketExplicitBestOfFive], defaultFixtureFormat)[0].outcomes?.map((outcome) => outcome.name))
      .toEqual(["3:0", "3:1", "3:2", "0:3", "1:3", "2:3"]);
  });

  it("recognizes provider-specific longName outcomes for Total Games pairs", () => {
    expect(classifyApprovedMarket({
      name: "Total Games",
      line: "22.5",
      outcomes: [{ longName: "Over 22.5", odds: 1.85 }, { longName: "Under 22.5", odds: 2.15 }],
    })).toBe("total_games");
  });

  it("supports configurable inclusive Total Games odds bounds", () => {
    const market = { name: "Total Games", specifiers: { line: "22.5" }, outcomes: [{ name: "Over", odds: 1.8 }, { name: "Under", odds: 2.2 }] };
    expect(classifyApprovedMarket(market, { minTotalGamesOdds: 1.8, maxTotalGamesOdds: 2.2 })).toBe("total_games");
    expect(classifyApprovedMarket(market, { minTotalGamesOdds: 1.81, maxTotalGamesOdds: 2.2 })).toBeNull();
  });

  it("rejects a total games line when either side is absent or outside the odds band", () => {
    const base = { name: "Total Games", specifiers: { line: "22.5" } };
    expect(classifyApprovedMarket({ ...base, outcomes: [{ name: "Over", odds: 1.8 }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Total Games", outcomes: [{ name: "Over", odds: 1.8 }, { name: "Under", odds: 2.1 }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Total Games", outcomes: [{ name: "Over 22.5", odds: 1.8 }, { name: "Under 23.5", odds: 2.1 }] })).toBeNull();
    expect(classifyApprovedMarket({ name: "Total Games", specifiers: { line: 0 }, outcomes: [{ name: "Over 22.5", odds: 1.8 }, { name: "Under 22.5", odds: 2.1 }] })).toBe("total_games");
    expect(classifyApprovedMarket({ ...base, outcomes: [{ name: "Over", odds: 1.49 }, { name: "Under", odds: 2.2 }] })).toBeNull();
    expect(classifyApprovedMarket({ ...base, outcomes: [{ name: "Over", odds: 2.2 }, { name: "Under", odds: 2.51 }] })).toBeNull();
    expect(classifyApprovedMarket({ ...base, outcomes: [
      { name: "Over", odds: 1.8 }, { name: "Over", odds: 1.9 }, { name: "Under", odds: 2.1 },
    ] })).toBeNull();
    expect(classifyApprovedMarket({ ...base, outcomes: [
      { name: "Over", odds: 1.8 }, { name: "Under", odds: 2.1 }, { name: "Under", odds: 2.2 },
    ] })).toBeNull();
  });




  it("recognizes standalone Polish match-winner markets used by Betfan and Superbet", () => {
    const betfanMarket = {
      name: "Zwycięzca",
      marketTypeName: "6",
      outcomes: [
        { name: "Roberto Carballes Baena", odds: 1.65 },
        { name: "Yannik Kelm", odds: 2.2 },
      ],
    };
    const superbetMarket = {
      name: "Zwycięzca",
      market_type_name: "Zwycięzca",
      outcomes: [
        { name: "Roberto Carballes Baena wygra", odds: 1.65 },
        { name: "Yannik Kelm wygra", odds: 2.2 },
      ],
    };
    expect(classifyApprovedMarket(betfanMarket)).toBe("match_winner");
    expect(classifyApprovedMarket(superbetMarket)).toBe("match_winner");
    expect(filterApprovedMarkets([betfanMarket, superbetMarket])).toEqual([betfanMarket, superbetMarket]);
  });

  it("supports provider aliases for Total Sets without confusing Total Games", () => {
    const pair = [{ name: "Over 2.5" }, { name: "Under 2.5" }];
    for (const name of ["Total Number of Sets", "Sets Over/Under", "Total Sets"]) {
      expect(classifyApprovedMarket({ name, specifiers: { line: "2.5" }, outcomes: pair })).toBe("total_sets");
    }
    expect(classifyApprovedMarket({ name: "Total Games", specifiers: { line: "22.5" }, outcomes: [
      { name: "Over", odds: 1.8 }, { name: "Under", odds: 2.2 },
    ] })).toBe("total_games");
  });

  it("keeps market status metadata without duplicating raw selection arrays", () => {
    const payload = marketStoragePayload({
      status: "suspended",
      raw: { marketStatus: "closed", outcomes: [{ id: "one", odds: 1.9 }], privateField: "omit" },
      outcomes: [{ name: "Player A" }, { name: "Player B" }],
    });
    expect(payload).toEqual({ status: "suspended", marketStatus: "closed" });
    expect(payload).not.toHaveProperty("outcomes");
  });
  it("reports approved, rejected and unrecognized markets with outcome counts", () => {
    const summary = summarizeMarketCatalogue([
      { name: "Match Winner", outcomes: [{ name: "Player A" }, { name: "Player B" }] },
      { name: "Total Sets", specifiers: { line: "1.5" }, outcomes: [{ name: "Over" }, { name: "Under" }] },
      { name: "Total Games", specifiers: { line: "22.5" }, outcomes: [{ name: "Over", odds: 1.8 }] },
      { name: "Player to win first game", outcomes: [{ name: "Yes" }, { name: "No" }, { name: "Other" }] },
    ]);

    expect(summary).toMatchObject({
      received: 4,
      approved: 1,
      rejected: 3,
      unrecognized: 1,
      outcomes_received: 8,
      outcomes_approved: 2,
      outcomes_rejected: 6,
      rejected_by_reason: {
        unsupported_total_sets_line: 1,
        total_games_pair_outside_band_or_incomplete: 1,
        unrecognized_market_type: 1,
      },
      by_kind: {
        match_winner: { received: 1, approved: 1, rejected: 0, outcomes_received: 2, outcomes_approved: 2 },
        total_sets: { received: 1, approved: 0, rejected: 1, outcomes_received: 2, outcomes_approved: 0 },
        total_games: { received: 1, approved: 0, rejected: 1, outcomes_received: 1, outcomes_approved: 0 },
        correct_score: { received: 0, approved: 0, rejected: 0, outcomes_received: 0, outcomes_approved: 0 },
      },
    });
  });

  it("merges per-event diagnostics without losing rejection reasons", () => {
    const first = summarizeMarketCatalogue([{ name: "Match Winner", outcomes: [{ name: "A" }, { name: "B" }] }]);
    const second = summarizeMarketCatalogue([{ name: "Unknown market" }]);
    const merged = mergeMarketCatalogueSummaries([first, second]);

    expect(merged.received).toBe(2);
    expect(merged.approved).toBe(1);
    expect(merged.unrecognized).toBe(1);
    expect(merged.rejected_by_reason.unrecognized_market_type).toBe(1);
    expect(merged.outcomes_received).toBe(2);
  });

  it("fails closed for unknown markets and preserves approved source records", () => {
    const winner = { id: "mw-1", name: "Match Winner", outcomes: [{ name: "Player A" }, { name: "Player B" }] };
    const total = { id: "tg-22.5", name: "Total Games", specifiers: { line: "22.5" }, outcomes: [
      { name: "Over", odds: 2.1 }, { name: "Under", odds: 1.8 },
    ] };
    const unknown = { id: "x", name: "Player to win first game" };
    expect(filterApprovedMarkets([winner, total, unknown])).toEqual([winner, total]);
  });
});


describe("match Total Games excludes player-specific totals", () => {
  it("rejects provider player-total markets even when their labels contain games", () => {
    const market = {
      name: "Corban Crowther Suma Gemów",
      kind: "player_total",
      specifiers: { line: "5.5", player: "Corban Crowther" },
      outcomes: [{ name: "Powyżej", odds: 1.68 }, { name: "Poniżej", odds: 1.98 }],
    };
    expect(classifyApprovedMarket(market)).toBeNull();
    expect(filterApprovedMarkets([market])).toEqual([]);
  });
});


it("rejects LVBet player-specific total games markets", () => {
  const market = {
    name: "Gracz 2 - Suma gemów",
    label: "player 2 total games",
    kind: "Zakłady specjalne na zawodników",
    specifiers: { line: 12.5 },
    outcomes: [{ name: "Powyżej", odds: 1.8 }, { name: "Poniżej", odds: 1.9 }],
  };
  expect(classifyApprovedMarket(market)).toBeNull();
  expect(filterApprovedMarkets([market])).toEqual([]);
});


describe("match Total Games excludes named player totals", () => {
  it("rejects Betfan player game totals even when the provider kind is a generic numeric id", () => {
    const markets = [
      { name: "Nicolas Kicker - liczba gemów", market_name: "Nicolas Kicker - liczba gemów", kind: "-2565", specifiers: { line: "12.5" }, outcomes: [{ name: "Powyżej", odds: 1.93 }, { name: "Poniżej", odds: 1.72 }] },
      { name: "Alvaro Guillen Meza - liczba gemów", market_name: "Alvaro Guillen Meza - liczba gemów", kind: "-2564", specifiers: { line: "11.5" }, outcomes: [{ name: "Powyżej", odds: 1.68 }, { name: "Poniżej", odds: 1.97 }] },
      { name: "Liczba gemów", market_name: "Liczba gemów", kind: "47", specifiers: { line: "22.5" }, outcomes: [{ name: "Powyżej", odds: 2.05 }, { name: "Poniżej", odds: 1.65 }] },
    ];
    expect(classifyApprovedMarket(markets[0])).toBeNull();
    expect(classifyApprovedMarket(markets[1])).toBeNull();
    expect(classifyApprovedMarket(markets[2])).toBe("total_games");
  });
});

describe("market scope and settlement must not merge (Stage 2, inventory 2026-12-18)", () => {
  const pair = (a: string, b: string, oa = 1.8, ob = 2.0) => [{ name: a, odds: oa }, { name: b, odds: ob }];
  it("rejects settlement variants of match winner (eFortuna refund if loses 1:2)", () => {
    expect(classifyApprovedMarket({ name: "Zwycięzca meczu (zwrot jeżeli przegra 1:2 w setach)", outcomes: pair("Player A", "Player B") })).toBeNull();
  });
  it("keeps the standard match winner variants", () => {
    expect(classifyApprovedMarket({ name: "Zwycięzca meczu (krecz=zwrot)", outcomes: pair("Player A", "Player B") })).toBe("match_winner");
    expect(classifyApprovedMarket({ name: "Zwycięzca meczu", outcomes: pair("Player A", "Player B") })).toBe("match_winner");
  });
  it("rejects set winner and set-scoped totals written as '1. set' or '1 Set'", () => {
    expect(classifyApprovedMarket({ name: "Zwycięzca seta", outcomes: pair("Player A", "Player B") })).toBeNull();
    expect(classifyApprovedMarket({ name: "1. set - liczba gemów", specifiers: { line: "9.5" }, outcomes: pair("Powyżej 9.5", "Poniżej 9.5", 1.9, 1.9) })).toBeNull();
    expect(classifyApprovedMarket({ name: "1 Set - Suma gemów", specifiers: { line: "9.5" }, outcomes: pair("Powyżej 9.5", "Poniżej 9.5", 1.9, 1.9) })).toBeNull();
  });
  it("rejects player-scoped game totals and keeps match totals", () => {
    expect(classifyApprovedMarket({ name: "Robert Strombachs Suma Gemów", specifiers: { line: "10.5", player: "Robert Strombachs" }, outcomes: pair("Powyżej 10.5", "Poniżej 10.5", 1.9, 1.9) })).toBeNull();
    expect(classifyApprovedMarket({ name: "Valerio Aboian - liczba gemów", specifiers: { line: "11.5" }, outcomes: pair("Powyżej 11.5", "Poniżej 11.5", 1.9, 1.9) })).toBeNull();
    expect(classifyApprovedMarket({ name: "Łączna liczba gemów", specifiers: { line: "22.5" }, outcomes: pair("Powyżej 22.5", "Poniżej 22.5", 1.9, 1.9) })).toBe("total_games");
    expect(classifyApprovedMarket({ name: "Mecz - Suma Gemów", specifiers: { line: "22.5" }, outcomes: pair("Powyżej 22.5", "Poniżej 22.5", 1.9, 1.9) })).toBe("total_games");
  });
  it("dokładny wynik i handicap setowy: zapisy wszystkich sześciu bukmacherów, bez wyniku jednego seta i handicapu gemowego", () => {
    const score = ["2:0", "2:1", "1:2", "0:2"].map((name) => ({ name, odds: 3 })), pair = (a: string, b: string) => [{ name: a, odds: 1.4 }, { name: b, odds: 2.8 }];
    const kind = (name: string, outcomes: any[], k: string | null = null, bestOf?: 3 | 5) => classifyApprovedMarket({ name, label: name, kind: k, outcomes } as any, bestOf ? { bestOf } : {});
    expect([kind("Dokładny wynik", score), kind("Dokładny wynik", score, "42"), kind("Mecz: dokładny wynik", score, "PREMATCH"), kind("Dokładny wynik meczu", score, "Zakłady na set"), kind("Wynik w setach", score, "correct_score")]).toEqual(Array(5).fill("correct_score"));
    expect([kind("1. set - dokładny wynik", [{ name: "6:4", odds: 5 }]), kind("Dokładny wynik - 1. set", [{ name: "6 - 4", odds: 5 }], "other"), kind("Dokładny wynik", [{ name: "6:4", odds: 5 }])]).toEqual([null, null, null]);
    expect([kind("Sety - handicap", pair("1 (+1.5)", "2 (-1.5)")), kind("Handicap setowy -1.5 / +1.5", pair("Jan Nowak (-1.5)", "Adam Lis (+1.5)"), "-2572"), kind("Handicap setowy", pair("Jan Nowak (+1,5)", "Adam Lis (-1.5)"), "handicap"),
      kind("Mecz: handicap setowy (krecz=zwrot)", pair("1 (-1.5)", "2 (+1.5)"), "PREMATCH"), kind("Mecz - Handicap setowy", pair("Jan Nowak (1.5)", "Adam Lis (-1.5)"), "Zakłady na set")]).toEqual(Array(5).fill("set_handicap"));
    expect([kind("Handicap setowy", pair("Jan Nowak (+1.5)", "Adam Lis (+1.5)")), kind("Handicap setowy", pair("Jan Nowak (+2.5)", "Adam Lis (-2.5)")), kind("Handicap gemowy +1.5", pair("Jan Nowak (+1.5)", "Adam Lis (-1.5)")), kind("1. set - handicap gemowy", pair("Jan Nowak (+1.5)", "Adam Lis (-1.5)"))]).toEqual([null, null, null, null]);
    expect(kind("Handicap setowy", pair("Jan Nowak (+2.5)", "Adam Lis (-2.5)"), null, 5)).toBe("set_handicap");
  });
});
