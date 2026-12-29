import { describe, expect, it } from "vitest";
import { archiveKey, archiveOddsHistoryDay, isArchiveDay, previousUtcDay, toJsonl } from "./odds-archive";

async function gunzip(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

describe("odds history archive", () => {
  it("builds day keys and validates days", () => {
    expect(archiveKey("2026-12-17")).toBe("archive/odds-history/2026/2026-12-17.jsonl.gz");
    expect(isArchiveDay("2026-12-17")).toBe(true);
    expect(isArchiveDay("2026-13-40")).toBe(false);
    expect(isArchiveDay("x'; drop")).toBe(false);
    expect(previousUtcDay(Date.parse("2026-12-18T00:30:00Z"))).toBe("2026-12-17");
  });

  it("writes gzipped JSONL with metadata and passes the UTC window to SQL", async () => {
    const calls: unknown[][] = [];
    const sql = (async (_q: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(values);
      return [{ history_id: 1, observed_at: new Date("2026-12-17T10:00:00Z"), odds: "1.85", provider: "sts" }];
    }) as any;
    const puts: Array<{ key: string; body: Uint8Array; options: any }> = [];
    const bucket = { put: async (key: string, body: Uint8Array, options: any) => { puts.push({ key, body, options }); } };
    const result = await archiveOddsHistoryDay(sql, bucket, "2026-12-17");
    expect(result).toMatchObject({ ok: true, rows: 1, key: "archive/odds-history/2026/2026-12-17.jsonl.gz" });
    expect(calls[0]).toEqual(["2026-12-17T00:00:00Z", "2026-12-18T00:00:00.000Z"]);
    expect(puts[0].options.customMetadata.rows).toBe("1");
    const text = await gunzip(puts[0].body);
    expect(JSON.parse(text.trim())).toEqual({ history_id: 1, observed_at: "2026-12-17T10:00:00.000Z", odds: "1.85", provider: "sts" });
  });

  it("never throws and never writes on query failure", async () => {
    const sql = (async () => { throw new Error("db down"); }) as any;
    let wrote = false;
    const result = await archiveOddsHistoryDay(sql, { put: async () => { wrote = true; } }, "2026-12-17");
    expect(result.ok).toBe(false);
    expect(wrote).toBe(false);
    expect(toJsonl([])).toBe("");
  });
});

import { pruneArchivedDay, pruneCandidateDays } from "./odds-archive";

describe("odds history retention", () => {
  it("only proposes days older than 30 full days", () => {
    const days = pruneCandidateDays(Date.parse("2027-01-10T01:00:00Z"), 3);
    expect(days).toEqual(["2026-12-10", "2026-12-09", "2026-12-08"]);
  });

  it("skips days without an archive and never calls SQL then", async () => {
    let called = false;
    const sql = (async () => { called = true; return []; }) as any;
    const result = await pruneArchivedDay(sql, { head: async () => null }, "2026-12-06");
    expect(result).toEqual({ day: "2026-12-06", ok: true, skipped: "no_archive" });
    expect(called).toBe(false);
  });

  it("passes the archived row count to the guarded DB function", async () => {
    const seen: unknown[][] = [];
    const sql = (async (_q: TemplateStringsArray, ...values: unknown[]) => { seen.push(values); return [{ deleted: "42" }]; }) as any;
    const result = await pruneArchivedDay(sql, { head: async () => ({ customMetadata: { rows: "3721" } }) }, "2026-12-06");
    expect(result).toEqual({ day: "2026-12-06", ok: true, deleted: 42 });
    expect(seen[0]).toEqual(["2026-12-06", 3721]);
  });

  it("reports DB guard errors without throwing", async () => {
    const sql = (async () => { throw new Error("retention_archive_incomplete"); }) as any;
    const result = await pruneArchivedDay(sql, { head: async () => ({ customMetadata: { rows: "1" } }) }, "2026-12-06");
    expect(result.ok).toBe(false);
  });
});
