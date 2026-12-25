import { afterEach, describe, expect, it, vi } from "vitest";
import data from "./__fixtures__/bwin.json";
import { readPrices, toMatch } from "../shared/football";
import { nbaMatch, readNba } from "../shared/nba";
import { readNhl } from "../shared/nhl";
import { bwinMarkets, bwinMatches, side, type BwinFixture } from "./bwin";
import worker from "./index";

const football = data.football as unknown as BwinFixture[], nba = data.nba as unknown as BwinFixture[], now = Date.parse("2026-12-25T08:00:00Z");
afterEach(() => vi.unstubAllGlobals());
describe("bwin.fr", () => {
  it("piłka: komplet siedmiu kursów z samej listy", () => {
    const m = bwinMatches(football); expect(m).toHaveLength(2);
    for (const [i, raw] of m.entries()) {
      expect(["E0", "F1"]).toContain(toMatch(raw, now, 30 * 86400e3)?.league);
      const r = readPrices(bwinMarkets(football[i]!, "football"), raw); expect(r.prices.map((p) => p.pick).sort()).toEqual(["away", "btts_no", "btts_yes", "draw", "home", "over25", "under25"]); expect(r.ambiguous).toEqual([]);
    }
  });
  it("NBA: goście zapisani pierwsi, a strony się nie mylą; kurs 1,00 odpada", () => {
    const m = nbaMatch(bwinMatches(nba)[0]!, now)!; expect(m).toMatchObject({ home_code: "NYK", away_code: "SAS" });
    const p = Object.fromEntries(readNba(bwinMarkets(nba[0]!, "nba"), m).prices.map((x) => [x.pick, [x.line, x.price]]));
    expect(p).toEqual({ home: [null, 2.7], away: [null, 1.47], hcp_home: [5.5, 1.73], hcp_away: [-5.5, 1.8], over: [213.5, 1.77], under: [213.5, 1.75], q1_hcp_home: [1.5, 1.75], q1_hcp_away: [-1.5, 1.78], q1_over: [55.5, 1.8], q1_under: [55.5, 1.71] });
    expect(readNba(bwinMarkets(nba[1]!, "nba"), { home_code: "TOR", away_code: "NOP" }).prices).toEqual([]);
  });
  it("strony z tytułu, gdy uczestnicy nie są oznaczeni", () => {
    const f = (name: string, types: Array<string | undefined> = [undefined, undefined]) => ({ ...nba[0]!, name: { value: name }, participants: [{ name: { value: "Tampa Bay Lightning" }, properties: { type: types[0] } }, { name: { value: "Florida Panthers" }, properties: { type: types[1] } }] }) as BwinFixture;
    expect([side(f("Tampa Bay Lightning chez Florida Panthers"), "HomeTeam"), side(f("Tampa Bay Lightning chez Florida Panthers"), "AwayTeam")]).toEqual(["Florida Panthers", "Tampa Bay Lightning"]);
    expect(side(f("Tampa Bay Lightning - Florida Panthers"), "HomeTeam")).toBe("Tampa Bay Lightning"); expect(side(f("Coś innego"), "HomeTeam")).toBe(""); expect(side(f("Obcy - Florida Panthers"), "HomeTeam")).toBe("");
  });
  it("NHL w starszym zapisie: zwycięzca z dogrywką i wynik 60 minut", () => {
    const r = (name: string, odds: number, visibility = "Visible") => ({ name: { value: name }, odds, visibility }), T = "Tampa Bay Lightning", F = "Florida Panthers";
    const f = { ...nba[0]!, name: { value: `${T} chez ${F}` }, participants: [{ name: { value: T } }, { name: { value: F } }], optionMarkets: [], games: [{ name: { value: "1 2 (prol. et TAB inclus)" }, templateId: 5612, results: [r(T, 1.85), r(F, 1.72)] }, { name: { value: "1X2 (temps réglementaire)" }, templateId: 51, results: [r(T, 2.45), r("X", 3.7), r(F, 2.25)] }, { name: { value: "Autre" }, templateId: 9, results: [r(T, 5)] }] } as BwinFixture;
    const short = { ...f, games: [{ name: { value: "1 2" }, templateId: 5612, results: [r("1", 1.85), r("2", 1.72)] }] } as BwinFixture;
    expect(readNhl(bwinMarkets(short, "nhl"), { home_code: "FLA", away_code: "TBL" }).prices.map((p) => [p.pick, p.price])).toEqual([["home", 1.72], ["away", 1.85]]);
    expect(Object.fromEntries(readNhl(bwinMarkets(f, "nhl"), { home_code: "FLA", away_code: "TBL" }).prices.map((p) => [p.pick, p.price]))).toEqual({ home: 1.72, away: 1.85, home60: 2.25, draw60: 3.7, away60: 2.45 });
  });
  it("Worker nie przyjmuje zapisu i nie zna obcych firm", async () => {
    const call = (p: string, method = "GET") => worker.fetch(new Request("https://x" + p, { method }), {});
    expect((await call("/bwin/football/sync", "POST")).status).toBe(401); expect((await call("/inna/football/discover")).status).toBe(404); expect((await call("/betclic/football/discover")).status).toBe(404);
    expect(await (await call("/bwin/football/discover")).json()).toMatchObject({ error: "bwin_fr: brak identyfikatora strony" });
  });
});
