import { describe, expect, it } from "vitest";
import publicApi, { buildDroppingOddsSnapshot, buildLiveOddsSnapshot, buildOddsCatalogue, normalizeSuperbetWinnerOutcomeName, orientOddsToCanonicalPlayers } from "./index";

const odds = {
  "1": { odds: 1.8, previous_odds: 1.9, updated_at: "2026-12-05T10:00:00Z", history: [] },
  "2": { odds: 2.1, previous_odds: 2.0, updated_at: "2026-12-05T10:00:00Z", history: [] },
};

describe("canonical bookmaker odds orientation", () => {
  it("keeps odds when provider and canonical player order match", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Josip Simundza", away_player: "Kunan Pantaratorn", odds },
      { home_player: "Josip Simundza", away_player: "Kunan Pantaratorn" },
    )).toEqual(odds);
  });

  it("swaps odds when provider order is reversed", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Kunan Pantaratorn", away_player: "Simundza J.", odds },
      { home_player: "Josip Simundza", away_player: "Kunan Pantaratorn" },
    )).toEqual({ "1": odds["2"], "2": odds["1"] });
  });

  it("accepts abbreviated provider names when at least two tokens identify each player", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Victor Pagotto", away_player: "Marcelo Zormann", odds },
      { home_player: "Remondy Pagotto Victor Hugo", away_player: "Marcelo Zormann Da Silva" },
    )).toEqual(odds);
  });

  it("orients abbreviated provider names when the provider order is reversed", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Zormann Marcelo", away_player: "Victor Pagotto", odds },
      { home_player: "Remondy Pagotto Victor Hugo", away_player: "Marcelo Zormann Da Silva" },
    )).toEqual({ "1": odds["2"], "2": odds["1"] });
  });

  it("still rejects a one-token name or a conflicting token", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Pagotto", away_player: "Marcelo Zormann", odds },
      { home_player: "Remondy Pagotto Victor Hugo", away_player: "Marcelo Zormann Da Silva" },
    )).toBeNull();
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Victor Braga", away_player: "Marcelo Zormann", odds },
      { home_player: "Remondy Pagotto Victor Hugo", away_player: "Marcelo Zormann Da Silva" },
    )).toBeNull();
  });

  it("does not guess when player identities cannot be resolved", () => {
    expect(orientOddsToCanonicalPlayers(
      { home_player: "Unknown Player", away_player: "Kunan Pantaratorn", odds },
      { home_player: "Josip Simundza", away_player: "Kunan Pantaratorn" },
    )).toBeNull();
  });
});


