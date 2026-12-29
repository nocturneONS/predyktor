import { describe, expect, it } from "vitest";
import { readRecentMinutes, weekMinutes, withWeekMinutes } from "./tip-odds";

const recent = { p1: [["2026-12-10", 96], ["2026-12-12", 61]], p2: [["2026-12-12", null]], p3: [[null, 90]], "?M. Obcy": [["2026-12-12", 61]] } as any;
const at = (d: string) => new Date(d + "T11:00:00Z"), who = (id: string | null, name = "Jan Kowalski") => ({ name, stats: { archive_id: id } });
describe("minuty na korcie z 7 dni wstecz od dziś (29.12.2026, 15:18)", () => {
  it("zmieniają się z każdym dniem", () => { expect(["11", "14", "16", "17", "18", "19"].map((d) => weekMinutes(recent, who("p1"), at("2026-12-" + d)))).toEqual([96, 157, 157, 61, 61, 0]); });
  it("bez dnia, czasu albo pewności, kto grał, nie ma liczby", () => { const d = at("2026-12-14"); expect([who("p2"), who("p3"), who("p9", "Marek Obcy"), who(null)].map((p) => weekMinutes(recent, p, d))).toEqual([null, null, null, null]); expect(weekMinutes(undefined, who("p1"), d)).toBeNull(); });
  it("zastępują zamrożoną liczbę, a stary eksport nie daje żadnej", async () => {
    const tip = { publication_snapshot: { statistics: { tour: "ATP", players: { a: { ...who("p1"), stats: { archive_id: "p1", minutes_7d: 500 } }, b: who("p2") } } } };
    expect(withWeekMinutes(tip, { ATP: recent }, at("2026-12-14")).publication_snapshot.statistics.players.a.stats.minutes_7d).toBe(157); expect(withWeekMinutes(tip, null).publication_snapshot.statistics.players.a.stats.minutes_7d).toBeNull();
    const bucket = { get: async () => ({ text: async () => JSON.stringify({ generated_at: "2026-12-14T00:00:00Z", recent_minutes: { ATP: recent } }) }) } as any;
    expect(await readRecentMinutes(bucket, at("2026-12-14"))).toEqual({ ATP: recent }); expect(await readRecentMinutes(bucket, at("2026-12-16"))).toBeNull();
  });
});
