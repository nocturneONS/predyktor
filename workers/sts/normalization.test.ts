import { describe, expect, it } from "vitest";
import { classifyStsEvent, normalizeStsFixture, parseStsIndexFrame, parseStsMarkets, STS_ALLOWED_TENNIS_CATEGORIES } from "./normalization";

describe("STS tennis normalization", () => {
  it("allows only ATP, WTA, Challenger and WTA 125", () => {
    expect(Object.keys(STS_ALLOWED_TENNIS_CATEGORIES)).toEqual(["2", "5", "70", "868"]);
    for (const id of ["210", "782", "2490", "2491", "77"]) expect(classifyStsEvent(3, id)).toBe("unsupported");
  });
  it("classifies outright separately from matches", () => {
    expect(classifyStsEvent(3, 2, ["259"])).toBe("match");
    expect(classifyStsEvent(3, 2, ["1240"])).toBe("outright");
    expect(classifyStsEvent(1, 2, ["259"])).toBe("unsupported");
  });
  it("extracts allowed tennis fixtures from the index hierarchy", () => {
    const rows = parseStsIndexFrame({ B: { S: { "3": { C: { "2": { T: { "1730": { n: "Australian Open", FX: { f3466263: { H: { n: "Player A" }, A: { n: "Player B" }, t: "2027-01-18T01:00:00Z" } } } } } } } } } });
    expect(rows).toHaveLength(1);
    expect(rows[0].categoryId).toBe("2");
  });
  it("normalizes ATP/WTA/Challenger singles with a bounded horizon", () => {
    const fixture = normalizeStsFixture({ sportId: 3, categoryId: 70, tournamentId: 12, eventId: "f3864378", event: { H: { n: "Player A" }, A: { n: "Player B" }, t: "2027-01-18T01:00:00Z" }, now: Date.parse("2027-01-17T00:00:00Z") });
    expect(fixture?.categoryName).toBe("CHALLENGER");
    expect(normalizeStsFixture({ sportId: 3, categoryId: 77, tournamentId: 1, eventId: "f3864378", event: {}, now: 0 })).toBeNull();
  });
  it("joins prices by market and outcome ids and excludes outright market", () => {
    const markets = parseStsMarkets({ m: { "259": { n: "Zwycięzca meczu" }, "1240": { n: "Zwycięzca turnieju" } }, P: { p1: { f: "f3864378", m: "259", l: "0", o: "1", O: 1.8, on: "Player A" }, p2: { f: "f3864378", m: "259", l: "0", o: "2", O: 2.1, on: "Player B" }, p3: { f: "f3864378", m: "1240", l: "0", o: "3", O: 12 } } }, "f3864378");
    expect(markets).toHaveLength(1);
    expect(markets[0].outcomes.map(x => x.odds)).toEqual([1.8, 2.1]);
  });
});
