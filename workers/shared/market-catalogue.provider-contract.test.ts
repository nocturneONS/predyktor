import { describe, expect, it } from "vitest";
import { filterApprovedMarkets } from "./market-catalogue";
import { parseMarkets as parseLvbetMarkets } from "../lvbet/normalization";
import { parseMarkets as parseSuperbetMarkets } from "../superbet/normalization";
import { parseStsMarkets } from "../sts/normalization";

describe("provider market normalization contract", () => {
  it("accepts eFortuna raw market records with a valid two-sided Total Games line", () => {
    const markets = [{
      id: "ef-market-22.5",
      name: "Total Games",
      outcomes: [
        { id: "over", name: "Over 22.5", odds: 1.85 },
        { id: "under", name: "Under 22.5", odds: 2.15 },
      ],
    }];
    const approved = filterApprovedMarkets(markets);
    expect(approved).toHaveLength(1);
    expect((approved[0] as any).specifiers).toEqual({ line: "22.5" });
  });

  it("accepts LVBet normalized selections and preserves its line specifier", () => {
    const markets = parseLvbetMarkets([{
      market_id: "lv-market-22.5",
      markets_class_id: "total-games",
      name: "Total Games",
      line: "22.5",
      selections: [
        { selection_id: "over", name: "Over", rate: { decimal: "1.85" } },
        { selection_id: "under", name: "Under", rate: { decimal: "2.15" } },
      ],
    }], "bc:fixture-123");
    const approved = filterApprovedMarkets(markets);
    expect(approved).toHaveLength(1);
    expect((approved[0] as any).specifiers.line).toBe("22.5");
  });

  it("accepts Superbet odds grouped by market-line UUID", () => {
    const markets = parseSuperbetMarkets({
      markets: [{
        id: "total-games",
        name: "Total Games",
        odds: [
          { uuid: "over", price: 1.85, status: 1, display: true, metadata: { info: "Over 22.5", market_line_uuid: "line-22.5", special_bet_value: "22.5" } },
          { uuid: "under", price: 2.15, status: 1, display: true, metadata: { info: "Under 22.5", market_line_uuid: "line-22.5", special_bet_value: "22.5" } },
        ],
      }],
    }, "12345");
    expect(filterApprovedMarkets(markets)).toHaveLength(1);
  });

  it("accepts STS nested line markets and keeps the source line", () => {
    const frame = {
      B: {
        S: {
          "3": {
            m: { "777": { n: "Total Games" } },
            C: {
              "2": {
                T: {
                  "1730": {
                    FX: {
                      f3864378: {
                        H: { n: "Player A" },
                        A: { n: "Player B" },
                        t: "2027-01-18T01:00:00Z",
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      P: {
        p1: {
          f: "f3864378",
          m: {
            "777": {
              l: {
                "line-22.5": {
                  n: "Total Games 22.5",
                  F: "22.5",
                  o: {
                    "1": { n: "Over 22.5", O: 1.85 },
                    "2": { n: "Under 22.5", O: 2.15 },
                  },
                },
              },
            },
          },
        },
      },
    };
    const markets = parseStsMarkets(frame, "f3864378");
    expect(filterApprovedMarkets(markets)).toHaveLength(1);
    expect(markets[0].specifiers.line_label).toBe("22.5");
  });



  it("accepts eFortuna normalized Total Games using longName outcome labels and source line fields", () => {
    const markets = [{
      id: "ufo:mrkt:total-games",
      name: "Total Games",
      marketTypeName: "Total",
      line: "22.5",
      outcomes: [
        { id: "over", longName: "Over 22.5", odds: 1.85 },
        { id: "under", longName: "Under 22.5", odds: 2.15 },
      ],
    }];
    const approved = filterApprovedMarkets(markets);
    expect(approved).toHaveLength(1);
    expect((approved[0] as any).specifiers).toEqual({ line: "22.5" });
  });

  it("accepts BETFAN mapped Total Games and excludes single-set exact-score markets", () => {
    const game = {
      gameId: 123,
      gameName: "Total Games",
      gameType: 1,
      argument: "22.5",
      outcomes: [
        { outcomeId: 1, outcomeName: "Over 22.5", outcomeOdds: 1.85 },
        { outcomeId: 2, outcomeName: "Under 22.5", outcomeOdds: 2.15 },
      ],
    };
    const mapped = [{
      source: game,
      name: game.gameName,
      marketTypeName: String(game.gameType),
      specifiers: { line: game.argument },
      outcomes: game.outcomes.map((outcome) => ({ name: outcome.outcomeName, odds: outcome.outcomeOdds })),
    }];
    expect(filterApprovedMarkets(mapped)).toHaveLength(1);
    expect(filterApprovedMarkets([{ name: "Dokładny wynik", kind: "other", outcomes: [{ name: "6:4" }] }])).toHaveLength(0);
  });

  it("accepts Betclic's normalized Total Games line and correct-score taxonomy", () => {
    const markets = [
      {
        id: "bc-total-22.5", marketTypeId: "total_games", name: "Łączna liczba gemów", kind: "total",
        specifiers: { line: "22.5" },
        outcomes: [
          { id: "over", name: "Powyżej 22.5", odds: 1.85 },
          { id: "under", name: "Poniżej 22.5", odds: 2.15 },
        ],
      },
      {
        id: "bc-correct-score", marketTypeId: "exact_set_score", name: "Wynik w setach", kind: "correct_score",
        specifiers: {}, outcomes: [{ id: "2-0", name: "2:0", odds: 3.2 }],
      },
    ];
    expect(filterApprovedMarkets(markets).map((market) => market.id)).toEqual(["bc-total-22.5", "bc-correct-score"]);
  });
});
