import { describe, expect, it, vi } from "vitest";
import { syncFixture } from "./sync";
import type { StsFixture } from "./normalization";

describe("STS historical identity gate", () => {
  it("queues both unknown participants with full fixture context and writes no event or odds", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        return { rows: [], rowCount: 0 };
      }),
    } as any;

    const fixture: StsFixture = {
      id: "f123456",
      startDatetime: "2026-12-12T10:00:00.000Z",
      name: "W. Rejchtman Vinciguerra - Unknown Player",
      participants: ["W. Rejchtman Vinciguerra", "Unknown Player"],
      home: "W. Rejchtman Vinciguerra",
      away: "Unknown Player",
      categoryId: "70",
      categoryName: "CHALLENGER",
      tournamentId: "test-tournament",
      tournamentName: "Kopenhaga",
      raw: { fixture_id: "f123456", source: "test" },
    };

    const result = await syncFixture(client, fixture, []);

    expect(result.status).toBe("unresolved_player_identity");
    expect(result.unresolved_players).toEqual(["W. Rejchtman Vinciguerra", "Unknown Player"]);

    const reviews = calls.filter(({ sql }) => sql.includes("INSERT INTO tennis_player_identity_review"));
    expect(reviews).toHaveLength(2);
    for (const review of reviews) {
      const context = JSON.parse(String(review.values[5]));
      expect(context.provider_event_id).toBe("f123456");
      expect(context.fixture).toMatchObject({
        participant_a_name: "W. Rejchtman Vinciguerra",
        participant_b_name: "Unknown Player",
        tournament_name: "Kopenhaga",
        competition_label: "CHALLENGER",
        provider_event_id: "f123456",
      });
      expect(context.fixture.scheduled_at).toBe("2026-12-12T10:00:00.000Z");
    }

    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_provider_ids"))).toBe(false);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_markets"))).toBe(false);
    expect(calls.some(({ sql }) => sql.includes("UPDATE tennis_players SET display_name"))).toBe(false);
  });
});