describe("provider-neutral odds catalogue contract", () => {
  it("preserves opening odds for winner and totals outcomes in the public catalogue", () => {
    const base = {
      event_id: "match-opening",
      event_start: "2026-12-10T12:00:00Z",
      home_player: "Player A",
      away_player: "Player B",
      tournament_name: "ATP Example",
      competition_label: "ATP",
      event_status: "scheduled",
      provider: "betclic",
      market_kind: "total_games",
      source_market_kind: "total",
      market_name: "Total Games",
      specifiers: { line: "22.5" },
      provider_market_id: "games-22.5",
      odds: 1.85,
      first_update_odds: 2.05,
      display_status: "active",
      updated_at: "2026-12-10T11:00:00Z",
    };
    const catalogue = buildOddsCatalogue([
      { ...base, provider_outcome_id: "over", outcome_name: "Over 22.5" },
      { ...base, provider_outcome_id: "under", outcome_name: "Under 22.5", odds: 1.95, first_update_odds: 1.75 },
    ]);
    const outcomes = catalogue[0].bookmakers.betclic.markets[0].outcomes;
    expect(outcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "over", odds: 1.85, first_update_odds: 2.05 }),
      expect.objectContaining({ id: "under", odds: 1.95, first_update_odds: 1.75 }),
    ]));
  });


  const base = {
    event_id: "event-1",
    event_start: "2026-12-10T12:00:00Z",
    tournament_name: "ATP Auckland",
    competition_label: "ATP",
    home_player: "Player A",
    away_player: "Player B",
  };

  it("retains a previous-local-day event in the catalogue payload for the Yesterday view", () => {
    const rows = [
      {
        ...base,
        event_id: "yesterday-event",
        event_start: "2026-12-06T12:00:00.000Z",
        provider: null,
        provider_market_id: null,
        provider_outcome_id: null,
      },
    ];
    const events = buildOddsCatalogue(rows);
    expect(events).toHaveLength(1);
    expect(events[0].event_id).toBe("yesterday-event");
    expect(events[0].event_start).toBe("2026-12-06T12:00:00.000Z");
  });

  it("keeps an event and other bookmakers when one provider has no qualifying market", () => {
    const rows = [
      { ...base, provider: "efortuna", provider_market_id: "mw-1", market_name: "Match Winner", market_type_name: "Match Winner", provider_outcome_id: "a1", outcome_name: "Player A", odds: 1.8 },
      { ...base, provider: "efortuna", provider_market_id: "mw-1", market_name: "Match Winner", market_type_name: "Match Winner", provider_outcome_id: "a2", outcome_name: "Player B", odds: 2.1 },
      { ...base, provider: "efortuna", provider_market_id: "tg-bad", market_name: "Total Games", provider_outcome_id: "a3", outcome_name: "Over", odds: 1.9 },
      { ...base, provider: "betclic", provider_market_id: "cs-1", market_name: "Correct Score", provider_outcome_id: "b1", outcome_name: "2:0", odds: 3.2 },
    ];
    const events = buildOddsCatalogue(rows);
    expect(events).toHaveLength(1);
    expect(events[0].bookmakers.efortuna.markets.map((market: any) => market.id)).toEqual(["mw-1"]);
    expect(events[0].bookmakers.betclic.markets.map((market: any) => market.id)).toEqual(["cs-1"]);
  });

  it("retains a Total Games line only when both sides meet the inclusive bounds", () => {
    const rows = [
      { ...base, provider: "betfan", provider_market_id: "tg-22.5", market_name: "Total Games", specifiers: { line: "22.5" }, provider_outcome_id: "o1", outcome_name: "Over", odds: 1.5 },
      { ...base, provider: "betfan", provider_market_id: "tg-22.5", market_name: "Total Games", specifiers: { line: "22.5" }, provider_outcome_id: "u1", outcome_name: "Under", odds: 2.5 },
      { ...base, provider: "betfan", provider_market_id: "tg-24.5", market_name: "Total Games", specifiers: { line: "24.5" }, provider_outcome_id: "o2", outcome_name: "Over", odds: 1.49 },
      { ...base, provider: "betfan", provider_market_id: "tg-24.5", market_name: "Total Games", specifiers: { line: "24.5" }, provider_outcome_id: "u2", outcome_name: "Under", odds: 1.9 },
    ];
    const events = buildOddsCatalogue(rows);
    expect(events).toHaveLength(1);
    const markets = events[0].bookmakers.betfan.markets;
    expect(markets.map((market: any) => market.id)).toEqual(["tg-22.5"]);
    expect(markets[0].specifiers).toEqual({ line: "22.5" });
    expect(markets[0].outcomes).toHaveLength(2);
  });

  it("excludes unsupported competitions but keeps eligible events with no approved markets", () => {
    const rows = [
      { ...base, event_id: "itf-1", tournament_name: "ITF M15 Example", competition_label: "ITF", provider: "sts", provider_market_id: "mw", market_name: "Match Winner", provider_outcome_id: "1", outcome_name: "Player A", odds: 1.8 },
      { ...base, event_id: "unsupported-1", provider: "sts", provider_market_id: "unknown", market_name: "First Set Winner", provider_outcome_id: "2", outcome_name: "Player A", odds: 1.8 },
      { ...base, event_id: "no-market-1", provider: "lvbet", provider_market_id: null, market_name: null, provider_outcome_id: null },
      // The database catalogue may emit a base event row without any bookmaker mapping.
      { ...base, event_id: "database-only-1", tournament_name: "Australian Open", competition_label: "ATP", provider: null, provider_market_id: null, market_name: null, provider_outcome_id: null },
    ];
    const events = buildOddsCatalogue(rows);
    expect(events).toHaveLength(3);
    const unsupported = events.find((event: any) => event.event_id === "unsupported-1")!;
    const noMarket = events.find((event: any) => event.event_id === "no-market-1")!;
    const databaseOnly = events.find((event: any) => event.event_id === "database-only-1")!;
    expect(unsupported.bookmakers.sts.markets).toEqual([]);
    expect(noMarket.bookmakers.lvbet.markets).toEqual([]);
    expect(databaseOnly.tour).toBe("ATP");
    expect(databaseOnly.bookmakers).toEqual({});
  });
});


