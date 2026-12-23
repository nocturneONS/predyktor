import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isLeague, nbaMatch, teamCode } from "./nba";
import { nhlKind, readNhl } from "./nhl";
const M = { home_code: "FLA", away_code: "TBL" };
const m = (name: string, ...o: Array<[string | string[], number | null]>) => ({ name, outcomes: o.map(([l, odds]) => ({ labels: ([] as unknown[]).concat(l), odds })) });
const show = (x: any[]) => readNhl(x, M).prices.map((p) => `${p.pick}${p.line ?? ""}=${p.price}`).join(" ");
describe("NHL", () => {
  it("drużyny i liga; to samo miasto lub przydomek w NBA nie myli", () => {
    expect(["Columbus Blue Jackets", "Winnipeg Jets", "St. Louis Blues", "Toronto Maple Leafs", "Vegas Golden Knights", "Los Angeles Kings", "Utah Mammoth", "Boston Celtics"].map((n) => teamCode(n, "nhl"))).toEqual(["CBJ", "WPG", "STL", "TOR", "VGK", "LAK", "UTA", null]);
    expect(["NHL", "AHL", "NHL - Zakłady Sezonowe", "NHL Preseason", "NBA"].map((n) => isLeague(n, "nhl"))).toEqual([true, false, false, false, false]);
  });
  it("okno 5 dni, w NBA 3 dni", () => {
    const now = Date.parse("2026-12-23T17:00:00Z"), r = { id: "1", country: "USA", tournament: "NHL", start: "2026-12-26T23:07:00Z", home: "Florida Panthers", away: "Tampa Bay Lightning" };
    expect(nbaMatch(r, now, "nhl")).toMatchObject(M); expect(nbaMatch(r, now, "nba")).toBeNull();
  });
  it("STS: mecz 60 min, zwycięzca, handicap 1,5; rynki tercji i 1X2 z handicapem odpadają", () => {
    expect(show([m("Mecz", ["1", 2.3], ["X", 3.6], ["2", 2.7]), m("Handicap 1X2", ["1 (0:1)", 2.9], ["X (0:1)", 10], ["2 (0:1)", 1.6]), m("Handicap", ["1 (-1.5)", 2.9], ["2 (+1.5)", 1.4]), m("Handicap", ["1 (+1.5)", 1.33], ["2 (-1.5)", 3.25]), m("Handicap", ["1 (-0.5)", 2.3], ["2 (+0.5)", 1.57]),
      m("Zwycięzca meczu", ["1", 1.8], ["2", 1.95]), m("1. tercja - handicap", ["1 (-1.5)", 1.9], ["2 (+1.5)", 1.9]), m("Liczba goli", ["+5.5", 1.75], ["-5.5", 1.95])])).toBe("home=1.8 away=1.95 home60=2.3 draw60=3.6 away60=2.7 hcp_home-1.5=2.9 hcp_away1.5=1.4 over605.5=1.75 under605.5=1.95");
  });
  it("eFortuna: dogrywka i karne w nazwie; suma z dogrywką osobno od 60 minut", () => {
    expect(show([m("zwycięzca (z dogrywką i decydującym rz.karnym)", [["1", "Florida Panthers"], 1.78], [["2", "Tampa Bay Lightning"], 1.94]), m("Wynik meczu", [["1", "Florida Panthers"], 2.27], [["0", "Remis"], 3.75], [["2", "Tampa Bay Lightning"], 2.6]),
      m("handicap (z dogrywką i decydującym rz.karnym) -1.5", [["2 (+1.5)", "Tampa Bay Lightning (+1.5)"], 1.39], [["1 (-1.5)", "Florida Panthers (-1.5)"], 2.85]), m("handicap -1.5", [["1 (-1.5)", "Florida Panthers (-1.5)"], 2.86], [["2 (+1.5)", "Tampa Bay Lightning (+1.5)"], 1.38]),
      m("liczba goli (z dogrywką i decydującym rz.karnym)", ["Więcej niż 6.5", 2.1], ["Mniej niż 6.5", 1.7]), m("liczba goli", ["Więcej niż 5.5", 1.8], ["Mniej niż 5.5", 1.95])])).toBe("home=1.78 away=1.94 home60=2.27 draw60=3.75 away60=2.6 hcp_home-1.5=2.85 hcp_away1.5=1.39 over6.5=2.1 under6.5=1.7 over605.5=1.8 under605.5=1.95");
  });
  it("Betclic: wyłączenie dogrywki to 60 minut; pomylone strony handicapu odpadają", () => {
    expect(nhlKind("Wynik meczu (z wyłączeniem dogrywki)")).toEqual({ kind: "three", ot: false }); expect(nhlKind("Łączna liczba goli (z wyłączeniem dogrywki)")).toEqual({ kind: "total", ot: false }); expect(nhlKind("Florida Panthers liczba goli")).toBeNull();
    expect(show([m("Zwycięzca meczu", ["Florida Panthers", 1.74], ["Tampa Bay Lightning", 1.9]), m("Handicap", ["Florida Panthers -1,5", 1.4], ["Tampa Bay Lightning +1.5", 2.8])])).toBe("home=1.74 away=1.9");
  });
  it("ta sama lista bukmacherów co w NBA, tabele tylko nowe", () => {
    const t = readFileSync("wrangler.odds-orchestrator.toml", "utf8"), f = (k: string) => new RegExp(k + ' = "(.*)"').exec(t)![1]; expect(f("NHL_PROVIDERS")).toBe(f("NBA_PROVIDERS"));
    expect(readFileSync("migrations/20261223_nhl_odds.sql", "utf8")).not.toMatch(/nba_|football_|tennis_/);
  });
});
