import { describe, expect, it } from "vitest";
import { readPrices, toMatch } from "../shared/football";
import { nbaMatch, readNba } from "../shared/nba";
import { readNhl } from "../shared/nhl";
import { readTennis, tennisMatch } from "../shared/tennis-book";
import { moviMarkets, moviMatches, type Kind, type MoviMatch } from "./bet365";

type Q = [string, string, string | null, string | null, string | null, string | null, number, string?];
const m = (home: string, away: string, league: string, kickoff_utc: string, q: Q[]): MoviMatch => ({ id: "7", home, away, league, kickoff_utc, quotes: q.map(([group_id, market_id, label, side, line, handicap, odds_dec, n2]) => ({ group_id, market_id, label, side, line, handicap, odds_dec, n2 })) });
const now = Date.parse("2026-12-25T08:00:00Z"), view = (p: Array<{ pick: string; line?: number | null; price: number | null }>) => Object.fromEntries(p.map((x) => [x.pick + (x.line == null ? "" : "|" + x.line), x.price]));
const raw = (x: MoviMatch, k: Kind) => moviMatches([x], k)[0]!;
describe("bet365 przez MoviOdds", () => {
  it("piłka: tylko nasze ligi, linia 2,5", () => {
    const x = m("Aston Villa", "Leeds", "England Premier League", "2026-12-26T12:30:00Z", [["40", "40", "Aston Villa", null, null, null, 2.2, "1"], ["40", "40", "Draw", null, null, null, 3.6, "X"], ["40", "40", "Leeds", null, null, null, 3.1, "2"], ["981", "981", null, "Over", "2.5", "2.5", 1.8], ["981", "981", null, "Under", "2.5", "2.5", 2], ["10143", "10143", null, "Over", "2.5", "2.5", 1.85], ["10150", "10150", "Yes", null, null, null, 1.65], ["10150", "10150", "No", null, null, null, 2.1]]);
    expect(toMatch(raw(x, "football"), now)).toMatchObject({ league: "E0", start: "2026-12-26T12:30:00.000Z" }); expect(toMatch(raw({ ...x, league: "Algeria U20 League" }, "football"), now)).toBeNull(); expect(moviMatches([{ ...x, in_play: true }, { ...x, virtual: true }], "football")).toEqual([]);
    expect(view(readPrices(moviMarkets(x, "football"), raw(x, "football")).prices)).toEqual({ home: 2.2, draw: 3.6, away: 3.1, over25: 1.8, under25: 2, btts_yes: 1.65, btts_no: 2.1 });
  });
  it("NBA i NHL: strony po nazwie, podwójna szansa odpada", () => {
    const n = m("NY Knicks", "SA Spurs", "NBA", "2026-12-25T17:00:00Z", [["1453", "1453", "-5.5", "SA Spurs", "Line", "-5.5", 1.9434], ["1453", "1453", "+5.5", "NY Knicks", "Line", "+5.5", 1.8772], ["1453", "1454", "O 213.5", "Over", "Total", "213.5", 1.95], ["1453", "1454", "U 213.5", "Under", "Total", "213.5", 1.87], ["1453", "960", null, "SA Spurs", "To Win", null, 1.4762], ["1453", "960", null, "NY Knicks", "To Win", null, 2.75]]);
    expect(view(readNba(moviMarkets(n, "nba"), nbaMatch(raw(n, "nba"), now)!).prices)).toEqual({ home: 2.75, away: 1.4762, "hcp_home|5.5": 1.8772, "hcp_away|-5.5": 1.9434, "over|213.5": 1.95, "under|213.5": 1.87 });
    const h = m("FLA Panthers", "TB Lightning", "NHL", "2026-12-26T23:07:00Z", [["170038", "170038", "TB Lightning or Draw", null, null, null, 1.5, "1X"], ["972", "1530", "O 5.5", "Over", "Total", "5.5", 1.8], ["972", "1530", "U 5.5", "Under", "Total", "5.5", 2], ["972", "972", "+1.5", "TB Lightning", "Line", "+1.5", 1.4], ["972", "972", "-1.5", "FLA Panthers", "Line", "-1.5", 2.9], ["972", "973", null, "TB Lightning", "To Win", null, 2.05], ["972", "973", null, "FLA Panthers", "To Win", null, 1.8]]);
    expect(view(readNhl(moviMarkets(h, "nhl"), nbaMatch(raw(h, "nhl"), now, "nhl")!).prices)).toEqual({ home: 1.8, away: 2.05, "hcp_home|-1.5": 2.9, "hcp_away|1.5": 1.4, "over|5.5": 1.8, "under|5.5": 2 });
  });
  it("tenis: zwycięzca i gemy; debel, drużyny i ITF odpadają", () => {
    const x = m("Dino Prizmic", "Alexander Shevchenko", "United Cup", "2027-01-01T02:00:00Z", [["83", "83", "Dino Prizmic", null, null, null, 1.44], ["83", "83", "Alexander Shevchenko", null, null, null, 2.75], ["130107", "130107", null, "Under", "22.5", "22.5", 1.9], ["130107", "130107", null, "Over", "22.5", "22.5", 1.9], ["130104", "130104", "-2.5", "Dino Prizmic", "-2.5", null, 1.8]]);
    expect(tennisMatch(raw(x, "tennis"), now)).toMatchObject({ home: "Dino Prizmic", tournament: "United Cup" }); expect(view(readTennis(moviMarkets(x, "tennis")).prices)).toEqual({ home: 1.44, away: 2.75, "games_over|22.5": 1.9, "games_under|22.5": 1.9 });
    for (const y of [{ ...x, home: "Croatia", away: "Kazakhstan" }, { ...x, home: "Grande-Bretagne", away: "France" }, { ...x, league: "M15 Monastir" }, { ...x, league: "W35 Pune WD" }, { ...x, home: "A Smith/B Jones", away: "C Doe/D Roe", league: "ATP Brisbane" }]) expect(tennisMatch(raw(y, "tennis"), now), y.league + y.home).toBeNull();
  });
});
