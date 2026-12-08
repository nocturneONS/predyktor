import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";

import { competitionLabel, syncFixture, syncFixtures } from "./sync";

describe("Betclic fixture persistence", () => {

  it("classifies WTA 125 by its WTA category instead of any occurrence of 125", () => {
    expect(competitionLabel("WTA 125 Angers")).toBe("WTA_125");
    expect(competitionLabel("WTA-125X")).toBe("WTA_125");
    expect(competitionLabel("WTA 125-X")).toBe("WTA_125");
    expect(competitionLabel("WTA-125-X")).toBe("WTA_125");
    expect(competitionLabel("ATP Challenger 125")).toBe("CHALLENGER");
    expect(competitionLabel("ATP 125")).toBe("ATP");
  });


  beforeEach(() => vi.clearAllMocks());

  it("links an eligible event from the STS registry when the provider offers no approved markets", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
          return { rows: [{
            id: "canonical-event-id",
            player_a_id: "player-a",
            player_b_id: "player-b",
            scheduled_at: new Date(Date.now() + 60 * 60 * 1000),
            tournament_name: "Australian Open",
            competition_label: "ATP",
            player_a_name: "Carlos Alcaraz",
            player_b_name: "Hubert Hurkacz",
          }], rowCount: 1 };
        }
        if (sql.includes("FROM tennis_event_provider_ids own")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.startsWith("SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.startsWith("UPDATE tennis_events SET scheduled_at=GREATEST")) {
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO tennis_event_provider_ids")) {
          return { rows: [{ id: "provider-event-id" }], rowCount: 1 };
        }
        if (sql.includes("WITH input AS") && sql.includes("INSERT INTO tennis_event_markets")) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
    } as unknown as Client;

    const result = await syncFixture(client, {
      id: "betclic-event-1",
      name: "Carlos Alcaraz - Hubert Hurkacz",
      startDatetime: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      isLive: false,
      liveStream: null,
      competitionId: "atp",
      competitionName: "ATP",
      home: "Carlos Alcaraz",
      away: "Hubert Hurkacz",
      participants: ["Carlos Alcaraz", "Hubert Hurkacz"],
      raw: {},
    }, []);

    expect(result).toMatchObject({
      provider: "betclic",
      provider_event_id: "betclic-event-1",
      event_id: "canonical-event-id",
      markets_saved: 0,
      outcomes_saved: 0,
      odds_changed: 0,
    });
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_provider_ids"))).toBe(true);
    expect(calls.some(({ sql, values }) =>
      sql.includes("INSERT INTO tennis_event_markets") && values[1] === "[]"
    )).toBe(true);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_outcomes"))).toBe(false);
  });
  it("skips an unmatched fixture and continues with later STS-matched fixtures", async () => {
    let candidateQueryCount = 0;
    const calls: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        calls.push(sql);
        if (sql.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
        if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
          candidateQueryCount++;
          if (candidateQueryCount === 1) return { rows: [], rowCount: 0 };
          return { rows: [{
            id: "canonical-event-id",
            player_a_id: "player-a",
            player_b_id: "player-b",
            scheduled_at: new Date(Date.now() + 60 * 60 * 1000),
            tournament_name: "Australian Open",
            competition_label: "ATP",
            player_a_name: "Carlos Alcaraz",
            player_b_name: "Hubert Hurkacz",
          }], rowCount: 1 };
        }
        if (sql.includes("FROM tennis_event_provider_ids own")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.startsWith("UPDATE tennis_events SET scheduled_at=GREATEST")) return { rows: [], rowCount: 1 };
        if (sql.includes("INSERT INTO tennis_event_provider_ids")) return { rows: [{ id: "provider-event-id" }], rowCount: 1 };
        if (sql.includes("WITH input AS") && sql.includes("INSERT INTO tennis_event_markets")) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 0 };
      }),
    } as unknown as Client;
    const startDatetime = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const makeFixture = (id: string) => ({
      id,
      name: "Carlos Alcaraz - Hubert Hurkacz",
      startDatetime,
      isLive: false,
      liveStream: null,
      competitionId: "atp",
      competitionName: "ATP",
      home: "Carlos Alcaraz",
      away: "Hubert Hurkacz",
      participants: ["Carlos Alcaraz", "Hubert Hurkacz"],
      raw: {},
    });
    try {
      const results = await syncFixtures(client, [
        { fixture: makeFixture("unmatched-event"), markets: [] },
        { fixture: makeFixture("matched-event"), markets: [] },
      ], [20261205, 74]);
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        provider_event_id: "matched-event",
        event_id: "canonical-event-id",
      });
      expect(calls.filter(sql => sql === "BEGIN")).toHaveLength(2);
      expect(calls.filter(sql => sql === "ROLLBACK")).toHaveLength(1);
      expect(calls.filter(sql => sql === "COMMIT")).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("persists secondary markets and line variants while annotating only approved selections", async () => {
    let savedMarkets: Array<Record<string, any>> = [];
    let savedOutcomes: Array<Record<string, any>> = [];
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        if (sql.includes("FROM tennis_events e") && sql.includes("JOIN tennis_players pa")) {
          return { rows: [{
            id: "canonical-event-id",
            player_a_id: "player-a",
            player_b_id: "player-b",
            scheduled_at: new Date(Date.now() + 60 * 60 * 1000),
            tournament_name: "La Paz",
            competition_label: "CHALLENGER",
            player_a_name: "Nicolas Jarry",
            player_b_name: "Lorenzo Claverie",
          }], rowCount: 1 };
        }
        if (sql.includes("FROM tennis_event_provider_ids own")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT 1 FROM tennis_event_provider_ids WHERE event_id=$1 AND provider=$2 AND provider_event_id<>$3")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.startsWith("UPDATE tennis_events SET scheduled_at=GREATEST")) return { rows: [], rowCount: 1 };
        if (sql.includes("INSERT INTO tennis_event_provider_ids")) return { rows: [{ id: "provider-event-id" }], rowCount: 1 };
        if (sql.includes("INSERT INTO tennis_event_markets")) {
          savedMarkets = JSON.parse(String(values[1]));
          return {
            rows: savedMarkets.map((market, index) => ({ id: String(index + 1), provider_market_id: market.provider_market_id })),
            rowCount: savedMarkets.length,
          };
        }
        if (sql.includes("INSERT INTO tennis_event_outcomes")) {
          savedOutcomes = JSON.parse(String(values[0]));
          return { rows: [], rowCount: savedOutcomes.length };
        }
        return { rows: [], rowCount: 0 };
      }),
    } as unknown as Client;

    const outcome = (id: string, name: string, odds: number) => ({
      id, name, odds, status: "active", raw: { name, odds },
    });
    const markets = [
      {
        id: "winner-market", marketTypeId: "match_winner", name: "Zwycięzca meczu",
        label: "Zwycięzca meczu", kind: "winner", specifiers: {},
        outcomes: [outcome("winner-a", "Nicolas Jarry", 1.7), outcome("winner-b", "Lorenzo Claverie", 2.1)], raw: {},
      },
      {
        id: "total-games-22.5", marketTypeId: "total_games", name: "Łączna liczba gemów",
        label: "Łączna liczba gemów", kind: "total", specifiers: { line: "22.5" },
        outcomes: [outcome("over-22.5", "Powyżej", 1.9), outcome("under-22.5", "Poniżej", 1.9)], raw: {},
      },
      {
        id: "total-games-23.5", marketTypeId: "total_games", name: "Łączna liczba gemów",
        label: "Łączna liczba gemów", kind: "total", specifiers: { line: "23.5" },
        outcomes: [outcome("over-23.5", "Powyżej", 1.85), outcome("under-23.5", "Poniżej", 1.95)], raw: {},
      },
      {
        id: "first-ace-market", marketTypeId: "other:first-ace", name: "Pierwszy as serwisowy",
        label: "Pierwszy as serwisowy", kind: "other", specifiers: {},
        outcomes: [outcome("first-ace-yes", "Tak", 1.8), outcome("first-ace-no", "Nie", 2.0)], raw: {},
      },
    ];

    const result = await syncFixture(client, {
      id: "1300013792657408",
      name: "Nicolas Jarry - Lorenzo Claverie",
      startDatetime: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      isLive: false,
      liveStream: null,
      competitionId: "41717",
      competitionName: "Copenhagen Challenger",
      home: "Nicolas Jarry",
      away: "Lorenzo Claverie",
      participants: ["Nicolas Jarry", "Lorenzo Claverie"],
      raw: {},
    }, markets);

    expect(result).toMatchObject({
      markets_saved: 4,
      approved_markets_saved: 3,
      unapproved_markets_saved: 1,
      line_markets_saved: 2,
      outcomes_saved: 8,
      approved_outcomes_saved: 6,
      unapproved_outcomes_saved: 2,
    });
    expect(savedMarkets).toHaveLength(4);
    expect(savedMarkets.find((market) => market.provider_market_id === "total-games-22.5"))
      .toMatchObject({ approved_market_kind: "total_games", specifiers: { line: "22.5" } });
    expect(savedMarkets.find((market) => market.provider_market_id === "total-games-23.5"))
      .toMatchObject({ approved_market_kind: "total_games", specifiers: { line: "23.5" } });
    expect(savedMarkets.find((market) => market.provider_market_id === "first-ace-market"))
      .toMatchObject({ approved_market_kind: null });
    expect(savedOutcomes.filter((outcome) => outcome.approved_selection)).toHaveLength(6);
    expect(savedOutcomes.filter((outcome) => !outcome.approved_selection)).toHaveLength(2);
  });

});
