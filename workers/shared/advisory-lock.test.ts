import { describe, expect, it } from "vitest";
import { withAdvisoryXactLock } from "./advisory-lock";

describe("withAdvisoryXactLock", () => {
  it("holds the lock inside a transaction and commits the operation", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ locked: true }] };
        return { rows: [] };
      },
    } as any;

    const result = await withAdvisoryXactLock(client, 20261205, 73, async () => "saved");

    expect(result).toEqual({ locked: true, value: "saved" });
    expect(calls[0]).toBe("BEGIN");
    expect(calls[1]).toContain("pg_try_advisory_xact_lock");
    expect(calls.at(-1)).toBe("COMMIT");
  });

  it("rolls back and reports a busy lock without running the operation", async () => {
    const calls: string[] = [];
    let ran = false;
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ locked: false }] };
        return { rows: [] };
      },
    } as any;

    const result = await withAdvisoryXactLock(client, 20261205, 73, async () => {
      ran = true;
      return "unexpected";
    });

    expect(result).toEqual({ locked: false });
    expect(ran).toBe(false);
    expect(calls.at(-1)).toBe("ROLLBACK");
  });

  it("rolls back when the protected operation fails", async () => {
    const calls: string[] = [];
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ locked: true }] };
        return { rows: [] };
      },
    } as any;

    await expect(withAdvisoryXactLock(client, 20261205, 73, async () => {
      throw new Error("write failed");
    })).rejects.toThrow("write failed");
    expect(calls.at(-1)).toBe("ROLLBACK");
  });
});
