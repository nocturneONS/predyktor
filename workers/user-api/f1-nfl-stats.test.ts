import { expect, it } from "vitest";
import { f1View, modelPrediction, tipStats, usPlayer } from "./tip-stats";
const o = { sport: "nfl", home: "Cincinnati Bengals", away: "Baltimore Ravens", home_key: "CIN", away_key: "BAL" };
it("zawodnik NFL: linia, pokrycie i średnie", () => {
  const g = (d: string, yds: number, rec: number) => [d, "PIT", 1, 0, 0, 0, 0, 0, 0, yds, rec, rec + 2], games = [g("2026-12-27", 100, 8), g("2026-12-20", 60, 5), g("2026-12-13", 86, 6)];
  const r = usPlayer({ name: "Ja'Marr Chase", team: "CIN", n: 3, games }, o, "rec_yds", "over", 85.5)!;
  expect(r).toMatchObject({ kind: "player", covered: 2, opponent: { code: "BAL" }, rows: [{ key: "rec_yds", a: [82, 82] }, { key: "rec", a: [6.3, 6.3] }, { key: "targets" }, { key: "cover", a: [66.7, 66.7] }] }); expect(r.games[1]).toMatchObject({ value: 60, hit: false });
  expect(usPlayer({ name: "x", team: "KC", n: 3, games }, o, "rec_yds", "over", 85.5)).toBeNull();
});
const d = (key: string, games: any[]) => ({ key, name: key, stats: { n: 2, team: "T", s: { fin: 3 }, l5: { fin: 2 }, games } });
it("Formuła 1: pojedynek liczy wspólne wyścigi, 0 to nieukończony", () => {
  const a = d("a", [["2026-12-06", "abu-dhabi", 1, 0], ["2026-11-29", "qatar", 4, 2], ["2026-11-22", "las-vegas", 3, 0]]), b = d("b", [["2026-12-06", "abu-dhabi", 2, 9], ["2026-11-29", "qatar", 3, 5], ["2026-11-22", "las-vegas", 9, 0]]);
  expect(f1View(a, b, false).h2h).toMatchObject({ a: 1, b: 1 }); expect(f1View(a, b, true).h2h).toMatchObject({ a: 2, b: 1 }); expect(f1View(a, null, false)).not.toHaveProperty("h2h");
});
it("Euroliga: wyniki, procent zwycięstw i bezpośrednie mecze", async () => {
  const view = (opp: string, f: number, a: number) => ({ n: 1, s: { epf: f, epa: a, won: f > a ? 100 : 0, etp: f + a }, l5: { epf: f, epa: a, won: f > a ? 100 : 0, etp: f + a }, games: [["2026-12-29", opp, 1, f, a]], h2h: { [opp]: f > a ? [1, 0, 0, [["2026-12-29", 1, f, a]]] : [0, 0, 1, [["2026-12-29", 0, f, a]]] } });
  const sql = (async () => [{ key: "RMA", name: "Real Madrid", view: view("OLY", 90, 80) }, { key: "OLY", name: "Olympiacos", view: view("RMA", 80, 90) }]) as any;
  const r = await tipStats(sql, { sport: "euroleague", home: "Real Madrid", away: "Olympiacos", home_key: "RMA", away_key: "OLY" }, "EUROLEAGUE_WINNER", "home", null);
  expect(r).toMatchObject({ kind: "match", sport: "euroleague", h2h: { a: 1, b: 0 } }); expect(r!.rows.map((x: any) => x.key)).toEqual(["epf", "epa", "won", "etp"]);
});
it("predykcja zawodnika nie ginie za predykcją drużyn, NFL i NHL (błąd z 30.12.2026)", async () => {
  const sql = (async () => [{ model: "m", predicted_at: "2026-12-30T09:00:00Z", mean: 2.4, x0: 0.5, step: 1, over_p: [0.9, 0.7, 0.4, 0.2] }]) as any;
  for (const [sport, market] of [["nfl", "NFL_PLAYER_REC"], ["nhl", "NHL_PLAYER_SHOTS"]] as const) {
    expect(await modelPrediction(sql, { ...o, sport, start_at: "2026-12-31T00:00:00Z" }, market, 2.5, "chase ja marr|over")).toMatchObject({ source: "players", limits: "player", rows: [{ key: "over", p: 0.4 }, { key: "under", p: 0.6 }] });
    expect(await modelPrediction(sql, { ...o, sport, start_at: "2026-12-31T00:00:00Z" }, market, null, "chase ja marr|over")).toBeNull();
  }
});
it("zawodnik NHL: strzały, gole, minuty i pokrycie linii", () => {
  const n = { ...o, sport: "nhl", home_key: "EDM", away_key: "CGY" }, games = [["2026-12-29", "SEA", 1, 1, 2, 3, 4, 21.5], ["2026-12-27", "VAN", 0, 0, 0, 0, 2, 19.1]];
  expect(usPlayer({ name: "Connor McDavid", team: "EDM", n: 2, games }, n, "shots", "over", 3.5)).toMatchObject({ sport: "nhl", covered: 1, rows: [{ key: "shots", a: [3, 3] }, { key: "goals", a: [0.5, 0.5] }, { key: "toi", a: [20.3, 20.3] }, { key: "cover", a: [50, 50] }] });
  expect(usPlayer({ name: "x", team: "EDM", n: 2, games }, n, "rec_yds", "over", 3.5)).toBeNull();
});
