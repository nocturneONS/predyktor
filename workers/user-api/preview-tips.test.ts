import { describe, expect, it } from "vitest";
import { previewTips } from "./preview-tips";
const now = new Date("2026-12-27T10:00:00Z");
const row = (id: string, sport: string) => ({ id, sport, status: "settled", scheduled_at: "2026-12-20T15:00:00Z", player_a: "A", player_b: "B", market_odds: { frozen: true, books: [1] }, publication_snapshot: { statistics: { tour: "WTA" } } });
describe("typy testowe dla admina (27.12.2026)", () => {
  it("po jednym z tenisa, NBA i NHL, z przyszłą datą i bez zmiany oryginałów", () => {
    const src = [row("fb9ba9f0-e80c-4214-ab74-6d3d7af92d38", "tennis"), row("539a9b2d-4273-4b14-9899-9154290a1d51", "nba")], copy = structuredClone(src), out = previewTips(src, now);
    expect(out.map((t) => t.sport)).toEqual(["tennis", "nba", "nhl", "nba", "nba", ...Array(6).fill("nba")]); expect(src).toEqual(copy);
    for (const t of out) { expect(t.preview).toBe(true); expect(t.id).toMatch(/^[0-9a-f-]{36}$/); expect(t.status).toBe("published"); expect(Date.parse(t.scheduled_at)).toBeGreaterThan(now.getTime()); expect(src.some((s) => s.id === t.id)).toBe(false); expect(t.market_odds.frozen).toBe(false); }
    expect(out[0]!.publication_snapshot.statistics.tour).toBe("WTA"); expect(out[2]!.market_odds.books).toHaveLength(6);
  });
  it("tenis dostaje breakpointy z archiwum, razem i na nawierzchni", () => {
    const src = { ...row("fb9ba9f0-e80c-4214-ab74-6d3d7af92d38", "tennis"), publication_snapshot: { statistics: { players: { a: { stats: { service_games_won_pct_last5: 76.5, by_surface: { Hard: {} } } }, b: { stats: {} } } } } }, st = previewTips([src], now)[0]!.publication_snapshot.statistics.players;
    expect(st.a.stats).toMatchObject({ minutes_7d: 316, bp_converted_pct_lifetime: 45.7, bp_faced_last5: 32 }); expect(st.a.stats.by_surface.Hard.bp_chances_lifetime).toBeGreaterThan(0); expect(st.b.stats.minutes_7d).toBe(326); expect(st.a.form[0]).toMatchObject({ date: "2026-12-19", exact: true });
  });
  it("bez dawnych typów zostają hokej i koszykówka, a po terminie nic", () => { expect(new Set(previewTips([], now).map((t) => t.sport))).toEqual(new Set(["nhl", "nba"])); expect(previewTips([], new Date("2026-12-30T10:00:00Z"))).toEqual([]); });
});
