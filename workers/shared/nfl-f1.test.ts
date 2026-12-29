import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOffers, type OddsRow } from "../user-api/sport-tips";
import { indexF1 } from "../sts/f1";
import { f1Nodes } from "../betfan/f1";
import { driverId, DRIVERS, f1Event, f1Kind, readF1, teamId, validF1Refs } from "./f1";
import { buildF1Drops, buildF1Offers, type F1Row } from "./f1-offers";
import { CODES, isLeague, nbaMatch, teamCode, validNbaRefs } from "./nba";
import { nflKind, readNfl } from "./nfl";
import { TEAM_NAMES } from "./us-drops";
const m = (name: string, ...o: Array<[string | string[], number | null]>) => ({ name, outcomes: o.map(([l, odds]) => ({ labels: ([] as unknown[]).concat(l), odds })) });
const M = { home_code: "CIN", away_code: "BAL" }, show = (x: any[]) => readNfl(x, M).prices.map((p) => `${p.pick}${p.line ?? ""}=${p.price}`).join(" ");
describe("NFL", () => {
  it("drużyny: pełna nazwa, samo miasto (Fortuna), dawna nazwa; NCAA i Nowy Jork bez przydomka odpadają", () => {
    expect(["Cincinnati Bengals", "NY Giants", "NY Jets", "LA Rams", "San Francisco", "Oakland Raiders", "Green Bay", "Kansas City", "New York", "Georgia Bulldogs", "Atlanta Falcons "].map((n) => teamCode(n, "nfl"))).toEqual(["CIN", "NYG", "NYJ", "LA", "SF", "LV", "GB", "KC", null, null, "ATL"]);
    expect(CODES.nfl.size).toBe(32); expect(Object.keys(TEAM_NAMES.nfl).sort()).toEqual([...CODES.nfl].sort()); for (const [c, n] of Object.entries(TEAM_NAMES.nfl)) expect(teamCode(n, "nfl")).toBe(c);
    expect(["NFL", "NFL - Zakłady Sezonowe", "NCAA FBS", "NFL 2026/27"].map((n) => isLeague(n, "nfl"))).toEqual([true, false, false, true]);
    expect(nbaMatch({ id: "1", country: "USA", tournament: "NFL", start: 1799111700000, home: "Green Bay", away: "Houston" }, 1799111700000 - 6 * 86400e3, "nfl")).toMatchObject({ home_code: "GB", away_code: "HOU" });
    expect(validNbaRefs([{ id: "1", start: "2027-01-03T18:00:00Z", home: "GB", away: "HOU", home_code: "GB", away_code: "HOU" }], "nfl")).toHaveLength(1);
  });
  it("BETFAN: rynki z dogrywką, najrówniejsza linia; wynik 60 minut, połowy i kwarty odpadają", () => {
    expect(show([m("Mecz", ["Cincinnati Bengals", 1.28], ["X", 17.5], ["Baltimore Ravens", 4.3]), m("Zwycięzca meczu (z dogrywką)", ["Cincinnati Bengals", 1.23], ["Baltimore Ravens", 4]), m("Liczba punktów (z dogrywką)", ["Poniżej 51.5", 1.88], ["Powyżej 51.5", 1.82]), m("1. kwarta - liczba punktów", ["Poniżej 10.5", 1.67], ["Powyżej 10.5", 2.1]),
      m("1. połowa - zakład bez remisu (remis=zwrot)", ["Cincinnati Bengals", 1.3], ["Baltimore Ravens", 3.15]), m("Handicap -10.5 (z dogrywką)", ["Cincinnati Bengals (-10.5)", 2.05], ["Baltimore Ravens (+10.5)", 1.7]), m("Handicap -8.5 (z dogrywką)", ["Cincinnati Bengals (-8.5)", 1.85], ["Baltimore Ravens (+8.5)", 1.87])]))
      .toBe("home=1.23 away=4 hcp_home-8.5=1.85 hcp_away8.5=1.87 over51.5=1.82 under51.5=1.88");
  });
  it("Fortuna: „razem z dogrywką” w nazwie; suma jednej drużyny to inny zakład; cała linia zostaje", () => {
    expect(["Zwyciestwo razem z dogrywką", "handicap razem z dogrywką -3", "liczba punktów razem z dogrywką 42.5", "Pittsburgh liczba punktów razem z dogrywką 19.5", "1.połowa: liczba punktów 21.5", "Wynik meczu"].map(nflKind)).toEqual(["winner", "handicap", "total", null, null, "winner"]);
    expect(show([m("handicap razem z dogrywką", [["1 (-3)", "Cincinnati (-3)"], 1.9], [["2 (+3)", "Baltimore (+3)"], 1.9])])).toBe("hcp_home-3=1.9 hcp_away3=1.9");
  });
  it("oferta do typów: nazwy, dzień meczu w USA i opis zakładu", () => {
    const row = (provider: string, price: number): OddsRow => ({ provider, id: provider + "1", home_key: "CIN", away_key: "BAL", start_at: "2027-01-01T01:15:00Z", prices: [{ provider, pick: "home", line: null, price, open_line: null, open_price: price }, { provider, pick: "hcp_home", line: -8.5, price: 1.9, open_line: -8.5, open_price: 1.9 }] });
    const [o] = buildOffers("nfl", [row("sts", 1.25), row("lvbet", 1.22)]); expect(o).toMatchObject({ sport: "nfl", match_key: "CIN|BAL|2026-12-31", league: "NFL", home: "Cincinnati Bengals" });
    expect(o!.markets.map((x) => [x.market_key, x.selections[0]!.label])).toEqual([["NFL_WINNER", "Cincinnati Bengals wygra"], ["NFL_HANDICAP", "Cincinnati Bengals −8,5"]]);
  });
});
describe("Formuła 1", () => {
  const D = (n: number) => DRIVERS.slice(0, n).map((d, i): [string, number] => [d.replace("-jr", "").replace("-", " "), 3 + i]);
  it("kierowcy i zespoły w pisowni bukmacherów", () => {
    expect(["Max Verstappen (NED)", "M. Verstappen", "Verstappen Max", "Verstappen", "Andrea Kimi Antonelli", "Nico Hülkenberg", "Carlos Sainz Jr.", "Jos Verstappen", "Mick Schumacher", "Alex Albon", "Arvid Lindbald"].map(driverId)).toEqual(["max-verstappen", "max-verstappen", "max-verstappen", "max-verstappen", "kimi-antonelli", "nico-hulkenberg", "carlos-sainz-jr", null, null, "alexander-albon", "arvid-lindblad"]);
    expect(["Red Bull", "Racing Bulls", "Haas Ferrari", "Aston Martin", "Lewis Hamilton", "Lotus"].map(teamId)).toEqual(["red-bull", "racing-bulls", "haas", "aston-martin", null, null]);
    for (const d of DRIVERS) expect(driverId(d.replace(/-/g, " "))).toBe(d);
  });
  it("wyścig, sezon i to, czego nie bierzemy", () => {
    const now = Date.parse("2026-12-29T12:00:00Z"), k = (text: string, start = "2027-03-14T15:00:00Z") => f1Event({ id: "1", text, name: text, start }, now)?.kind ?? null;
    expect([k("Mistrzostwa Świata F1 / Grand Prix Bahrajnu"), k("Mistrzostwa Świata / Zakłady sezonowe / 2027"), k("Drivers Championship 2027"), k("F1 MS 2027"), k("Grand Prix Chin - Sprint"), k("W Series / x"), k("Grand Prix Bahrajnu", "2026-12-01T00:00:00Z"), k("Grand Prix / Grand Prix 2027"), k("GP Bahrajnu / GP Bahrajnu")]).toEqual(["race", "season", "season", "season", null, null, null, "season", "race"]);
  });
  it("LVBet: podium, zwycięski samochód i zwycięzca; nieznany rynek trafia do dziennika", () => {
    const r = readF1([m("Top 3", ...D(20)), m("Zwycięski samochód", ["Mercedes", 2.65], ["Red Bull", 2.9], ["McLaren", 5]), m("Zwycięzca", ...D(20)), m("Wygra  3 lub więcej wyścigów", ...D(9))], { kind: "race" });
    expect([...new Set(r.prices.map((p) => p.market))]).toEqual(["podium", "car", "winner"]); expect(r.prices).toHaveLength(43); expect(r.hints.join()).toContain("3 lub więcej");
  });
  it("STS: zwycięzca sezonu to mistrz, najlepszy konstruktor to mistrz konstruktorów; pojedynek ma dwie strony", () => {
    expect([f1Kind("Zwycięzca", "season", "driver"), f1Kind("Najlepszy Konstruktor", "season", "team"), f1Kind("Zwycięzca klasyfikacji końcowej", "season", "team"), f1Kind("Zwycięzca kwalifikacji", "race", "driver"), f1Kind("Zwycięzca sprintu", "race", "driver"), f1Kind("Top 10", "race", "driver")]).toEqual(["champion", "team_champion", "team_champion", "pole", null, "top10"]);
    expect(readF1([m("Pojedynek: Norris - Piastri", ["Lando Norris", 1.7], ["Oscar Piastri", 2.05])], { kind: "race" }).prices.map((p) => p.runner)).toEqual(["lando-norris>oscar-piastri", "oscar-piastri>lando-norris"]);
    expect(indexF1([{ B: { S: { "16": { C: { a: { n: "Mistrzostwa Świata", T: { b: { n: "Zakłady sezonowe", FX: { f3787366: { n: "2027", t: "2027-12-12T14:00:00Z" } } } } } } } } } }]).events).toEqual([{ id: "f3787366", text: "Mistrzostwa Świata / Zakłady sezonowe / 2027", name: "Zakłady sezonowe 2027", start: "2027-12-12T14:00:00Z" }]);
    expect(f1Nodes({ data: { categories: [{ categoryName: "Formuła 1", level: 1, children: [{ categoryId: 9, categoryName: "GP" }] }, { categoryName: "Tenis", level: 1 }] } })).toHaveLength(1);
    expect(() => validF1Refs([{ id: "x y", kind: "race", name: "a", start: "2027-03-14" }])).toThrow();
  });
  const race = (provider: string, price: number, open: number, start = "2027-03-14T15:02:00Z"): F1Row => ({ provider, id: "bc:" + provider, kind: "race", name: "Grand Prix Bahrajnu", start_at: start, prices: [{ market: "winner", runner: "max-verstappen", price, open_price: open }] });
  it("ten sam wyścig z różną godziną to jedna oferta; spadek u trzech bukmacherów", () => {
    const races = [{ season: 2027, race: "bahrain", start_at: "2027-03-14T15:00:00Z" }, { season: 2027, race: "saudi-arabia", start_at: "2027-03-21T18:00:00Z" }];
    const offers = buildF1Offers([race("sts", 2.7, 3), race("lvbet", 2.8, 3.1, "2027-03-14T14:00:00Z"), race("betclic", 2.5, 3), race("superbet", 3, 3), race("betfan", 3, 3, "2027-05-01T00:00:00Z")], races);
    expect(offers).toHaveLength(1); expect(offers[0]).toMatchObject({ match_key: "2027|bahrain", home: "GP Bahrajnu", away: "", home_key: "bahrain", away_key: "2027" }); expect(offers[0]!.markets[0]!.selections[0]).toMatchObject({ label: "Max Verstappen wygra wyścig", best: { provider: "superbet", odds: 3 } });
    const [e] = buildF1Drops(offers, Date.parse("2027-03-10T00:00:00Z")); expect(e).toMatchObject({ event_id: "f1:2027|bahrain", away_player: "" }); expect(e!.drops[0]).toMatchObject({ bookmaker_count: 3, selection: "max-verstappen", others: [{ provider: "superbet" }] });
  });
  it("kolejność kursów bukmacherów i partia: te same listy co NBA", () => {
    const t = readFileSync("wrangler.odds-orchestrator.toml", "utf8"), f = (k: string) => new RegExp("\\n" + k + ' = "(.*)"').exec(t)![1]; expect([f("NFL_PROVIDERS"), f("EUROLEAGUE_PROVIDERS"), f("F1_PROVIDERS")]).toEqual([f("NBA_PROVIDERS"), f("NBA_PROVIDERS"), f("NBA_PROVIDERS")]);
  });
});
