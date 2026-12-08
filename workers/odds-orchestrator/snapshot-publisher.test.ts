import { describe, expect, it, vi } from "vitest";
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

describe("public odds snapshot publisher", () => {
  it("writes immutable payloads before switching the current manifest", async () => {
    const { bucket, writes } = fakeBucket();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response([{ event_id: "match-1" }]))
      .mockResolvedValueOnce(response([{ event_id: "match-1", bookmakers: {} }]));

    const result = await publishOddsSnapshot({
      bucket,
      apiBaseUrl: "https://api.example.test/",
      runKey: "cron-2026-12-08T08:00:00Z",
      fetcher,
      now: () => new Date("2026-12-08T08:01:00.000Z"),
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0]).toContain("/odds/catalogue?snapshot_run=");
    expect(fetcher.mock.calls[1][0]).toContain("/odds?snapshot_run=");
    expect(writes.map((item) => item.key)).toEqual([
      "snapshots/cron-2026-12-08T08_00_00Z/catalogue.json",
      "snapshots/cron-2026-12-08T08_00_00Z/odds.json",
      "current/manifest.json",
    ]);
    const manifest = JSON.parse(writes[2].value);
    expect(manifest).toMatchObject({
      schema_version: 1,
      run_key: "cron-2026-12-08T08_00_00Z",
      published_at: "2026-12-08T08:01:00.000Z",
      event_count: 1,
      odds_event_count: 1,
    });
    expect(result.event_count).toBe(1);
    expect((writes[0].options as any).httpMetadata.cacheControl).toContain("immutable");
  });

  it("does not switch the manifest when either source request fails", async () => {
    const { bucket, writes } = fakeBucket();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response([{ event_id: "match-1" }]))
      .mockResolvedValueOnce(new Response("database unavailable", { status: 503 }));

    await expect(publishOddsSnapshot({
      bucket,
      apiBaseUrl: "https://api.example.test",
      runKey: "failed-cycle",
      fetcher,
    })).rejects.toThrow("live odds returned HTTP 503");
    expect(writes).toHaveLength(0);
  });

  it("rejects malformed source payloads before writing any object", async () => {
    const { bucket, writes } = fakeBucket();
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ count: 2, events: [{ event_id: "one" }] })))
      .mockResolvedValueOnce(response([]));

    await expect(publishOddsSnapshot({
      bucket,
      apiBaseUrl: "https://api.example.test",
      runKey: "bad-cycle",
      fetcher,
    })).rejects.toThrow("odds catalogue returned an invalid event payload");
    expect(writes).toHaveLength(0);
  });
});
