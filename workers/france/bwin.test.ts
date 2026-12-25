import { afterEach, describe, expect, it, vi } from "vitest";
import data from "./__fixtures__/bwin.json";
import { readPrices, toMatch } from "../shared/football";
import { nbaMatch, readNba } from "../shared/nba";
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
  it("Worker nie przyjmuje zapisu i nie zna obcych firm", async () => {
    const call = (p: string, method = "GET") => worker.fetch(new Request("https://x" + p, { method }), {});
    expect((await call("/bwin/football/sync", "POST")).status).toBe(401); expect((await call("/inna/football/discover")).status).toBe(404); expect((await call("/betclic/football/discover")).status).toBe(404);
    expect(await (await call("/bwin/football/discover")).json()).toMatchObject({ error: "bwin_fr: brak identyfikatora strony" });
  });
});
