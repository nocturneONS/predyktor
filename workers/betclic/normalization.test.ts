import { describe, expect, it } from "vitest";
import { encodeFieldString, encodeFieldVarint, encodeVarint } from "./protobuf";
import { filterPrematch, normalizeBetclicMarkets, parseMatchesResponse, parseMatchMessage, inferCompetitionCategory, isAllowedTour } from "./normalization";

function fieldBytes(field: number, data: Uint8Array): Uint8Array {
  return new Uint8Array([...encodeVarint((field << 3) | 2), ...encodeVarint(data.length), ...data]);
}

describe("Betclic response normalization", () => {
  it("parses a two-player match and competition", () => {
    const competition = new Uint8Array([
      ...encodeFieldVarint(1, 123),
      ...encodeFieldString(2, "ATP Example"),
    ]);
    const match = new Uint8Array([
      ...encodeFieldVarint(1, 987654321),
      ...encodeFieldString(2, "Player One - Player Two"),
      ...encodeFieldString(3, "2027-01-02T12:00:00Z"),
      ...fieldBytes(8, competition),
    ]);
    const parsed = parseMatchMessage(match);
    expect(parsed?.id).toBe("987654321");
    expect(parsed?.home).toBe("Player One");
    expect(parsed?.away).toBe("Player Two");
    expect(parsed?.competitionName).toBe("ATP Example");
  });

  it("does not interpret protobuf field 6 as match LIVE status", () => {
    const match = new Uint8Array([
      ...encodeFieldVarint(1, 987654322),
      ...encodeFieldString(2, "Player One - Player Two"),
      ...encodeFieldString(3, "2027-01-02T12:00:00Z"),
      ...encodeFieldVarint(6, 1),
    ]);
    const parsed = parseMatchMessage(match);
    expect(parsed?.isLive).toBe(false);
    expect(parsed?.liveStream).toBe(true);
    expect(parsed?.raw.live_stream).toBe(true);
  });

  it("parses the match-list wrapper layout", () => {
    const match = new Uint8Array([
      ...encodeFieldVarint(1, 123456),
      ...encodeFieldString(2, "A - B"),
      ...encodeFieldString(3, "2027-01-02T12:00:00Z"),
    ]);
    const wrapper = fieldBytes(3, match);
    const root = fieldBytes(1, wrapper);
    const frames = [{ flags: 0, data: root }];
    const parsed = parseMatchesResponse(frames);
    expect(parsed.matches).toHaveLength(1);
    expect(parsed.matches[0].id).toBe("123456");
  });

  it("splits totals into line-specific markets and merges duplicate categories", () => {
    const makeMarket = (id: string, code: string) => ({
      id,
      marketTypeId: "total_games",
      name: "Łączna liczba gemów",
      label: "Łączna liczba gemów",
      kind: "total",
      specifiers: { requested_market_code: code },
      outcomes: [
        { id: "powyzej-18-5", name: "Powyżej 18,5", odds: 1.8, status: "active", raw: {} },
        { id: "ponizej-18-5", name: "Poniżej 18,5", odds: 2.0, status: "active", raw: {} },
        { id: "powyzej-19-5", name: "Powyżej 19,5", odds: 1.9, status: "active", raw: {} },
        { id: "ponizej-19-5", name: "Poniżej 19,5", odds: 1.9, status: "active", raw: {} },
      ],
      raw: {},
    });
    const markets = normalizeBetclicMarkets([
      { marketCode: "default", markets: [makeMarket("default:0", "default")] },
      { marketCode: "ca_ten_gms", markets: [makeMarket("ca_ten_gms:0", "ca_ten_gms")] },
    ]);
    expect(markets).toHaveLength(2);
    expect(markets.map(market => market.specifiers.line)).toEqual(["18.5", "19.5"]);
    expect(markets[0].marketTypeId).toBe("total_games");
    expect(markets[0].outcomes).toHaveLength(2);
    expect(markets[0].specifiers.requested_market_codes).toEqual(["default", "ca_ten_gms"]);
  });

  it("splits handicap outcomes by absolute line", () => {
    const markets = normalizeBetclicMarkets([{
      marketCode: "ca_ten_gms",
      markets: [{
        id: "source:handicap",
        marketTypeId: "games_handicap",
        name: "Handicap w gemach",
        label: "Handicap w gemach",
        kind: "handicap",
        specifiers: { requested_market_code: "ca_ten_gms" },
        outcomes: [
          { id: "thomas-faurel-4-5", name: "Thomas Faurel (-4,5)", odds: 2.1, status: "active", raw: {} },
          { id: "geoffrey-blancaneaux-4-5", name: "Geoffrey Blancaneaux (+4.5)", odds: 1.7, status: "active", raw: {} },
        ],
        raw: {},
      }],
    }]);
    expect(markets).toHaveLength(1);
    expect(markets[0].specifiers.line).toBe("4.5");
    expect(markets[0].outcomes).toHaveLength(2);
  });

  it("preserves player-specific signed set handicaps while grouping by absolute line", () => {
    const markets = normalizeBetclicMarkets([{
      marketCode: "ca_ten_rslt",
      markets: [{
        id: "source:set-handicap",
        marketTypeId: "sets_handicap",
        name: "Handicap setowy",
        label: "Handicap setowy",
        kind: "handicap",
        specifiers: { requested_market_code: "ca_ten_rslt" },
        outcomes: [
          { id: "player-a-plus", name: "Adhithya Ganesan (+1,5)", odds: 1.67, status: "active", raw: {} },
          { id: "player-b-minus", name: "Alan Magadan (-1.5)", odds: 1.93, status: "active", raw: {} },
        ],
        raw: {},
      }],
    }]);
    expect(markets).toHaveLength(1);
    expect(markets[0].marketTypeId).toBe("sets_handicap");
    expect(markets[0].specifiers.line).toBe("1.5");
    expect(markets[0].outcomes.map(outcome => outcome.name)).toEqual([
      "Adhithya Ganesan (+1,5)", "Alan Magadan (-1.5)",
    ]);
  });

  it("rejects future offers beyond the seven-day horizon by default", () => {
    const now = Date.parse("2027-01-01T00:00:00Z");
    const future = { id: "far-future", name: "A - B", startDatetime: "2029-01-20T12:00:00Z", isLive: false, liveStream: null, competitionId: null, competitionName: "ATP Example", home: "A", away: "B", participants: ["A", "B"], raw: {} };
    expect(filterPrematch([future], now).map(match => match.id)).toEqual([]);
  });

  it("allows only ATP, WTA, WTA 125 and Challenger competition labels", () => {
    const fixture = (competitionName: string) => ({ id: competitionName, name: "A - B", startDatetime: "2027-01-02T12:00:00Z", isLive: false, liveStream: null, competitionId: null, competitionName, home: "A", away: "B", participants: ["A", "B"], raw: {} });
    expect(["ATP Example", "WTA Example", "WTA 125 Example", "Nonthaburi Challenger"].map(name => inferCompetitionCategory(name))).toEqual(["ATP", "WTA", "WTA_125", "CHALLENGER"]);
    expect(inferCompetitionCategory("ATP 125 Example")).toBe("ATP");
    expect(inferCompetitionCategory("WTA 125X Example")).toBe("WTA_125");
    expect(isAllowedTour(fixture("World Team Tennis"))).toBe(false);
    expect(isAllowedTour(fixture("ITF M15 Example"))).toBe(false);
    expect(isAllowedTour(fixture("WTA Exhibition"))).toBe(false);
    expect(isAllowedTour(fixture("ATP Legends Showmatch"))).toBe(false);
  });

  it("accepts Grand Slams and ATP/WTA Finals even without tour prefixes", () => {
    const fixture = (competitionName: string) => ({ id: competitionName, name: "A - B", startDatetime: "2027-01-02T12:00:00Z", isLive: false, liveStream: null, competitionId: null, competitionName, home: "A", away: "B", participants: ["A", "B"], raw: {} });
    for (const name of ["Australian Open", "Roland Garros", "French Open", "Wimbledon", "US Open", "ATP Finals", "WTA Finals"]) {
      expect(isAllowedTour(fixture(name)), name).toBe(true);
    }
    expect(isAllowedTour(fixture("ATP Legends Showmatch"))).toBe(false);
    expect(isAllowedTour(fixture("ITF M15 Example"))).toBe(false);
  });

  it("filters by exact scheduled start time and horizon, independent of field 6", () => {
    const now = Date.parse("2027-01-01T00:00:00Z");
    const base = {
      id: "1", name: "A - B", isLive: false, liveStream: null, competitionId: null, competitionName: null,
      home: "A", away: "B", participants: ["A", "B"], raw: {},
    };
    const filtered = filterPrematch([
      { ...base, startDatetime: "2027-01-01T01:00:00Z" },
      { ...base, id: "2", startDatetime: "2027-01-03T01:00:00Z" },
      { ...base, id: "3", startDatetime: "2027-01-01T00:00:00Z", isLive: true },
      { ...base, id: "4", startDatetime: "2026-12-31T23:59:00Z" },
    ], now, 48);
    expect(filtered.map(match => match.id)).toEqual(["1"]);
  });
});
