import { describe, expect, it } from "vitest";
import form from "../shared/__fixtures__/nba-form.json";
import { gameValue, nbaTipStats, playerStat, playerStats } from "./nba-stats";
const sql = (async (_s: TemplateStringsArray, keys: string[]) => keys.filter((k) => k in form).map((k) => ({ key: k, ...(form as any)[k], view: (form as any)[k].stats.view }))) as any;
const g = (value: number, d = 1) => ["2026-12-" + String(d).padStart(2, "0"), "PHI", 1, 30, value, 10, 11, 2, 0, 1];
describe("statystyki NBA do typu (27.12.2026)", () => {
  it("mecz: cztery wskaźniki, forma z 10 meczów i mecze między drużynami", async () => {
    const s = await nbaTipStats(sql, { home_key: "MIN", away_key: "OKC" }, "NBA_WINNER", "home", null) as any;
    expect(s.kind).toBe("match"); expect(s.rows.map((r: any) => r.key)).toEqual(["ortg", "drtg", "efg", "reb"]); expect(s.rows[0].a).toHaveLength(2); expect(s.a.games).toHaveLength(10);
    expect(s.h2h.a + s.h2h.b).toBe(s.h2h.games.length); expect(s.a.games[0]).toMatchObject({ opp: "OKC", home: true, win: false, score: "107:114" });
    const old = await nbaTipStats((async (q: any, keys: string[]) => (await sql(q, keys)).map((r: any) => ({ ...r, view: { ...r.view, h2h: { OKC: [["2026-12-25", 1, 107, 114], ["2025-01-05", 0, 105, 113]] } } }))) as any, { home_key: "MIN", away_key: "OKC" }, "NBA_WINNER", "home", null) as any;
    expect(old.h2h).toEqual({ a: 0, b: 2, games: [{ date: "2026-12-25", home: true, score: "107:114" }, { date: "2025-01-05", home: false, score: "113:105" }] });
  });
  it("zawodnik: pokrycie linii w 10 meczach i wskaźniki dla punktów", async () => {
    const s = await nbaTipStats(sql, { home_key: "LAL", away_key: "PHI" }, "NBA_PLAYER_POINTS", "james lebron|over", 19.5) as any;
    expect(s).toMatchObject({ kind: "player", stat: "pts", side: "over", line: 19.5, player: { team: "PHI" }, opponent: { code: "LAL" } }); expect(s.rows.map((r: any) => r.key)).toEqual(["pts", "min", "usg", "fga"]);
    expect(s.games).toHaveLength(10); for (const x of s.games) expect(x.hit).toBe(x.value > 19.5); expect(s.covered).toBe(s.games.filter((x: any) => x.hit).length);
  });
  it("poniżej linii, linia całkowita, zakład łączony i double-double", () => {
    const view = { n: 3, s: { min: 30 }, l5: { min: 30 }, games: [g(20, 3), g(25, 2), g(8, 1)] }, p = { name: "X", team: "LAL", view };
    expect(playerStats(p, "pts", "under", 20, null, null).games.map((x) => x.hit)).toEqual([false, false, true]); // równo z linią to zwrot
    expect(gameValue(g(20), "pra")).toBe(41); expect(gameValue(g(20), "td")).toBe(1); expect(gameValue(g(8), "td")).toBe(0); expect(playerStats(p, "dd", "over", null, null, null).covered).toBe(3);
    expect(playerStats(p, "3pt", "over", 1.5, null, null).rows.find((r) => r.key === "cover")!.a).toEqual([100, 100]); expect(playerStat("NBA_PLAYER_3PT")).toBe("3pt"); expect(playerStat("NBA_WINNER")).toBeNull();
  });
  it("brak danych: typ bez statystyk", async () => { expect(await nbaTipStats((async () => []) as any, { home_key: "MIN", away_key: "OKC" }, "NBA_WINNER", "home", null)).toBeNull(); });
});
