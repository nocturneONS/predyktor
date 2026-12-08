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
            player_a_name: "Player A",
            player_b_name: "Player B",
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
      name: "Player A - Player B",
      startDatetime: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      isLive: false,
      liveStream: null,
      competitionId: "atp",
      competitionName: "ATP",
      home: "Player A",
      away: "Player B",
      participants: ["Player A", "Player B"],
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
            player_a_name: "Player A",
            player_b_name: "Player B",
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
      name: "Player A - Player B",
      startDatetime,
      isLive: false,
      liveStream: null,
      competitionId: "atp",
      competitionName: "ATP",
      home: "Player A",
      away: "Player B",
      participants: ["Player A", "Player B"],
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

});
