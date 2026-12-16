import { describe, expect, it } from "vitest";
import {
  classifyStsEvent, normalizeStsFixture, parseStsIndexFrame, parseStsMarkets,
  STS_ALLOWED_TENNIS_CATEGORIES, nameLookupCandidates,
} from "./normalization";

describe("STS tennis normalization", () => {
  it("looks up STS names in source order and canonical reversed order", () => {
    expect(nameLookupCandidates("Peniston Ryan")).toEqual(["peniston ryan", "ryan peniston"]);
    expect(nameLookupCandidates("Xilas Ioannis")).toEqual(["xilas ioannis", "ioannis xilas"]);
    expect(nameLookupCandidates("single")).toEqual(["single"]);
    expect(nameLookupCandidates("Talan Lopatic Luka")).toEqual(["talan lopatic luka", "lopatic luka talan", "luka talan lopatic"]);
  });

  it("allows only ATP, WTA, Challenger and WTA 125", () => {
    expect(Object.keys(STS_ALLOWED_TENNIS_CATEGORIES)).toEqual(["2", "5", "70", "868"]);
    for (const id of ["210", "782", "2490", "2491", "77"]) {
      expect(classifyStsEvent(3, id)).toBe("unsupported");
    }
  });

  it("classifies outright separately from matches", () => {
    expect(classifyStsEvent(3, 2, ["259"])).toBe("match");
    expect(classifyStsEvent(3, 2, ["1240"])).toBe("outright");
    expect(classifyStsEvent(1, 2, ["259"])).toBe("unsupported");
  });

  it("extracts allowed tennis fixtures from the index hierarchy", () => {
    const rows = parseStsIndexFrame({
      B: { S: { "3": { C: { "2": { T: { "1730": {
        n: "Australian Open",
        FX: { f3466263: { H: { n: "Player A" }, A: { n: "Player B" }, t: "2027-01-18T01:00:00Z" } },
      } } } } } } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].categoryId).toBe("2");
  });

  it("decodes exact-score outcome IDs from the STS market definition", () => {
    const frame = {
      B: { S: { "3": { m: {
        "285": {
          D: 9,
          U: { Sety: {} },
          n: "Dokładny wynik",
          o: {
            "1157": { D: 1, n: "2:0" },
            "1158": { D: 2, n: "2:1" },
            "1159": { D: 3, n: "1:2" },
            "1160": { D: 4, n: "0:2" },
          },
        },
      } } } },
      P: { p1: { f: "f3864378", m: {
        "285": { l: { "1": { n: "Dokładny wynik", o: {
          "1157": { O: 1.8 }, "1158": { O: 3.2 }, "1159": { O: 5.5 }, "1160": { O: 7.0 },
        } } } },
      } } },
    };
    const market = parseStsMarkets(frame, "f3864378")[0];
    expect(market.marketTypeId).toBe("285");
    expect(market.outcomes.map(x => [x.id, x.name])).toEqual([
      ["1157", "2:0"], ["1158", "2:1"], ["1159", "1:2"], ["1160", "0:2"],
    ]);
  });

  it("normalizes ATP/WTA/Challenger singles with a bounded horizon", () => {
    const fixture = normalizeStsFixture({
      sportId: 3, categoryId: 70, tournamentId: 12, eventId: "f3864378",
      event: { H: { n: "Player A" }, A: { n: "Player B" }, t: "2027-01-18T01:00:00Z" },
      now: Date.parse("2027-01-17T00:00:00Z"),
    });
    expect(fixture?.categoryName).toBe("CHALLENGER");
    expect(normalizeStsFixture({
      sportId: 3, categoryId: 2, tournamentId: 12, eventId: "f3864379",
      tournament: { n: "ATP Futures M15" },
      event: { H: { n: "Player A" }, A: { n: "Player B" }, t: "2027-01-18T01:00:00Z" },
      now: Date.parse("2027-01-17T00:00:00Z"),
    })).toBeNull();
    expect(normalizeStsFixture({
      sportId: 3, categoryId: 70, tournamentId: 12, eventId: "f3864378",
      event: { H: { n: "Player A" }, A: { n: "Player B" }, t: "2027-01-17T11:59:00Z" },
      now: Date.parse("2027-01-17T12:00:00Z"),
    })).toBeNull();

    expect(normalizeStsFixture({
      sportId: 3, categoryId: 77, tournamentId: 1, eventId: "f3864378", event: {}, now: 0,
    })).toBeNull();
  });

  it("rejects future offers beyond the seven-day horizon", () => {
    const fixture = normalizeStsFixture({
      sportId: 3, categoryId: 70, tournamentId: 12, eventId: "f3864378",
      event: { H: { n: "Player A" }, A: { n: "Player B" }, t: "2028-01-28T01:00:00Z" },
      now: Date.parse("2027-01-17T00:00:00Z"),
    });
    expect(fixture).toBeNull();
  });

  it("parses the actual nested STS detail shape and excludes outright market 1240", () => {
    const frame = {
      B: {
        S: {
          "3": {
            m: {
              "259": { n: "Zwycięzca meczu" },
              "1240": { n: "Zwycięzca turnieju" },
            },
            C: {
              "2": {
                T: {
                  "1730": {
                    n: "Australian Open",
                    FX: { f3864378: { pr: { t: "2027-01-18T10:00:00Z" } } },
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
            "259": {
              l: {
                line1: {
                  n: "Zwycięzca",
                  o: {
                    "1": { n: "Player A", O: 1.8 },
                    "2": { n: "Player B", O: 2.1 },
                  },
                },
              },
            },
            "1240": {
              l: {
                line2: {
                  o: { "1": { n: "Player A", O: 12 } },
                },
              },
            },
          },
        },
      },
    };
    const markets = parseStsMarkets(frame, "f3864378");
    expect(markets).toHaveLength(1);
    expect(markets[0].marketTypeId).toBe("259");
    expect(markets[0].outcomes.map(x => x.odds)).toEqual([1.8, 2.1]);
    expect(markets[0].outcomes.map(x => x.name)).toEqual(["Player A", "Player B"]);
    const fixtureRef = normalizeStsFixture({
      sportId: 3, categoryId: 2, tournamentId: 1730, eventId: "f3864378",
      event: { pr: { t: "2027-01-18T10:00:00Z" } },
      now: Date.parse("2027-01-17T00:00:00Z"),
      allowMissingParticipants: true,
    });
    expect(fixtureRef?.participants).toEqual([]);
  });
});
