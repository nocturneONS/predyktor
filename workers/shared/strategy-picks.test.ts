import { describe, expect, it } from "vitest";
import { STRATEGIES_KEY, limitStrategyPicks, readStrategyPicks, selectUpcomingStrategyPicks } from "./strategy-picks";

const now = new Date("2026-12-18T12:00:00Z");
const pick = (status: string, kickoff: string, zeus = true) => ({
  match: { status, kickoffUtc: kickoff, playerA: "A", playerB: "B" },
  ...(zeus ? { zeus: { odds: 1.9, oddsSource: "sts", selection: "A WIN" } } : {}),
});
const payload = {
  generated_at: "2026-12-18T11:00:00Z",
  allocations: {
    "1": pick("pending", "2026-12-18T15:00:00Z"),
    "2": pick("pending", "2026-12-18T13:00:00Z"),
    "3": pick("settled", "2026-12-18T14:00:00Z"),
    "4": pick("pending", "2026-12-18T10:00:00Z"),
    "5": pick("pending", "2026-12-18T16:00:00Z", false),
    "6": pick("pending", "2026-12-19T09:00:00Z"),
    "7": pick("pending", "2026-12-19T10:00:00Z"),
  },
};

describe("strategy picks", () => {
  it("keeps only upcoming pending picks with a selection, earliest first", () => {
    const result = selectUpcomingStrategyPicks(payload, now);
    expect(result.ok && result.picks.map((p) => p.id)).toEqual(["2", "1", "6", "7"]);
  });
  it("returns nothing from an export older than a day", () => {
    const result = selectUpcomingStrategyPicks({ ...payload, generated_at: "2026-12-17T10:00:00Z" }, now);
    expect(result.ok && result.picks).toEqual([]);
  });
  it("limits Free and leaves Premium unlimited", () => {
    const result = selectUpcomingStrategyPicks(payload, now);
    if (!result.ok) throw new Error("expected picks");
    expect(limitStrategyPicks(result.picks, 3).map((p) => p.id)).toEqual(["2", "1", "6"]);
    expect(limitStrategyPicks(result.picks, null)).toHaveLength(4);
  });
  it("reads the private object and fails closed when it is missing or broken", async () => {
    const bucket = (value: string | null) => ({ get: async (key: string) => (key === STRATEGIES_KEY && value != null ? { text: async () => value } : null) });
    expect(await readStrategyPicks(bucket(null), now)).toEqual({ ok: false, error: "strategy_export_missing" });
    expect(await readStrategyPicks(bucket("{"), now)).toEqual({ ok: false, error: "strategy_export_invalid" });
    const ok = await readStrategyPicks(bucket(JSON.stringify(payload)), now);
    expect(ok.ok).toBe(true);
  });
});