describe("Superbet winner outcome normalization", () => {
  it("removes the winner-market suffix from a player selection", () => {
    expect(normalizeSuperbetWinnerOutcomeName("Roberto Carballes Baena wygra")).toBe("roberto carballes baena");
  });
  it("normalizes case and extra whitespace", () => {
    expect(normalizeSuperbetWinnerOutcomeName("  ROBERTO   CARBALLES BAENA   WYGRA  ")).toBe("roberto carballes baena");
  });
  it("does not remove unrelated words or partial suffixes", () => {
    expect(normalizeSuperbetWinnerOutcomeName("Roberto Wygra")).toBe("roberto");
    expect(normalizeSuperbetWinnerOutcomeName("Roberto Carballes Baena wygra seta")).toBe("roberto carballes baena wygra seta");
  });
});


it("does not expose historical player-specific totals as match Total Games", () => {
  const base = { event_id: "event-player-total", event_start: "2026-12-10T12:00:00Z", tournament_name: "ATP Auckland", competition_label: "ATP", home_player: "Player A", away_player: "Player B" };
  const events = buildOddsCatalogue([
    { ...base, provider: "betclic", provider_market_id: "player-tg-5.5", market_kind: "total_games", source_market_kind: "player_total", market_name: "Corban Crowther Suma Gemów", specifiers: { line: "5.5", player: "Corban Crowther" }, provider_outcome_id: "p1", outcome_name: "Powyżej 5,5", odds: 1.68 },
    { ...base, provider: "betclic", provider_market_id: "match-tg-22.5", market_kind: "total_games", source_market_kind: "total", market_name: "Łączna liczba gemów", specifiers: { line: "22.5" }, provider_outcome_id: "m1", outcome_name: "Powyżej 22,5", odds: 1.9 },
    { ...base, provider: "betclic", provider_market_id: "match-tg-22.5", market_kind: "total_games", source_market_kind: "total", market_name: "Łączna liczba gemów", specifiers: { line: "22.5" }, provider_outcome_id: "m2", outcome_name: "Poniżej 22,5", odds: 1.9 },
    { ...base, provider: "lvbet", provider_market_id: "player-tg-lvbet", market_kind: "total_games", source_market_kind: "Zakłady specjalne na zawodników", market_name: "Gracz 2 - Suma gemów", market_type_name: "player 2 total games", specifiers: { line: 12.5 }, provider_outcome_id: "lv1", outcome_name: "Powyżej 12,5", odds: 1.8 },
    { ...base, provider: "lvbet", provider_market_id: "player-tg-lvbet", market_kind: "total_games", source_market_kind: "Zakłady specjalne na zawodników", market_name: "Gracz 2 - Suma gemów", market_type_name: "player 2 total games", specifiers: { line: 12.5 }, provider_outcome_id: "lv2", outcome_name: "Poniżej 12,5", odds: 1.9 },
  ]);
  expect(events).toHaveLength(1);
  expect(events[0].bookmakers.betclic.markets.map((market: any) => market.id)).toEqual(["match-tg-22.5"]);
  expect(events[0].bookmakers.lvbet).toBeUndefined();
});


describe("public API data boundary", () => {
  it("retires direct database-backed odds endpoints and points to JSON snapshots", async () => {
    for (const [path, replacement] of [
      ["/odds", "/snapshot/odds"],
      ["/odds/catalogue", "/snapshot/odds/catalogue"],
    ]) {
      const response = await publicApi.fetch(
        new Request("https://worker.test" + path),
        {} as any,
      );
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({
        error: "endpoint_retired",
        replacement,
      });
    }
  });

  it("reports that the public Worker has no database access", async () => {
    const response = await publicApi.fetch(
      new Request("https://worker.test/health"),
      {} as any,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data_source: "r2_json_snapshots",
      database_access: false,
    });
  });
});


