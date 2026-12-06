import { describe, expect, it } from "vitest";
import { normalizeName, numericOdds, startDate } from "./sync";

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
