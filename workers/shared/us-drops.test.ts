import { expect, it } from "vitest";
import { CODES } from "./nba";
import { buildUsDrops, readUsDrops, refreshUsDrops, TEAM_NAMES, type UsDropRow } from "./us-drops";
const NOW = Date.parse("2026-12-23T18:00:00Z");
const r = (provider: string, over: Partial<UsDropRow> = {}): UsDropRow => ({ league: "nba", id: provider, provider, start_at: "2026-12-24T00:30:00Z", home: "BOS", away: "MIA", pick: "home", line: null, open_line: null, price: 1.8, open_price: 2, changed_at: "x", ...over });
const three = (o: Partial<UsDropRow> = {}) => ["sts", "lvbet", "betclic"].map((p) => r(p, o));
it("trzech bukmacherów po 5%; różnica minut i ten sam skrót w NBA i NHL nie mylą", () => {
  const e = buildUsDrops([...three(), r("efortuna", { start_at: "2026-12-24T00:37:00Z", price: 1.7 }), ...three({ league: "nhl", away: "NYI" })], NOW);
  expect(e.map((x) => [x.sport, x.event_name, x.drops[0]!.bookmaker_count])).toEqual([["nba", "Boston Celtics - Miami Heat", 4], ["nhl", "Boston Bruins - New York Islanders", 3]]);
  expect(e[0]!.drops[0]).toMatchObject({ selection: "home", market: { canonical_market_id: "NBA_WINNER" }, best_drop: { provider: "efortuna" } });
});
it("zmieniona albo różna linia, remis, dwóch bukmacherów i rozpoczęty mecz to nie spadek", () => {
  expect(buildUsDrops(three({ pick: "hcp_home", line: -5.5, open_line: -3.5 }), NOW)).toEqual([]);
  expect(buildUsDrops(["sts", "lvbet", "betclic"].map((p, i) => r(p, { pick: "over", line: 220.5 + i, open_line: 220.5 + i })), NOW)).toEqual([]);
  expect(buildUsDrops(three({ pick: "draw60" }), NOW)).toEqual([]); expect(buildUsDrops(three().slice(1), NOW)).toEqual([]); expect(buildUsDrops(three({ start_at: "2026-12-23T17:00:00Z" }), NOW)).toEqual([]);
  expect(buildUsDrops(three({ pick: "hcp_away", line: 3.5, open_line: 3.5 }), NOW)[0]!.drops[0]!.market.canonical_line).toBe(3.5);
});
it("nazwy dla wszystkich drużyn; zapis i odczyt", async () => {
  for (const l of ["nba", "nhl"] as const) expect(Object.keys(TEAM_NAMES[l]).sort()).toEqual([...CODES[l]].sort());
  const m = new Map<string, string>(), b = { get: async (k: string) => (m.has(k) ? { text: async () => m.get(k)! } : null), put: async (k: string, v: string) => { m.set(k, v); } };
  expect(await refreshUsDrops(async () => three(), b, new Date(NOW))).toEqual({ matches: 1, drops: 1 }); expect(await readUsDrops(b, NOW)).toHaveLength(1); expect(await readUsDrops(b, NOW + 13 * 3600e3)).toEqual([]);
});
