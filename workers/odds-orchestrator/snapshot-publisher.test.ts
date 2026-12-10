import { describe, expect, it } from "vitest";
import { publishOddsSnapshot, type SnapshotBucket } from "./snapshot-publisher";

function fakeBucket() {
  const writes: Array<{ key: string; value: string; options: unknown }> = [];
  const bucket: SnapshotBucket = {
    async put(key, value, options) {
      writes.push({ key, value, options });
    },
  };
  return { bucket, writes };
}

function response(events: unknown[]) {
  return new Response(JSON.stringify({ count: events.length, events }), { status: 200 });
}

function intelligenceResponse(events: Record<string, unknown>) {
  return new Response(JSON.stringify({
    generated_at: "2026-12-08T07:55:00.000Z",
    count: Object.keys(events).length,
    events,
  }), { status: 200 });
}

describe("public odds snapshot publisher", () => {
  it("joins prepared player intelligence into the catalogue before switching the manifest", async () => {
    const { bucket, writes } = fakeBucket();
    const calls: string[] = [];
    const queued = [
      response([{ event_id: "match-1", bookmakers: {} }]),
      intelligenceResponse({ "match-1": { head_to_head: { player_a_wins: 5, player_b_wins: 2 } } }),
    ];
    const fetcher = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return queued.shift()!;
    }) as typeof fetch;

    const result = await publishOddsSnapshot({
      bucket,
      apiBaseUrl: "https://api.example.test/",
      matchIntelligenceUrl: "https://site.example.test/data/match-intelligence.json",
      runKey: "cron-2026-12-08T08:00:00Z",
      fetcher,
      cataloguePayload: { count: 1, events: [{ event_id: "match-1", bookmakers: { betclic: { markets: [{ kind: "total_games", outcomes: [{ first_update_odds: 2.1, odds: 1.9 }] }] } } }] },
      now: () => new Date("2026-12-08T08:01:00.000Z"),
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("/odds?snapshot_run=");
    expect(calls[1]).toContain("match-intelligence.json?snapshot_run=");
    expect(writes.map((item) => item.key)).toEqual([
      "snapshots/cron-2026-12-08T08_00_00Z/catalogue.json",
      "snapshots/cron-2026-12-08T08_00_00Z/odds.json",
      "current/manifest.json",
    ]);
    const catalogue = JSON.parse(writes[0].value);
    expect(catalogue.events[0].bookmakers.betclic.markets[0].outcomes[0]).toMatchObject({ first_update_odds: 2.1, odds: 1.9 });
    expect(catalogue.events[0].match_intelligence.head_to_head).toEqual({
      player_a_wins: 5, player_b_wins: 2,
    });
    const manifest = JSON.parse(writes[2].value);
    expect(manifest).toMatchObject({
      schema_version: 1,
      run_key: "cron-2026-12-08T08_00_00Z",
      published_at: "2026-12-08T08:01:00.000Z",
      event_count: 1,
      odds_event_count: 1,
      match_intelligence_event_count: 1,
      match_intelligence_generated_at: "2026-12-08T07:55:00.000Z",
    });
    expect(result.event_count).toBe(1);
    expect(result.match_intelligence_event_count).toBe(1);
    expect((writes[0].options as any).httpMetadata.cacheControl).toContain("immutable");
  });

  it("uses the supplied live Neon catalogue instead of reading the previous public snapshot", async () => {
    const { bucket, writes } = fakeBucket();
    const calls: string[] = [];
    const queued = [
      response([{ event_id: "match-1", bookmakers: {} }]),
      intelligenceResponse({}),
    ];
    const fetcher = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return queued.shift()!;
    }) as typeof fetch;
    const cataloguePayload = { count: 1, events: [{ event_id: "match-1", bookmakers: { betclic: { markets: [{ kind: "total_sets", outcomes: [{ first_update_odds: 1.8, odds: 2.0 }] }] } } }] };

    await publishOddsSnapshot({
      bucket,
      apiBaseUrl: "https://api.example.test",
      matchIntelligenceUrl: "https://site.example.test/data/match-intelligence.json",
      runKey: "live-neon-catalogue",
      fetcher,
      cataloguePayload,
    });

    expect(calls).toHaveLength(2);
    expect(calls.some(url => url.includes("/odds/catalogue"))).toBe(false);
    const catalogue = JSON.parse(writes[0].value);
    expect(catalogue.events[0].bookmakers.betclic.markets[0].outcomes[0]).toMatchObject({
      first_update_odds: 1.8, odds: 2.0,
    });
  });

  it("does not switch the manifest when any source request fails", async () => {
    const { bucket, writes } = fakeBucket();
    const queued = [
      response([{ event_id: "match-1" }]),
      new Response("database unavailable", { status: 503 }),
      intelligenceResponse({}),
    ];
    const fetcher = (async () => queued.shift()!) as typeof fetch;

    await expect(publishOddsSnapshot({
      bucket,
      apiBaseUrl: "https://api.example.test",
      matchIntelligenceUrl: "https://site.example.test/data/match-intelligence.json",
      runKey: "failed-cycle",
      fetcher,
    })).rejects.toThrow("live odds returned HTTP 503");
    expect(writes).toHaveLength(0);
  });

  it("rejects malformed source payloads before writing any object", async () => {
    const { bucket, writes } = fakeBucket();
    const queued = [
      new Response(JSON.stringify({ count: 2, events: [{ event_id: "one" }] })),
      response([]),
      intelligenceResponse({}),
    ];
    const fetcher = (async () => queued.shift()!) as typeof fetch;

    await expect(publishOddsSnapshot({
      bucket,
      apiBaseUrl: "https://api.example.test",
      matchIntelligenceUrl: "https://site.example.test/data/match-intelligence.json",
      runKey: "bad-cycle",
      fetcher,
    })).rejects.toThrow("odds catalogue returned an invalid event payload");
    expect(writes).toHaveLength(0);
  });

  it("rejects missing match intelligence instead of publishing an incomplete catalogue", async () => {
    const { bucket, writes } = fakeBucket();
    const queued = [
      response([{ event_id: "match-1" }]),
      response([{ event_id: "match-1", bookmakers: {} }]),
      new Response("missing", { status: 404 }),
    ];
    const fetcher = (async () => queued.shift()!) as typeof fetch;

    await expect(publishOddsSnapshot({
      bucket,
      apiBaseUrl: "https://api.example.test",
      matchIntelligenceUrl: "https://site.example.test/data/match-intelligence.json",
      runKey: "missing-intelligence",
      fetcher,
    })).rejects.toThrow("match intelligence returned HTTP 404");
    expect(writes).toHaveLength(0);
  });
});
