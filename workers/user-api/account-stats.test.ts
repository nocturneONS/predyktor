import { describe, expect, it } from "vitest";
import { accountStats, activityStats } from "./account-stats";

const R = { from: "2026-12-25", to: "2026-12-27", days: 3, before: "2026-12-22" };
const sql = (answers: Record<string, any[]>) => async (s: TemplateStringsArray) => answers[Object.keys(answers).find((k) => s.join("?").includes(k))!] ?? [];

describe("konta i aktywność (etap 10)", () => {
  it("liczy konta, nowe rejestracje i wzrost dzień po dniu", async () => {
    const d = await accountStats(sql({ "AS new_before": [{ total: 10, suspended: 1, staff: 2, premium: 3, earlier: 6, new_before: 1 }], "BETWEEN": [{ day: "2026-12-25", n: 1 }, { day: "2026-12-27", n: 3 }] }) as any, sql({ user_settings: [{ k: "pl", n: 9 }] }) as any, R);
    expect(d).toMatchObject({ total: 10, premium: 3, staff: 2, free: 5, new: 4, new_before: 1, languages: [{ k: "pl", n: 9 }] });
    expect(d.series).toEqual([{ day: "2026-12-25", new: 1, total: 7 }, { day: "2026-12-26", new: 0, total: 7 }, { day: "2026-12-27", new: 3, total: 10 }]);
  });
  it("oddziela kciuki z okresu od poprzedniego i sumuje je po sekcjach", async () => {
    const d = await activityStats(sql({ odds_votes: [{ day: "2026-12-23", section: "edge", vote: "up", n: 5 }, { day: "2026-12-26", section: "edge", vote: "up", n: 2 }], published_tip_reactions: [{ day: "2026-12-26", section: "tips", vote: "down", n: 1 }], referrals: [{ k: "pending", n: 1 }] }) as any, R);
    expect(d).toMatchObject({ votes: 3, votes_before: 5, sections: [{ k: "edge", n: 2, up: 2, down: 0 }, { k: "tips", n: 1, up: 0, down: 1 }], referrals: [{ k: "pending", n: 1 }] }); expect(d.series[1]).toEqual({ day: "2026-12-26", n: 3 });
  });
});
