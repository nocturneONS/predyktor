import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BillingSettleRpc } from "./settler";
import monitor from "./monitor";

const db = vi.hoisted(() => ({ calls: [] as Array<{ text: string; values: any[] }>, ledger: "" }));
vi.mock("@neondatabase/serverless", () => ({ neon: () => async (s: TemplateStringsArray, ...values: any[]) => { db.calls.push({ text: s.join("?"), values }); return [{ ledger: db.ledger }]; } }));
const env = (put: any) => ({ BILLING_SETTLER_DATABASE_URL: "postgres://a:b@ep-x.y/z", STAGING_NEON_EXPECTED_ENDPOINT_ID: "ep-x", DEPLOYMENT_ENV: "staging", LEDGER_BACKUP: put && { put } });
const settler = (put: any) => new BillingSettleRpc({} as any, env(put) as any);
beforeEach(() => { db.calls = []; db.ledger = '{"format":1,"amount":12345678901234567890123,"x":"zażółć"}'; });

describe("kopia księgi", () => {
  it("zapisuje dokładny tekst z bazy, z sumą kontrolną, i dopiero potem odnotowuje kopię", async () => {
    const put = vi.fn(async (..._a: any[]) => { expect(db.calls).toHaveLength(1); return {}; });
    const { key } = await settler(put).backup();
    const [name, packed, options] = put.mock.calls[0];
    expect(name).toBe(key); expect(key).toMatch(/^ledger\/\d{4}-\d\d\/\d{4}-\d\d-\d\dT\d{6}Z\.json\.gz$/);
    expect(gunzipSync(Buffer.from(packed)).toString()).toBe(db.ledger);
    const sha = createHash("sha256").update(Buffer.from(packed)).digest("hex");
    expect(options.sha256).toBe(sha); expect(options.onlyIf).toEqual({ etagDoesNotMatch: "*" });
    expect(db.calls[1].text).toContain("billing.record_backup"); expect(db.calls[1].values).toEqual([key, sha, packed.byteLength]);
  });
  it("nie odnotowuje kopii, której nie ma", async () => {
    await expect(settler(async () => null).backup()).rejects.toThrow("ledger_backup_exists");
    await expect(settler(async () => { throw new Error("r2"); }).backup()).rejects.toThrow("r2");
    await expect(settler(null).backup()).rejects.toThrow("ledger_backup_bucket_missing");
    db.ledger = ""; await expect(settler(async () => ({})).backup()).rejects.toThrow("ledger_export_empty");
    expect(db.calls.some((c) => c.text.includes("record_backup"))).toBe(false);
  });
  it("robi się po rozliczeniach, a jej awaria ich nie rusza", async () => {
    const seen: string[] = [], log = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = { WATCHER: { idFromName: () => 1, get: () => ({ reconcile: async () => { seen.push("reconcile"); } }) }, SETTLER: { settleDue: async () => { await Promise.resolve(); seen.push("settle"); }, backup: async () => { seen.push("backup"); throw new Error("r2"); } } };
    await monitor.scheduled({} as any, e as any);
    expect(seen.at(-1)).toBe("backup"); expect(seen).toHaveLength(3); expect(log.mock.calls[0][0]).toContain("billing_backup_failed"); log.mockRestore();
  });
});
