import { describe, expect, it } from "vitest";
import {
  collectGroupIds,
  isUpcomingFixture,
  isAllowedLvbetCompetition,
  matchRejectionReasons,
  normalizeMatch,
  parseMarkets,
  parseMatches,
  parseSportsGroups,
} from "./normalization";

const match = {
  match_id: "bc:31782616",
  teams_reversed: false,
  date: "2026-12-04T19:00:00+00:00",
  home: ["Weronika Falkowska"],
  away: ["Teodora Kostovic"],
  sports_groups_ids: [4, 28582, 71054],
  state: { is_pre: true, status: "open", is_live: false, markets_count: 38 },
};

describe("LVBet response normalization", () => {
  it("normalizes an open prematch singles event", () => {
    const fixture = normalizeMatch(match);
    expect(fixture).not.toBeNull();
    expect(fixture).toMatchObject({
      id: "bc:31782616",
      home: "Weronika Falkowska",
      away: "Teodora Kostovic",
      participants: ["Weronika Falkowska", "Teodora Kostovic"],
      categoryId: "28582",
      tournamentId: "71054",
    });
    expect(fixture?.startDatetime).toBe("2026-12-04T19:00:00.000Z");
  });

  it("keeps an otherwise eligible match when the source reports no markets", () => {
    const noMarkets = { ...match, state: { ...match.state, markets_count: 0 } };
    expect(normalizeMatch(noMarkets)).not.toBeNull();
    expect(matchRejectionReasons(noMarkets, Date.parse("2026-12-04T18:00:00Z"), 168 * 60 * 60 * 1000))
      .not.toContain("without_markets");
  });

  it("rejects doubles, live, closed and malformed matches", () => {
    expect(normalizeMatch({ ...match, home: ["Player A / Player B"] })).toBeNull();
    expect(normalizeMatch({ ...match, state: { ...match.state, is_live: true } })).toBeNull();
    expect(normalizeMatch({ ...match, state: { ...match.state, status: "closed" } })).toBeNull();
    expect(normalizeMatch({ ...match, match_id: "invalid" })).toBeNull();
    expect(normalizeMatch({ ...match, away: ["Weronika Falkowska"] })).toBeNull();
  });

  it("reports precise reasons for rejected fixtures without changing normalization", () => {
    const reasons = matchRejectionReasons({
      ...match,
      match_id: "bad-id",
      home: ["Player A / Player B"],
      state: { is_pre: false, is_live: true, status: "closed", markets_count: 0 },
    }, Date.parse("2026-12-04T18:00:00Z"), 48 * 60 * 60 * 1000);
    expect(reasons).toContain("invalid_match_id");
    expect(reasons).toContain("invalid_or_doubles_participant");
    expect(reasons).toContain("not_prematch");
    expect(reasons).toContain("live");
    expect(reasons).toContain("status_not_open");
  });

  it("allows only ATP, WTA, WTA 125 and Challenger groups", () => {
    expect(isAllowedLvbetCompetition("Challenger", "Nonthaburi")).toBe(true);
    expect(isAllowedLvbetCompetition("Grecja", "ATP Challenger Hersonissos - korty twarde")).toBe(true);
    expect(isAllowedLvbetCompetition("Ekwador", "WTA Quito - korty ziemne")).toBe(true);
    expect(isAllowedLvbetCompetition("WTA 125", "Quito")).toBe(true);
    expect(isAllowedLvbetCompetition("ITF", "Barueri")).toBe(false);
    expect(isAllowedLvbetCompetition("UTR", "UTR Pro Tennis Series")).toBe(false);
    expect(isAllowedLvbetCompetition("ATP", "ATP Futures M15")).toBe(false);
    expect(isAllowedLvbetCompetition("WTA", "WTA Exhibition")).toBe(false);
    expect(isAllowedLvbetCompetition("Grecja", "Hersonissos")).toBe(false);
  });

  it("filters fixtures by a future horizon", () => {
    const fixture = normalizeMatch(match)!;
    const now = Date.parse("2026-12-04T18:00:00Z");
    expect(isUpcomingFixture(fixture, now, 2 * 60 * 60 * 1000)).toBe(true);
    expect(isUpcomingFixture(fixture, now, 30 * 60 * 1000)).toBe(false);
  });

  it("rejects fixtures starting more than seven days ahead", () => {
    const future = { ...normalizeMatch({ ...match, date: "2026-12-14T19:00:00Z" })! };
    expect(isUpcomingFixture(future, Date.parse("2026-12-04T18:00:00Z"), 168 * 60 * 60 * 1000)).toBe(false);
  });

  it("accepts both array and competition-view match envelopes", () => {
    expect(parseMatches([match])).toHaveLength(1);
    expect(parseMatches({ matches: [match], primary_column_markets: [] })).toHaveLength(1);
    expect(() => parseMatches({ data: [] })).toThrow(/unexpected shape/i);
  });

  it("normalizes market IDs, class IDs, lines, selections and decimal odds", () => {
    const markets = parseMarkets([{
      market_id: "bc:2594390035",
      match_id: "bc:31782616",
      line: 0,
      markets_class_id: 4162,
      name: "Zwycięzca meczu",
      label: "match winner",
      state: { status: "open" },
      markets_group: { name: "Rynki główne", markets_group_id: 171, sports_group_id: 4 },
      selections: [{
        name: "Weronika Falkowska",
        rate: { decimal: 3.3 },
        status: "open",
        selection_id: "bc:7610863106",
      }],
    }], "bc:31782616");
    expect(markets).toHaveLength(1);
    expect(markets[0]).toMatchObject({
      id: "bc:2594390035",
      marketTypeId: "4162",
      name: "Zwycięzca meczu",
      label: "match winner",
      kind: "Rynki główne",
      specifiers: { line: 0, markets_group_id: 171, sports_group_id: 4 },
    });
    expect(markets[0].outcomes[0]).toMatchObject({
      id: "bc:7610863106",
      name: "Weronika Falkowska",
      odds: 3.3,
      status: "open",
    });
  });

  it("maps group names and de-duplicates group IDs", () => {
    const fixture = normalizeMatch(match)!;
    expect(collectGroupIds([fixture, fixture])).toEqual(["4", "28582", "71054"]);
    expect(parseSportsGroups([
      { sports_group_id: 71054, name: "WTA Angers - korty twarde" },
    ]).get("71054")).toBe("WTA Angers - korty twarde");
  });
});
