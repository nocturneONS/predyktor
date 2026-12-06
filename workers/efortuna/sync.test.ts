import { describe, expect, it } from "vitest";
import { normalizeName, numericOdds, startDate } from "./sync";
import { isFuturePrematchFixture, isSinglesFixture, paginateTournamentPage } from "./index";

describe("eFortuna sync normalization", () => {
  it("normalizes accented player names consistently", () => {
    expect(normalizeName("Jiří Lehečka")).toBe("jiri lehecka");
    expect(normalizeName("  C. Gauff ")).toBe("c gauff");
  });

  it("keeps missing and invalid odds distinct from zero", () => {
    expect(numericOdds("1.875")).toBe(1.875);
    expect(numericOdds(null)).toBeNull();
    expect(numericOdds("suspended")).toBeNull();
  });

  it("converts provider epoch milliseconds to a date", () => {
    expect(startDate(1796299200000).toISOString()).toBe("2026-12-03T12:00:00.000Z");
  });

  it("rejects invalid fixture timestamps", () => {
    expect(() => startDate("not-a-date")).toThrow("invalid startDatetime");
  });
});


describe("eFortuna provider payload normalization", () => {
  it("normalizes provider slugs as aliases", () => {
    expect(normalizeName("coco-gauff")).toBe("coco gauff");
  });
});

describe("eFortuna singles fixture eligibility", () => {
  it("accepts exactly two singles participants", () => {
    expect(isSinglesFixture({ name: "Player A - Player B", participants: ["Player A", "Player B"] })).toBe(true);
  });

  it("rejects doubles encoded in fixture or participant names", () => {
    expect(isSinglesFixture({ name: "A / B - C / D", participants: ["A / B", "C / D"] })).toBe(false);
    expect(isSinglesFixture({ name: "Player A - Player B", participants: [{ participantName: "A / B" }, { participantName: "Player B" }] })).toBe(false);
  });
});


describe("eFortuna prematch start-time eligibility", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  it("accepts only future fixtures within seven days", () => {
    expect(isFuturePrematchFixture({ startDatetime: "2026-12-06T12:00:00Z" }, now)).toBe(true);
    expect(isFuturePrematchFixture({ startDatetime: "2026-12-12T12:00:00Z" }, now)).toBe(true);
    expect(isFuturePrematchFixture({ startDatetime: "2026-12-13T12:00:01Z" }, now)).toBe(false);
    expect(isFuturePrematchFixture({ startDatetime: "2026-12-05T11:59:59Z" }, now)).toBe(false);
    expect(isFuturePrematchFixture({ startDatetime: "invalid" }, now)).toBe(false);
    expect(isFuturePrematchFixture({}, now)).toBe(false);
  });
});

describe("eFortuna tournament discovery pagination", () => {
  it("returns consecutive pages without overlap", () => {
    const items = ["a", "b", "c", "d", "e"];
    const first = paginateTournamentPage(items, 0, 2);
    const second = paginateTournamentPage(items, first.nextOffset ?? 0, 2);
    const third = paginateTournamentPage(items, second.nextOffset ?? 0, 2);
    expect(first.items).toEqual(["a", "b"]);
    expect(first.hasMore).toBe(true);
    expect(second.items).toEqual(["c", "d"]);
    expect(second.hasMore).toBe(true);
    expect(third.items).toEqual(["e"]);
    expect(third.hasMore).toBe(false);
    expect(third.nextOffset).toBeNull();
  });

  it("caps page size to stay below the Worker subrequest ceiling", () => {
    const page = paginateTournamentPage(Array.from({ length: 40 }, (_, i) => i), 0, 100);
    expect(page.items).toHaveLength(12);
    expect(page.limit).toBe(12);
    expect(page.hasMore).toBe(true);
  });
});
