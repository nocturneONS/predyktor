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
    expect(calls.some(({ sql }) => sql.includes("public.upsert_provider_event_mapping"))).toBe(false);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_markets"))).toBe(false);
    expect(calls.some(({ sql }) => sql.includes("UPDATE tennis_players SET display_name"))).toBe(false);
  });

  it("maps a corroborated shared event ID even when one STS player remains unresolved", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("exact_middle_initial_provider_match")) {
          return { rows: [{ id: "canonical-prajwal" }], rowCount: 1 };
        }
        if (sql.includes("bool_or(p.provider='sts')")) {
          return {
            rows: [{
              id: "canonical-event-77786576",
              player_a_id: "canonical-prajwal",
              player_b_id: "canonical-opponent",
              status: "scheduled",
              has_sts_mapping: false,
              matching_providers: ["betfan"],
            }],
            rowCount: 1,
          };
        }
        if (sql.includes("INSERT INTO tennis_player_provider_ids")) {
          return { rows: [{ player_id: values[0] }], rowCount: 1 };
        }
        if (sql.includes("public.upsert_provider_event_mapping")) {
          return { rows: [{ id: "sts-provider-event-row" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    } as any;

    const fixture: StsFixture = {
      id: "sts-event-77786576",
      startDatetime: "2026-12-16T10:00:00.000Z",
      name: "Dev S D Prajwal - Unknown Player",
      participants: ["Dev S D Prajwal", "Unknown Player"],
      home: "Dev S D Prajwal",
      away: "Unknown Player",
      categoryId: "70",
      categoryName: "CHALLENGER",
      tournamentId: "test-tournament",
      tournamentName: "Test Challenger",
      raw: {
        sid: "77786576",
        H: { i: "24806", n: "Dev S D Prajwal" },
        A: { i: "unknown-999", n: "Unknown Player" },
      },
    };

    const result = await syncFixture(client, fixture, []);

    expect(result.event_id).toBe("canonical-event-77786576");
    expect(result.status).toBeUndefined();
    expect(result.unresolved_players).toBeUndefined();
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_player_identity_review"))).toBe(true);
    expect(calls.some(({ sql }) => sql.includes("public.upsert_provider_event_mapping"))).toBe(true);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_events"))).toBe(false);
  });

  it("skips one fixture when the guarded mapping rejects it, instead of failing the batch", async () => {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        calls.push({ sql, values });
        if (sql.includes("exact_middle_initial_provider_match")) {
          return { rows: [{ id: "canonical-prajwal" }], rowCount: 1 };
        }
        if (sql.includes("bool_or(p.provider='sts')")) {
          return {
            rows: [{ id: "canonical-event-1", player_a_id: "canonical-prajwal", player_b_id: "canonical-opponent",
              status: "scheduled", has_sts_mapping: false, matching_providers: ["betfan"] }],
            rowCount: 1,
          };
        }
        if (sql.includes("INSERT INTO tennis_player_provider_ids")) return { rows: [{ player_id: values[0] }], rowCount: 1 };
        if (sql.includes("public.upsert_provider_event_mapping")) throw new Error("provider_mapping_event_date_mismatch");
        return { rows: [], rowCount: 0 };
      }),
    } as any;

    const fixture: StsFixture = {
      id: "sts-event-1", startDatetime: "2026-12-16T23:30:00.000Z", name: "Dev S D Prajwal - Unknown Player",
      participants: ["Dev S D Prajwal", "Unknown Player"], home: "Dev S D Prajwal", away: "Unknown Player",
      categoryId: "70", categoryName: "CHALLENGER", tournamentId: "t", tournamentName: "Test Challenger",
      raw: { sid: "1", H: { i: "24806", n: "Dev S D Prajwal" }, A: { i: "u", n: "Unknown Player" } },
    };

    const result = await syncFixture(client, fixture, []);

    expect(result.status).toBe("canonical_mapping_conflict");
    expect(result.reason).toBe("provider_mapping_event_date_mismatch");
    expect(calls.some(({ sql }) => sql.includes("ROLLBACK TO SAVEPOINT sts_provider_mapping"))).toBe(true);
    expect(calls.some(({ sql }) => sql.includes("INSERT INTO tennis_event_markets"))).toBe(false);
  });
});

describe("STS odds persistence under provider RLS", () => {
  it("writes outcomes, first odds and odds history in separate statements", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./sync.ts", import.meta.url), "utf8");
    const outcomesSql = source.slice(source.indexOf("const UPSERT_OUTCOMES_SQL"), source.indexOf("const INSERT_FIRST_ODDS_SQL"));
    expect(outcomesSql).toContain("INSERT INTO tennis_event_outcomes");
    expect(outcomesSql).not.toContain("tennis_event_odds_history");
    expect(outcomesSql).not.toContain("tennis_event_odds_first_update");
  });
});
