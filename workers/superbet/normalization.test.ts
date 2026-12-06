import { describe, expect, it } from "vitest";
import { isValidSyncEventRef, normalizeFixture, parseDetailedEvent, parseMarkets, parseTournamentCatalog, sortTournamentIds, wholeHourIso } from "./normalization";

const catalogPayload = {
  error: false,
  data: [
    { categoryId: 3, localNames: { "pl-PL": "ATP" }, competitions: [{ tournamentId: 100, localNames: { "pl-PL": "ATP Example" } }] },
    { categoryId: 2, localNames: { "pl-PL": "WTA" }, competitions: [{ tournamentId: 200, localNames: { "pl-PL": "WTA Example - kwalifikacje" } }] },
    { categoryId: 205, localNames: { "pl-PL": "Challenger" }, competitions: [{ tournamentId: 300, localNames: { "pl-PL": "Challenger Example" } }] },
    { categoryId: 23, localNames: { "pl-PL": "ITF World Tennis (M)" }, competitions: [{ tournamentId: 400, localNames: { "pl-PL": "ITF Example" } }] },
    { categoryId: 235, localNames: { "pl-PL": "WTA 125" }, competitions: [{ tournamentId: 500, localNames: { "pl-PL": "WTA 125 Example" } }] },
  ],
};