describe("live match-winner odds snapshot", () => {
  it("builds the flat quotes consumed by the dashboard from canonical market outcomes", () => {
    const snapshot = buildLiveOddsSnapshot([{
      event_id: "match-odds-1",
      event_start: "2026-12-12T10:00:00Z",
      home_player: "Jones Maximus",
      away_player: "Purcell Max",
      bookmakers: {
        efortuna: {
          markets: [{
            kind: "match_winner",
            name: "Zwycięzca meczu (krecz=zwrot)",
            outcomes: [
              { name: "1", quote_name: "Jones Maximus", odds: 3.45, first_update_odds: 3.15, history: [{ odds: 3.15, updated_at: "2026-12-11T08:00:00Z" }] },
              { name: "2", quote_name: "Purcell M.", odds: 1.27, first_update_odds: 1.30, history: [{ odds: 1.30, updated_at: "2026-12-11T08:00:00Z" }] },
            ],
          }],
        },
        superbet: {
          markets: [{
            kind: "match_winner",
            name: "Zwycięzca",
            outcomes: [
              { name: "Jones Maximus wygra", odds: 3.30, first_update_odds: 3.15, history: [] },
              { name: "Max Purcell wygra", odds: 1.27, first_update_odds: 1.30, history: [] },
            ],
          }],
        },
      },
    }]);

    expect(snapshot.count).toBe(1);
    expect(snapshot.events[0].bookmakers.efortuna.odds["1"]).toMatchObject({
      odds: 3.45, first_update_odds: 3.15,
      history: [{ odds: 3.15, updated_at: "2026-12-11T08:00:00Z" }],
    });
    expect(snapshot.events[0].bookmakers.efortuna.odds["2"].odds).toBe(1.27);
    expect(snapshot.events[0].bookmakers.superbet.odds["1"].odds).toBe(3.30);
    expect(snapshot.events[0].bookmakers.superbet.odds["2"].odds).toBe(1.27);
  });

  it("ignores special 1:2 refund markets and outcomes without identifiable player names", () => {
    const snapshot = buildLiveOddsSnapshot([{
      event_id: "match-odds-2",
      home_player: "Jones Maximus",
      away_player: "Purcell Max",
      bookmakers: {
        efortuna: {
          markets: [{
            kind: "match_winner",
            name: "Zwycięzca meczu (zwrot jeżeli przegra 1:2 w setach)",
            outcomes: [
              { name: "1", odds: 1.8 },
              { name: "2", odds: 2.1 },
            ],
          }],
        },
      },
    }]);
    expect(snapshot).toEqual({ count: 0, events: [] });
  });
});


describe("dropping odds qualification", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const event = {
    event_id: "drop-match", event_start: "2026-12-16T10:00:00Z", event_status: "scheduled",
    home_player: "Player A", away_player: "Player B", tournament_name: "ATP Example",
    bookmakers: Object.fromEntries(["sts","betclic","superbet"].map((provider,index)=>[provider,{markets:[{
      kind:"total_games", name:"Total Games", specifiers:{line:"22.5"},
      outcomes:[{name:"Over 22.5",first_update_odds:2.15,current_odds:1.95-index*0.02,odds:1.95-index*0.02,updated_at:"2026-12-15T11:00:00Z"}]
    }]}]))
  };
  it("qualifies the same selection and line only after three bookmakers each drop at least five percent", () => {
    const result=buildDroppingOddsSnapshot([event],now);
    expect(result.count).toBe(1);
    expect(result.events[0].drops[0].bookmaker_count).toBe(3);
    expect(result.events[0].drops[0].best_drop.provider).toBe("superbet");
  });
  it("does not combine different lines, different selections, or non-qualifying drops", () => {
    const changed=structuredClone(event);
    changed.bookmakers.superbet.markets[0].specifiers.line="23.5";
    changed.bookmakers.betclic.markets[0].outcomes[0].odds=2.10;\n    changed.bookmakers.betclic.markets[0].outcomes[0].current_odds=2.10;
    expect(buildDroppingOddsSnapshot([changed],now).count).toBe(0);
  });
  it("excludes started matches", () => {
    const started={...event,event_start:"2026-12-15T11:59:00Z"};
    expect(buildDroppingOddsSnapshot([started],now).count).toBe(0);
  });
});
