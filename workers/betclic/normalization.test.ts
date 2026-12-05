import { describe, expect, it } from "vitest";
import { encodeFieldString, encodeFieldVarint, encodeVarint } from "./protobuf";
import { classifyMatchTiming, filterPrematch, normalizeBetclicMarkets, parseMatchesResponse, parseMatchMessage } from "./normalization";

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
      ...encodeFieldVarint(6, 1),
      ...fieldBytes(8, competition),
    ]);
    const parsed = parseMatchMessage(match);
    expect(parsed?.id).toBe("987654321");
    expect(parsed?.home).toBe("Player One");
    expect(parsed?.away).toBe("Player Two");
    expect(parsed?.competitionName).toBe("ATP Example");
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

  it("classifies timing independently from Betclic's live-stream flag", () => {
    const kickoff = Date.parse("2027-01-01T12:00:00Z");
    expect(classifyMatchTiming("2027-01-01T12:00:00Z", kickoff - 16 * 60_000)).toBe("upcoming");
    expect(classifyMatchTiming("2027-01-01T12:00:00Z", kickoff - 14 * 60_000)).toBe("in_play");
    expect(classifyMatchTiming("2027-01-01T12:00:00Z", kickoff + 2 * 60 * 60_000)).toBe("in_play");
    expect(classifyMatchTiming("2027-01-01T12:00:00Z", kickoff + 3 * 60 * 60_000)).toBe("past");
    expect(classifyMatchTiming("not-a-date", kickoff)).toBe("unknown");
  });

  it("filters non-upcoming, unknown and out-of-horizon matches", () => {
    const now = Date.parse("2027-01-01T00:00:00Z");
    const base = {
      id: "1", name: "A - B", isLive: false, liveStream: null, competitionId: null, competitionName: null,
      home: "A", away: "B", participants: ["A", "B"], raw: {},
    };
    const filtered = filterPrematch([
      { ...base, startDatetime: "2027-01-01T01:00:00Z" },
      { ...base, id: "2", startDatetime: "2027-01-03T01:00:00Z" },
      { ...base, id: "3", startDatetime: "2027-01-01T00:10:00Z", isLive: true },
      { ...base, id: "4", startDatetime: "2026-12-31T23:59:00Z" },
      { ...base, id: "5", startDatetime: "not-a-date", isLive: null },
    ], now, 48);
    expect(filtered.map(match => match.id)).toEqual(["1"]);
  });
});
