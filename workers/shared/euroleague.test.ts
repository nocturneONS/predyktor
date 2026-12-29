import { describe, expect, it } from "vitest";
import { CODES, isLeague, nbaMatch, teamCode } from "./nba";
import { readNfl } from "./nfl";
const e = (n: string) => teamCode(n, "euroleague");
describe("Euroliga (29.12.2026)", () => {
  it("klub poznajemy mimo sponsora, miasta i polskiej nazwy", () => {
    const names: Record<string, string> = { "LDLC ASVEL Villeurbanne": "ASV", "FC Barcelona": "BAR", "Kosner Baskonia": "BAS", "Saski Baskonia Vitoria": "BAS", "Bayern Monachium": "BAY", "Beşiktaş Fuzul": "BES", "Crvena zvezda Meridianbet": "CZV", "KK Crvena Zvezda Belgrad": "CZV", "C. Zvezda": "CZV", "CZ Belgrad": "CZV", "Real M.": "RMA", "Dubai Basketball": "DUB", "Anadolu Efes Stambuł": "EFS", "Fenerbahçe Tarfin": "FEN", "Hapoel IBI Tel Aviv": "HTA", "Hapoel Tel Awiw": "HTA",
      "EA7 Emporio Armani Milano": "MIL", "Olimpia Mediolan": "MIL", "Armani Olimpia Milan": "MIL", "Maccabi Rapyd Tel Aviv": "MTA", "Olympiacos Pireus": "OLY", "Olympiakos BC": "OLY", "Panathinaikos AKTOR Ateny": "PAO", "Paris Basketball": "PRS", "Partizan Mozzart Bet": "PTZ", "Real Madryt": "RMA", "Valencia Basket": "VAL", "Virtus Bologna": "VIR", "Virtus Segafredo Bologna": "VIR", "Žalgiris Kaunas": "ZAL", "Zalgiris Kowno": "ZAL" };
    for (const [n, c] of Object.entries(names)) expect([n, e(n)]).toEqual([n, c]);
    expect(new Set(Object.values(names))).toEqual(CODES.euroleague); expect(CODES.euroleague.size).toBe(20);
    for (const n of ["Hapoel Jerozolima", "Legia Warszawa", "Milwaukee Bucks", "Real"]) expect([n, e(n)]).toEqual([n, null]);
  });
  it("tylko męska Euroliga", () => {
    for (const n of ["Euroliga", "Euroleague", "Europa Euroliga", "Euroliga 2026/27", "Turkish Airlines Euroleague", "Euroliga - Play-off", "Euroliga - sezon zasadniczy"]) expect([n, isLeague(n, "euroleague")]).toEqual([n, true]);
    for (const n of ["Euroliga kobiet", "Euroleague Women", "EuroCup", "eEuroliga", "NBA", "Euroliga - zwycięzca"]) expect([n, isLeague(n, "euroleague")]).toEqual([n, false]);
    expect(isLeague("Euroliga", "nba")).toBe(false);
  });
  it("mecz i trzy rynki z dogrywką", () => {
    const now = Date.parse("2026-12-29T20:00:00Z"), m = nbaMatch({ id: "7", country: "Europa", tournament: "Euroliga", start: "2027-01-05T19:00:00Z", home: "Real Madryt", away: "Partizan Belgrad" }, now, "euroleague")!;
    expect([m.home_code, m.away_code]).toEqual(["RMA", "PTZ"]);
    const o = (...x: Array<[string, number]>) => x.map(([l, odds]) => ({ labels: [l], odds })), r = readNfl([{ name: "Zwycięzca meczu (z dogrywką)", outcomes: o(["Real Madryt", 1.35], ["Partizan Belgrad", 3.1]) }, { name: "Handicap (z dogrywką)", outcomes: o(["Real Madryt (-7.5)", 1.9], ["Partizan Belgrad (7.5)", 1.88]) }, { name: "Liczba punktów (z dogrywką)", outcomes: o(["Powyżej 168.5", 1.87], ["Poniżej 168.5", 1.9]) }, { name: "Liczba punktów Real Madryt", outcomes: o(["Powyżej 88.5", 1.87], ["Poniżej 88.5", 1.9]) }] as any, m, "euroleague");
    expect(r.prices).toEqual([{ pick: "home", line: null, price: 1.35 }, { pick: "away", line: null, price: 3.1 }, { pick: "hcp_home", line: -7.5, price: 1.9 }, { pick: "hcp_away", line: 7.5, price: 1.88 }, { pick: "over", line: 168.5, price: 1.87 }, { pick: "under", line: 168.5, price: 1.9 }]);
  });
});
