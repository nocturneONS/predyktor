import { describe, expect, it } from "vitest";
import { tipStatisticsFromEvent, withTipStatistics } from "./tip-odds";

const mi = {
  tour: "WTA", ranking_date: "2026-12-14",
  head_to_head: { player_a_wins: 0, player_b_wins: 0, total_matches: 0, available: false, matches: [] },
  players: {
    a: { name: "A", ranking: { rank: 32 }, stats: null, form: [1, 2, 3, 4, 5, 6].map((i) => ({ result: "W", i })) },
    b: { name: "B", ranking: { rank: 137 }, stats: null, form: [] },
  },
};
const bucket = (events: any[]) => ({
  async get(key: string) {
    if (key === "current/manifest.json") return { text: async () => JSON.stringify({ files: { catalogue: "snapshots/x/catalogue.json" } }) };
    if (key === "snapshots/x/catalogue.json") return { text: async () => JSON.stringify({ events }) };
    return null;
  },
});

describe("tip statistics", () => {
  it("copies match intelligence and keeps five form entries", () => {
    const s = tipStatisticsFromEvent({ event_id: "e", match_intelligence: mi }) as any;
    expect(s.source).toBe("match_intelligence");
    expect(s.players.a.form).toHaveLength(6);
    expect(s.head_to_head.available).toBe(false);
    expect(tipStatisticsFromEvent({ event_id: "e", match_intelligence: null })).toBeNull();
  });
  it("adds statistics to manual and engine snapshots alike, never overwrites", async () => {
    const b = bucket([{ event_id: "e1", match_intelligence: mi }]);
    const added = await withTipStatistics(b, "e1", { odds: 1.8 });
    expect((added.statistics as any).players.b.ranking.rank).toBe(137);
    const kept = await withTipStatistics(b, "e1", { odds: 1.8, statistics: { own: true } });
    expect(kept.statistics).toEqual({ own: true });
    expect(await withTipStatistics(b, "missing", { odds: 2 })).toEqual({ odds: 2 });
    expect(await withTipStatistics(undefined, "e1", { odds: 2 })).toEqual({ odds: 2 });
  });
});
