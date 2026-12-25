import { describe, expect, it } from "vitest";
import { readTennis } from "../shared/tennis-book";
import { betclicTennisMarkets, unibetTennisMarkets, winamaxTennisMarkets } from "./tennis-map";
import type { UnibetMarket } from "./unibet-page";
import type { WinamaxState } from "./winamax-page";

const view = (p: Array<{ pick: string; line?: number | null; price: number }>) => Object.fromEntries(p.map((x) => [x.pick + (x.line == null ? "" : "|" + x.line), x.price]));
describe("tenis francuskich bukmacherów, nazwy z żywej oferty 25.12.2026", () => {
  it("Winamax: numery rynków i kody; sety i gemy gracza odpadają", () => {
    let id = 0; const s = { matches: {}, bets: {}, outcomes: {}, odds: {} } as WinamaxState;
    const bet = (marketId: number, sv: string, outs: Array<[string, string, number]>) => { const b = ++id; s.bets[b] = { betId: b, matchId: 7, marketId, specialBetValue: sv, available: true, betTitle: "", outcomes: outs.map(([label, code, o]) => { const k = ++id; s.outcomes[k] = { label, code, available: true }; s.odds[k] = o; return k; }) }; };
    bet(186, "type=prematch", [["D. Prizmic", "1", 1.46], ["A. Shevchenko", "2", 2.45]]); bet(189, "total=22.5", [["Plus de 22,5", "over", 1.72], ["Moins de 22,5", "under", 1.74]]); bet(204, "setnr=1|total=22.5", [["Plus", "over", 9], ["Moins", "under", 1.02]]); bet(191, "total=12.5", [["Plus", "over", 1.9], ["Moins", "under", 1.5]]);
    bet(314, "total=2.5", [["Plus de 2,5", "over", 2.1], ["Moins de 2,5", "under", 1.44]]); bet(188, "hcp=1.5", [["D. Prizmic +1.5", "no", 1.13], ["A. Shevchenko -1.5", "yes", 3.75]]); bet(188, "hcp=-1.5", [["D. Prizmic -1.5", "yes", 2], ["A. Shevchenko +1.5", "no", 1.5]]);
    bet(199, "variant=sr:correct_score:bestof:3", [["2 - 0", "2:0", 2], ["2 - 1", "2:1", 3.35], ["1 - 2", "1:2", 4.5], ["0 - 2", "0:2", 3.75]]);
    expect(view(readTennis(winamaxTennisMarkets(s, "7")).prices)).toEqual({ home: 1.46, away: 2.45, "games_over|22.5": 1.72, "games_under|22.5": 1.74, "sets_over|2.5": 2.1, "sets_under|2.5": 1.44, "sets_hcp_home|-1.5": 2, "sets_hcp_away|1.5": 1.5, "sets_hcp_home|1.5": 1.13, "sets_hcp_away|-1.5": 3.75, score_2_0: 2, score_2_1: 3.35, score_1_2: 4.5, score_0_2: 3.75 });
  });
  it("Betclic: nazwiska z akcentami, handicap setów słownie", () => {
    const m = { home: "Dino Prižmić", away: "Alexander Shevchenko" }, r = (name: string, ...o: Array<[string, number]>) => ({ name, outcomes: o.map(([l, odds]) => ({ labels: [l], odds })) });
    expect(view(readTennis(betclicTennisMarkets([r("Vainqueur du match", [m.home, 1.45], [m.away, 2.44]), r("Nombre total de jeux", ["+ de 22,5", 1.8], ["- de 22,5", 1.75]), r("1er set - Nombre total de jeux", ["+ de 12,5", 3], ["- de 12,5", 1.2]), r("Nombre de sets", ["+ de 2,5", 2.18], ["- de 2,5", 1.47]),
      r("Score final (sets)", ["2 - 0", 2.08], ["0 - 2", 3.85], ["2 - 1", 3.45], ["1 - 2", 4.6]), r("Écart de sets", [m.home + " gagne de 2 ou +", 2.08], [m.away + " ne perd pas ou perd de 1 exactement", 1.54], [m.home + " ne perd pas ou perd de 1 exactement", 1.17], [m.away + " gagne de 2 ou +", 3.85])], m)).prices))
      .toEqual({ home: 1.45, away: 2.44, "games_over|22.5": 1.8, "games_under|22.5": 1.75, "sets_over|2.5": 2.18, "sets_under|2.5": 1.47, "sets_hcp_home|-1.5": 2.08, "sets_hcp_away|1.5": 1.54, "sets_hcp_home|1.5": 1.17, "sets_hcp_away|-1.5": 3.85, score_2_0: 2.08, score_0_2: 3.85, score_2_1: 3.45, score_1_2: 4.6 });
  });
  it("Unibet: tylko rynki całego meczu; niepełny dokładny wynik odpada", () => {
    const m = { home: "D.Prizmic", away: "A.Shevchenko" }, r = (name: string, period: string, ...o: Array<[string, string]>): UnibetMarket => ({ name, period, outcomes: o.map(([label, odds]) => ({ label, odds })) });
    expect(view(readTennis(unibetTennisMarkets([r("Face à Face", "Match", [m.home, "1,39"], [m.away, "2,25"]), r("Plus / Moins Jeux", "Match", ["Plus 22,5", "1,60"], ["Moins 22,5", "1,60"]), r("Plus / Moins Jeux", "1er Set", ["Plus 12,5", "3,00"], ["Moins 12,5", "1,15"]), r("Nombre de sets dans le match", "Match", ["2 sets", "1,40"], ["3 sets", "2,10"]),
      r("Ecart de Sets", "Match", [m.home + " [-1,5]", "1,90"], [m.away + " [+1,5]", "1,44"]), r("Score Exact", "Match", ["2 - 0", "1,90"], ["0 - 2", "3,55"], ["2 - 1", "3,20"])], m)).prices))
      .toEqual({ home: 1.39, away: 2.25, "games_over|22.5": 1.6, "games_under|22.5": 1.6, "sets_over|2.5": 2.1, "sets_under|2.5": 1.4, "sets_hcp_home|-1.5": 1.9, "sets_hcp_away|1.5": 1.44 });
  });
  it("Unibet: gemy i różnica setów bez podpisu okresu, ale nie z pojedynczego seta", () => {
    const m = { home: "D.Prizmic", away: "A.Shevchenko" }, r = (name: string, period: string, ...o: Array<[string, string]>): UnibetMarket => ({ name, period, outcomes: o.map(([label, odds]) => ({ label, odds })) });
    const games: Array<[string, string]> = [["Plus 21,5", "1,42"], ["Moins 21,5", "1,84"]];
    expect(unibetTennisMarkets([r("Plus / Moins Jeux", "", ...games), r("Ecart de sets", "", [m.home + " [-1,5]", "1,90"], [m.away + " [+1,5]", "1,44"])], m as any)).toHaveLength(2);
    expect(unibetTennisMarkets([r("Plus / Moins Jeux", "1er Set", ...games), r("Face à Face", "", [m.home, "1,39"], [m.away, "2,25"])], m as any)).toEqual([]);
  });
});
