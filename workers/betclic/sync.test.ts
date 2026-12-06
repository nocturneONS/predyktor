import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";

vi.mock("../shared/player-identity", () => ({
  tryResolveCanonicalPlayer: vi.fn(async (_client: unknown, input: { name: string }) =>
    input.name === "Player A" ? "player-a" : "player-b"
  ),
}));

import { competitionLabel, syncFixture } from "./sync";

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

  it("persists an eligible event when the provider offers no approved markets", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("SELECT event_id FROM tennis_event_provider_ids")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("SELECT id FROM tennis_events")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("INSERT INTO tennis_events")) {
          return { rows: [{ id: "canonical-event-id" }], rowCount: 1 };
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
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(true);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_provider_ids"))).toBe(true);
    expect(calls.some(({ sql, values }) =>
      sql.includes("INSERT INTO tennis_event_markets") && values[1] === "[]"
    )).toBe(true);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_outcomes"))).toBe(false);
  });
});
