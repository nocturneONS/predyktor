import { describe, expect, it } from "vitest";
import { encodeFieldString, encodeFieldVarint, encodeVarint } from "./protobuf";
import { filterPrematch, parseMatchesResponse, parseMatchMessage } from "./normalization";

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

  it("filters live, past and out-of-horizon matches", () => {
    const now = Date.parse("2027-01-01T00:00:00Z");
    const base = {
      id: "1", name: "A - B", isLive: false, competitionId: null, competitionName: null,
      home: "A", away: "B", participants: ["A", "B"], raw: {},
    };
    const filtered = filterPrematch([
      { ...base, startDatetime: "2027-01-01T01:00:00Z" },
      { ...base, id: "2", startDatetime: "2027-01-03T01:00:00Z" },
      { ...base, id: "3", startDatetime: "2027-01-01T01:00:00Z", isLive: true },
      { ...base, id: "4", startDatetime: "2026-12-31T23:59:00Z" },
    ], now, 48);
    expect(filtered.map(match => match.id)).toEqual(["1"]);
  });
});