describe("Superbet tournament and fixture normalization", () => {
  it("sorts tournament IDs numerically for the Superbet events API", () => {
    expect(sortTournamentIds(["99491", "84330", "105322", "89648"])).toEqual(["84330", "89648", "99491", "105322"]);
  });

  it("rounds discovery bounds to whole-hour ISO timestamps", () => {
    const timestamp = Date.parse("2026-12-04T16:37:42.123Z");
    expect(wholeHourIso(timestamp, "floor")).toBe("2026-12-04T16:00:00.000Z");
    expect(wholeHourIso(timestamp, "ceil")).toBe("2026-12-04T17:00:00.000Z");
  });

  it("keeps ATP, WTA, WTA 125 and Challenger while excluding ITF", () => {
    const catalog = parseTournamentCatalog(catalogPayload);
    expect(catalog.tournaments.map((row) => row.id)).toEqual(["100", "200", "300", "500"]);
    expect(catalog.categories.size).toBe(4);
  });

  it("accepts WTA 125 category spelling variants", () => {
    const catalog = parseTournamentCatalog({ error: false, data: [
      { categoryId: 236, localNames: { "pl-PL": "WTA 125X" }, competitions: [{ tournamentId: 600, localNames: { "pl-PL": "WTA 125X Example" } }] },
      { categoryId: 237, localNames: { "pl-PL": "WTA-125-X" }, competitions: [{ tournamentId: 601, localNames: { "pl-PL": "WTA-125-X Example" } }] },
    ] });
    expect(catalog.tournaments.map((row) => row.id)).toEqual(["600", "601"]);
  });
  it("includes qualifying competitions in the selected tour categories", () => {
    const catalog = parseTournamentCatalog(catalogPayload);
    const tournamentById = new Map(catalog.tournaments.map((row) => [row.id, row]));
    const fixture = normalizeFixture({
      event_id: 12345,
      fixture: {
        sport_id: 2, category_id: 2, tournament_id: 200,
        utc_date: "2026-12-05T12:00:00Z",
        event_name: "Player One·Player Two",
      },
    }, tournamentById, Date.parse("2026-12-04T12:00:00Z"), 48 * 60 * 60 * 1000);
    expect(fixture?.tournamentName).toContain("kwalifikacje");
    expect(fixture?.categoryName).toBe("wta");
  });

  it("excludes exhibition and futures tournaments inside otherwise allowed categories", () => {
    const catalog = parseTournamentCatalog({
      error: false, data: [{ categoryId: 3, localNames: { "pl-PL": "ATP" },
        competitions: [{ tournamentId: 999, localNames: { "pl-PL": "ATP Futures M15" } }] }],
    });
    const byId = new Map(catalog.tournaments.map((row) => [row.id, row]));
    expect(normalizeFixture({ event_id: 12346, fixture: {
      sport_id: 2, category_id: 3, tournament_id: 999, utc_date: "2026-12-05T12:00:00Z",
      event_name: "Player One·Player Two",
    } }, byId, Date.parse("2026-12-04T12:00:00Z"))).toBeNull();
  });
  it("rejects offered fixtures beyond the seven-day horizon", () => {
    const catalog = parseTournamentCatalog(catalogPayload);
    const tournamentById = new Map(catalog.tournaments.map((row) => [row.id, row]));
    const fixture = normalizeFixture({ event_id: 67890, fixture: {
      sport_id: 2, category_id: 3, tournament_id: 100,
      utc_date: "2026-12-20T12:00:00Z", event_name: "Player One·Player Two",
    } }, tournamentById, Date.parse("2026-12-04T12:00:00Z"), 168 * 60 * 60 * 1000);
    expect(fixture).toBeNull();
    const justStarted = normalizeFixture({
      event_id: 67891, fixture: {
        sport_id: 2, category_id: 3, tournament_id: 100,
        utc_date: "2026-12-04T11:59:00Z", event_name: "Player One·Player Two",
      },
    }, tournamentById, Date.parse("2026-12-04T12:00:00Z"), 168 * 60 * 60 * 1000);
    expect(justStarted).toBeNull();

  });

  it("rejects ITF, doubles and events outside the prematch time horizon", () => {
    const catalog = parseTournamentCatalog(catalogPayload);
    const tournamentById = new Map(catalog.tournaments.map((row) => [row.id, row]));
    const base = {
      fixture: {
        sport_id: 2, category_id: 23, tournament_id: 400,
        utc_date: "2026-12-05T12:00:00Z", event_name: "Player One·Player Two",
      },
    };
    expect(normalizeFixture({ ...base, event_id: 1 }, tournamentById, Date.parse("2026-12-04T12:00:00Z"))).toBeNull();
    const doubles = {
      event_id: 2,
      fixture: { ...base.fixture, category_id: 3, tournament_id: 100, event_name: "Player One / Player Two·Player Three / Player Four" },
    };
    expect(normalizeFixture(doubles, tournamentById, Date.parse("2026-12-04T12:00:00Z"))).toBeNull();
    const expired = {
      event_id: 3,
      fixture: { ...base.fixture, category_id: 3, tournament_id: 100, utc_date: "2026-12-01T12:00:00Z" },
    };
    expect(normalizeFixture(expired, tournamentById, Date.parse("2026-12-04T12:00:00Z"))).toBeNull();
  });

  it("keeps a discovered event when the detail response has no markets field", () => {
    const event = parseDetailedEvent({ events: [{ event_id: "12345", fixture: { event_name: "Player One·Player Two" } }] }, "12345");
    expect(event.markets).toEqual([]);
  });

  it("uses market-line UUID in market identity and preserves suspended outcomes without a price", () => {
    const markets = parseMarkets({
      markets: [{
        id: 1003,
        name: "Set handicap",
        metadata: { tags: "v2" },
        odds: [
          { uuid: "odd-1", price: 1.91, status: 1, display: true, metadata: { info: "Player One -2.5", market_line_uuid: "line-a", specifiers: { hcp: "-2.5" } } },
          { uuid: "odd-2", price: 1.91, status: 0, display: false, metadata: { info: "Player Two +2.5", market_line_uuid: "line-a", specifiers: { hcp: "-2.5" } } },
        ],
      }],
    }, "123");
    expect(markets).toHaveLength(1);
    expect(markets[0].id).toBe("1003:line-a");
    expect(markets[0].outcomes[0].odds).toBe(1.91);
    expect(markets[0].outcomes[1].odds).toBeNull();
  });
});


describe("Superbet sync event reference validation", () => {
  const base = {
    event_id: "12345", category_id: "205", tournament_id: "300",
    category_name: "challenger", tournament_name: "Bogota Challenger",
  };

  it("accepts WTA 125 references returned by discovery", () => {
    expect(isValidSyncEventRef({ ...base, category_id: "235", tournament_id: "500", category_name: "wta 125", tournament_name: "WTA 125 Example" })).toBe(true);
  });

  it("continues to reject unsupported categories and malformed IDs", () => {
    expect(isValidSyncEventRef({ ...base, category_name: "itf" })).toBe(false);
    expect(isValidSyncEventRef({ ...base, event_id: "event-123" })).toBe(false);
  });
});
