import { describe, expect, it } from "vitest";
import {
  normalizeFixture,
  parseCategories,
  parseDetailedEvent,
  parseEventList,
  parseMarkets,
} from "./normalization";

const categoryPayload = {
  code: 200,
  data: [
    { categoryId: 5, categoryName: "Tenis", level: 1, parentCategory: 0, sportId: 5 },
    { categoryId: 186, categoryName: "ATP", level: 2, parentCategory: 5, sportId: 5 },
    { categoryId: 153, categoryName: "WTA", level: 2, parentCategory: 5, sportId: 5 },
    { categoryId: 173, categoryName: "Challenger", level: 2, parentCategory: 5, sportId: 5 },
    { categoryId: 1961, categoryName: "WTA 125k", level: 2, parentCategory: 5, sportId: 5 },
    { categoryId: 22242, categoryName: "Włochy", level: 2, parentCategory: 5, sportId: 5 },
    { categoryId: 191487, categoryName: "UTR Mężczyźni", level: 2, parentCategory: 5, sportId: 5 },
    { categoryId: 20, categoryName: "Tenis stołowy", level: 1, parentCategory: 0, sportId: 20 },
  ],
};

const future = Date.now() + 60 * 60 * 1000;
const event = {
  eventId: 58720494,
  eventName: "Gonzalo Villanueva - Paulo Andre Saraiva Dos Santos",
  eventStart: future,
  category1Id: 5,
  category1Name: "Tenis",
  category2Id: 173,
  category2Name: "Challenger",
  category3Id: 99674,
  category3Name: "Temuco, singiel",
  gamesCount: 27,
  participants: [
    { localId: 2871, remoteId: 85877, name: "Gonzalo Villanueva" },
    { localId: 2872, remoteId: 85878, name: "Paulo Andre Saraiva Dos Santos" },
  ],
  eventGames: [
    {
      gameId: 671006099,
      gameName: "Zwycięzca",
      gameType: 6,
      argument: null,
      combinationType: 1,
      marketTypes: [1],
      gameLayout: 2,
      eventLayout: 5,
      outcomes: [
        { outcomeId: 572758037, outcomeName: "Gonzalo Villanueva", outcomeOdds: 1.41, status: 100 },
        { outcomeId: 572758038, outcomeName: "Paulo Andre Saraiva Dos Santos", outcomeOdds: 2.8, status: 100 },
      ],
    },
    {
      gameId: 671006100,
      gameName: "Handicap gemowy (-2.5)",
      gameType: -2560,
      argument: -2.5,
      combinationType: 1,
      marketTypes: [17],
      gameLayout: 2,
      eventLayout: 7,
      outcomes: [
        { outcomeId: 572758039, outcomeName: "Player A -2.5", outcomeOdds: 1.91, status: 100 },
        { outcomeId: 572758040, outcomeName: "Player B +2.5", outcomeOdds: 1.91, status: 0 },
      ],
    },
  ],
};

describe("iForBet prematch normalization", () => {
  it("discovers only ATP, WTA, Challenger and WTA 125 categories below tennis", () => {
    expect(parseCategories(categoryPayload)).toEqual([
      { id: "186", name: "ATP", normalizedName: "atp" },
      { id: "153", name: "WTA", normalizedName: "wta" },
      { id: "173", name: "Challenger", normalizedName: "challenger" },
      { id: "1961", name: "WTA 125k", normalizedName: "wta 125" },
    ]);
  });

  it("parses category event lists and normalizes a future singles fixture", () => {
    const rows = parseEventList({ code: 200, data: [event] });
    expect(rows).toHaveLength(1);
    const fixture = normalizeFixture(event, Date.now(), 48 * 60 * 60 * 1000);
    expect(fixture?.id).toBe("58720494");
    expect(fixture?.home).toBe("Gonzalo Villanueva");
    expect(fixture?.away).toBe("Paulo Andre Saraiva Dos Santos");
    expect(fixture?.categoryName).toBe("challenger");
    expect(fixture?.tournamentName).toBe("Temuco");
  });

  it("rejects started matches, ITF, UTR, doubles and outright events", () => {
    expect(normalizeFixture({ ...event, eventStart: Date.now() - 1 })).toBeNull();
    expect(normalizeFixture({ ...event, category2Name: "Włochy", category2Id: 22242 })).toBeNull();
    expect(normalizeFixture({ ...event, category2Name: "UTR Mężczyźni", category2Id: 191487 })).toBeNull();
    expect(normalizeFixture({ ...event, category3Name: "Temuco, debel" })).toBeNull();
    expect(normalizeFixture({ ...event, participants: [] })).toBeNull();
    expect(normalizeFixture({ ...event, category3Name: "Klasyfikacja końcowa", participants: [] })).toBeNull();
  });

  it("uses gameId and outcomeId as stable provider identities and nulls suspended prices", () => {
    const markets = parseMarkets(event);
    expect(markets).toHaveLength(2);
    expect(markets[0].id).toBe("671006099");
    expect(markets[0].marketTypeId).toBe("6");
    expect(markets[0].outcomes[0].id).toBe("572758037");
    expect(markets[0].outcomes[0].odds).toBe(1.41);
    expect(markets[1].outcomes[1].odds).toBeNull();
  });

  it("validates the event detail envelope and requested event id", () => {
    expect(parseDetailedEvent({ code: 200, data: event }, "58720494").eventId).toBe(58720494);
    expect(() => parseDetailedEvent({ code: 200, data: event }, "123")).toThrow();
  });
});
