import { describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import type { BetclicMatch } from "./normalization";
import { syncFixture, syncFixtures } from "./sync";

function fixture(startDatetime: string): BetclicMatch {
  return {
    id: "123456789",
    name: "Player A - Player B",
    startDatetime,
    // These legacy/metadata flags must never override the timing guard.
    isLive: false,
    liveStream: true,
    competitionId: "42",
    competitionName: "ATP Example",
    home: "Player A",
    away: "Player B",
    participants: ["Player A", "Player B"],
    raw: {},
  };
}

function mockClient() {
  const query = vi.fn(async (_sql: string) => ({ rows: [], rowCount: 0 }));
  return { query, client: { query } as unknown as Client };
}

describe("Betclic prematch write guard", () => {
  it.each([
    ["past", "2020-01-01T12:00:00.000Z"],
    ["inside early-start guard", new Date(Date.now() + 5 * 60_000).toISOString()],
    ["unknown", "not-a-date"],
  ])("rejects %s fixtures before any database query", async (_label, startDatetime) => {
    const { query, client } = mockClient();

    await expect(syncFixture(client, fixture(startDatetime), [])).rejects.toThrow(
      /refusing prematch ingestion/,
    );

    expect(query).not.toHaveBeenCalled();
  });

  it("rolls back a batch when its fixture is no longer safely upcoming", async () => {
    const { query, client } = mockClient();

    await expect(syncFixtures(client, [{
      fixture: fixture(new Date(Date.now() + 5 * 60_000).toISOString()),
      markets: [],
    }])).rejects.toThrow(/refusing prematch ingestion/);

    expect(query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "ROLLBACK"]);
  });
});
