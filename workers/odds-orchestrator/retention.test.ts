import { describe, expect, it, vi } from "vitest";
import { moveDay, retentionKey } from "./retention";

const DAY = "2026-12-07";
const row = (id: number, outcomes: number) => ({ payload: { id, outcomes: Array.from({ length: outcomes }, (_, i) => ({ id: i })) } });
function bucket(corrupt = false) {
  const files = new Map<string, Uint8Array>();
  return { files, put: async (k: string, v: Uint8Array) => { files.set(k, v); }, get: async (k: string) => {
    const v = files.get(k); if (!v) return null;
    if (corrupt) return { body: new Blob([new Uint8Array([1, 2, 3])]).stream() };
    return { body: new Blob([v as BlobPart]).stream() };
  } } as any;
}
function database(rows: unknown[], prune: (...a: unknown[]) => unknown = () => 5) {
  const prunes: unknown[][] = [];
  const sql = async (q: TemplateStringsArray, ...v: unknown[]) => {
    if (q.join("?").includes("retention_rows")) return rows as any;
    prunes.push(v); return [{ deleted: prune(...v) }] as any;
  };
  return { sql, prunes };
}

describe("przenoszenie danych do R2", () => {
  it("usuwa dopiero po policzeniu tego, co jest w pliku", async () => {
    const b = bucket(); const d = database([row(1, 2), row(2, 3)]);
    expect(await moveDay(d.sql, b, "unused_markets", DAY)).toMatchObject({ ok: true, deleted: 5 });
    expect(d.prunes).toEqual([["unused_markets", DAY, 2, 5]]);
    expect([...b.files.keys()]).toEqual([retentionKey("unused_markets", DAY)]);
  });
  it("uszkodzony plik lub niezgodność w bazie = nic nie znika i nie przerywa partii", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const d = database([row(1, 2)]);
    const b = bucket(); let reads = 0; const get = b.get;
    b.get = async (k: string) => (reads++ === 0 ? get(k) : { body: new Blob([new Uint8Array([1, 2, 3])]).stream() });
    expect((await moveDay(d.sql, b, "unused_markets", DAY)).ok).toBe(false);
    expect(d.prunes).toEqual([]);
    const m = database([row(1, 2)], () => { throw new Error("retention_archive_mismatch"); });
    expect(await moveDay(m.sql, bucket(), "unused_markets", DAY)).toMatchObject({ ok: false, error: "retention_archive_mismatch" });
  });
  it("nie nadpisuje wcześniejszego archiwum tego samego dnia i pomija puste dni", async () => {
    const b = bucket(); const d = database([row(1, 1)]);
    await moveDay(d.sql, b, "unused_markets", DAY); await moveDay(d.sql, b, "unused_markets", DAY);
    expect(b.files.size).toBe(2);
    expect(await moveDay(database([]).sql, b, "football_history", DAY)).toMatchObject({ ok: true, deleted: 0 });
    expect(b.files.size).toBe(2);
  });
});
