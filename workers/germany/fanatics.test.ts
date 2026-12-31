import { describe, expect, it } from "vitest";
import { markets, matches, type Event, type Market } from "./fanatics";
import { readFootballBook } from "./test-util";
const mk = (outcomeType: string, probability: number | null, line?: number, periodType = "Full Game"): Market => ({ outcomeType, probability, line, periodType, tradeStatus: "TRADEABLE" });
const event = (home: string, away: string, m: Event["markets"], more = {}): Event => ({ id: "1", startTime: 1798740000000, status: "UPCOMING", matchupProps: { sideA: { name: away, homeAway: "AWAY" }, sideB: { name: home, homeAway: "HOME" } }, markets: m, ...more });
describe("Fanatics Markets (31.12.2026)", () => {
  const nba = event("Charlotte Hornets", "San Antonio Spurs", { moneyline: [mk("HOME", 0.225), mk("AWAY", 0.775), mk("HOME", 0.4, undefined, "1st Half")], spread: [mk("AWAY", 0.485, -9.5)], over_and_under: [mk("OVER", 0.52, 206.5)] });
  it("NBA: kurs to 1 / szansa, druga strona handicapu i sumy to dopełnienie", () => {
    expect(matches([{ event: nba, country: "USA", tournament: "NBA" }])).toEqual([{ id: "1", country: "USA", tournament: "NBA", start: "2026-12-31T18:00:00.000Z", home: "Charlotte Hornets", away: "San Antonio Spurs" }]);
    expect(markets(nba, "nba")).toEqual([
      { name: "Zwycięzca meczu z dogrywką", outcomes: [{ labels: ["1"], odds: 4.444 }, { labels: ["2"], odds: 1.29 }] },
      { name: "Liczba punktów z dogrywką", outcomes: [{ labels: ["Powyżej 206.5"], line: 206.5, odds: 1.923 }, { labels: ["Poniżej 206.5"], line: 206.5, odds: 2.083 }] },
      { name: "Handicap z dogrywką", outcomes: [{ labels: ["San Antonio Spurs (-9.5)"], odds: 2.062 }, { labels: ["Charlotte Hornets (+9.5)"], odds: 1.942 }] }]);
  });
  it("piłka: 1X2 i gole; strony, które się nie sumują, nie dają kursu", () => {
    const f = event("Leeds United FC", "Everton FC", { moneyline: [mk("AWAY", 0.195), mk("DRAW", 0.265), mk("HOME", 0.535)], over_and_under: [mk("OVER", 0.455, 2.5)], spread: [mk("HOME", 0.53, -0.5)] }), [m] = matches([{ event: f, country: "Anglia", tournament: "Premier League" }]);
    expect(readFootballBook(markets(f, "football"), m!)).toEqual({ home: 1.869, draw: 3.774, away: 5.128, over25: 2.198, under25: 1.835 });
    expect(markets(event("A", "B", { moneyline: [mk("HOME", 0.15), mk("AWAY", 0.485)] }), "nba")[0]!.outcomes.map((o) => o.odds)).toEqual([null, null]); expect(matches([{ event: { ...nba, status: "LIVE" }, country: "USA", tournament: "NBA" }])).toEqual([]);
  });
});
