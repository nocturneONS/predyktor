import { describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { upsertProviderEventMapping } from "./provider-event-mapping";

describe("guarded provider event mapping client", () => {
  it("sends canonical player IDs and provider metadata to the DB guard", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 9123 }], rowCount: 1 });
    const client = { query } as unknown as Client;

    const id = await upsertProviderEventMapping(client, {
      eventId: "event-uuid",
      providerEventId: "provider-event-1",
      playerIds: ["player-a", null, "player-b", "player-a"],
      scheduledAt: new Date("2026-12-16T10:00:00.000Z"),
      mappingMethod: "two_player_names_context",
      providerCategoryId: 12,
      providerTournamentId: "tour-4",
      sourceUrl: "https://provider.example/event/1",
      rawPayload: { fixture: "raw" },
    });

    expect(id).toBe("9123");
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain("public.upsert_provider_event_mapping");
    const values = query.mock.calls[0][1] as unknown[];
    expect(values.slice(0, 4)).toEqual([
      "event-uuid",
      "provider-event-1",
      ["player-a", "player-b"],
      new Date("2026-12-16T10:00:00.000Z"),
    ]);
    expect(JSON.parse(String(values[4]))).toMatchObject({
      provider_category_id: "12",
      provider_tournament_id: "tour-4",
      source_url: "https://provider.example/event/1",
      mapping_method: "two_player_names_context",
      confidence: 1,
      is_verified: false,
      raw_payload: { fixture: "raw" },
    });
  });

  it("fails closed when no canonical player ID is available", async () => {
    const query = vi.fn();
    const client = { query } as unknown as Client;
    await expect(upsertProviderEventMapping(client, {
      eventId: "event-uuid",
      providerEventId: "provider-event-1",
      playerIds: [null, undefined],
      scheduledAt: new Date("2026-12-16T10:00:00.000Z"),
      mappingMethod: "provider_fixture",
    })).rejects.toThrow("provider_mapping_requires_event_provider_id_and_two_distinct_canonical_player_ids");
    expect(query).not.toHaveBeenCalled();
  });

  it("fails when the database guard returns no mapping ID", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const client = { query } as unknown as Client;
    await expect(upsertProviderEventMapping(client, {
      eventId: "event-uuid",
      providerEventId: "provider-event-1",
      playerIds: ["player-a", "player-b"],
      scheduledAt: new Date("2026-12-16T10:00:00.000Z"),
      mappingMethod: "provider_fixture",
    })).rejects.toThrow("provider_mapping_upsert_returned_no_id");
  });
});
