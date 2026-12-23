import { expect, it } from "vitest";
import { buildFootballDrops, readFootballDrops, refreshFootballDrops, type FootballDropRow } from "./football-drops";
const NOW = Date.parse("2026-12-23T16:00:00Z");
const o = (open: number, price: number) => ({ open, price, at: null });
const row = (provider: string, odds: FootballDropRow["odds"], over = {}): FootballDropRow => ({ id: provider + "1", provider, league: "E1", start_at: "2026-12-26T15:00:00Z", home: "Bolton", away: "Burnley", home_team: "Bolton", away_team: "Burnley", odds, ...over });
it("trzech bukmacherów po co najmniej 5%, największy spadek pierwszy, remis pominięty", () => {
  const d = (p: string, x: number) => row(p, { home: o(2, x), draw: o(4, 3), over25: o(2, 1.9) });
  const e = buildFootballDrops([d("sts", 1.8), d("superbet", 1.9), d("lvbet", 1.86), d("betclic", 1.95)], NOW);
  expect(e).toHaveLength(1); expect(e[0]).toMatchObject({ sport: "football", event_id: "superbet1", home_player: "Bolton", tournament_name: "E1" });
  expect(e[0].drops.map((x) => [x.selection, x.bookmaker_count, x.best_drop.provider])).toEqual([["home", 3, "sts"], ["over25", 4, "sts"]]);
});
it("dwóch bukmacherów, wzrost kursu, rozpoczęty mecz i inny dzień to nie spadek", () => {
  const x = { home: o(2, 1.8) };
  expect(buildFootballDrops([row("sts", x), row("lvbet", x), row("betclic", { home: o(1.8, 2) })], NOW)).toEqual([]);
  expect(buildFootballDrops(["sts", "lvbet", "betclic"].map((p) => row(p, x, { start_at: "2026-12-23T15:00:00Z" })), NOW)).toEqual([]);
  expect(buildFootballDrops([row("sts", x), row("lvbet", x), row("betclic", x, { start_at: "2027-03-01T15:00:00Z" })], NOW)).toEqual([]);
});
it("zapis i odczyt; stary plik pominięty", async () => {
  const m = new Map<string, string>(), b = { get: async (k: string) => (m.has(k) ? { text: async () => m.get(k)! } : null), put: async (k: string, v: string) => { m.set(k, v); } };
  expect(await readFootballDrops(b, NOW)).toEqual([]);
  expect(await refreshFootballDrops(async () => ["sts", "lvbet", "betclic"].map((p) => row(p, { away: o(3, 2.7) })), b, new Date(NOW))).toEqual({ matches: 1, drops: 1 });
  expect(await readFootballDrops(b, NOW)).toHaveLength(1); expect(await readFootballDrops(b, NOW + 13 * 3600e3)).toEqual([]);
});
