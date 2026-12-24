import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isLeague, nbaMatch, readNba, teamCode, validNbaRefs } from "./nba";
import { indexNba, nbaMarkets } from "../sts/nba";
import { usa } from "../betfan/nba";
const M = { home_code: "BOS", away_code: "MIA" };
const m = (name: string, ...o: Array<[string | string[], number | null]>) => ({ name, outcomes: o.map(([l, odds]) => ({ labels: ([] as unknown[]).concat(l), odds })) });
const show = (x: any[]) => readNba(x, M).prices.map((p) => `${p.pick}${p.line ?? ""}=${p.price}`).join(" ");
describe("NBA", () => {
  it("drużyny z zapisów wszystkich bukmacherów", () => {
    expect(["L.A.Clippers", "LA Lakers", "NY Knicks", "Philadelphia 76ers", "Portland Trail Blazers", "Golden State Warriors", "Washington"].map((n) => teamCode(n))).toEqual(["LAC", "LAL", "NYK", "PHI", "POR", "GSW", null]);
    expect(["NBA", "USA NBA", "NBA (Oglądaj na żywo!)", "eNBA League", "Esports Battle NBA (4x5 min.)", "NBA. Zwycięzca", "NBA G League", "WNBA"].map((n) => isLeague(n, "nba"))).toEqual([true, true, true, false, false, false, false, false]);
  });
  it("mecz: tylko NBA, w horyzoncie i przed startem", () => {
    const now = Date.parse("2026-12-23T16:00:00Z"), r = { id: "1", country: "USA", tournament: "NBA", start: "2026-12-24T00:30:00Z", home: "Boston Celtics", away: "Miami Heat" };
    expect(nbaMatch(r, now)).toMatchObject({ home_code: "BOS", away_code: "MIA" });
    expect([nbaMatch({ ...r, start: "2026-12-23T15:00:00Z" }, now), nbaMatch({ ...r, tournament: "NCAA" }, now), nbaMatch({ ...r, away: "Real Madrid" }, now), nbaMatch({ ...r, start: "2027-01-10T00:00:00Z" }, now)]).toEqual([null, null, null, null]);
  });
  it("Superbet, Betclic i LVBet: główna linia to ta z najbardziej wyrównanymi kursami", () => {
    expect(show([m("Zwycięzca (z dogrywką)", [["1", "1", "Boston Celtics wygra mecz (z dogrywką)"], 1.4], [["2", "2"], 2.85]), m("Handicap (z dogrywką)", [["1", "Boston Celtics (-6.5)"], 1.9], [["2", "Miami Heat (6.5)"], 1.9]),
      m("Liczba punktów (z dogrywką)", [["-", "poniżej 227.5", "Poniżej 227.5 punktów w meczu (z dogrywką)"], 1.88], [["+", "powyżej 227.5"], 1.9])])).toBe("home=1.4 away=2.85 hcp_home-6.5=1.9 hcp_away6.5=1.9 over227.5=1.9 under227.5=1.88");
    expect(show([m("Zwycięzca meczu", ["Boston Celtics", 1.7], ["Miami Heat", 2.1]), m("Wynik meczu", ["Boston Celtics", 1.78], ["Remis", 15], ["Miami Heat", 2.12]), m("Wynik handicap", ["Boston Celtics -13,5", 4.3], ["Miami Heat +13.5", 1.19], ["Boston Celtics -2,5", 1.9], ["Miami Heat +2.5", 1.86]),
      m("Suma punktów", ["Powyżej 209,5", 1.34], ["Poniżej 209,5", 3.09], ["Powyżej 219,5", 1.84], ["Poniżej 219,5", 1.86]), m("Miami Heat Suma punktów", ["Powyżej 106,5", 1.85], ["Poniżej 106,5", 1.85])])).toBe("home=1.7 away=2.1 hcp_home-2.5=1.9 hcp_away2.5=1.86 over219.5=1.84 under219.5=1.86");
    expect(show([m("Handicap", [["Boston Celtics (2.0)"], 1.9], [["Miami Heat (-2.0)"], 1.9], [["Boston Celtics (2.5)"], 1.8], [["Miami Heat (-2.5)"], 2]), m("1. Połowa - Handicap", ["Boston Celtics (1.5)", 1.9], ["Miami Heat (-1.5)", 1.9])])).toBe("hcp_home2.5=1.8 hcp_away-2.5=2");
  });
  it("BETFAN: linia w nazwie rynku", () => {
    expect(show([m("Handicap -6.5 (z dogrywką)", ["Boston Celtics (-6.5)", 1.85], ["Miami Heat  (+6.5)", 1.9]), m("Handicap -7 (z dogrywką)", ["Boston Celtics (-7)", 1.9], ["Miami Heat (+7)", 1.9])])).toBe("hcp_home-6.5=1.85 hcp_away6.5=1.9");
  });
  it("eFortuna: linia na końcu nazwy; połowa i kwarta odpadają; brak wyrównanej linii = brak handicapu", () => {
    expect(show([m("handicap punktowy (z dogrywką)", ["1 (+1.5)", 1.67], ["2 (-1.5)", 2.22]), m("handicap punktowy (z dogrywką) -2.5", ["1 (-2.5)", 1.96], ["2 (+2.5)", 1.86]), m("1.połowa: handicap", ["1 (-1.5)", 1.9], ["2 (+1.5)", 1.9])])).toBe("hcp_home-2.5=1.96 hcp_away2.5=1.86");
    expect(show([m("Wynik handicap", ["Boston Celtics +7,5", 1.2], ["Miami Heat -7.5", 3.9])])).toBe("");
  });
  it("pomyłka stron, dwie ceny tej samej linii, wstrzymany kurs i parzyste nie wchodzą", () => {
    const w = m("Zwycięzca meczu", ["1", 1.3], ["2", 3.5]);
    expect(show([w, m("Handicap", ["1 (+7.5)", 1.9], ["2 (-7.5)", 1.9])])).toBe("home=1.3 away=3.5");
    expect(show([m("Suma punktów", ["Powyżej 219.5", 1.9], ["Poniżej 219.5", 1.9]), m("Suma punktów", ["Powyżej 219.5", 1.7], ["Poniżej 219.5", 1.9])])).toBe("");
    expect(show([m("Zwycięzca meczu", ["1", null], ["2", 3.5]), m("suma punktów (z dogrywką)", ["Niep.", 1.88], ["Parz.", 1.93])])).toBe("");
  });
  it("STS: sport 2, numery 4 i 5 oraz zapis +214.5 / -214.5", () => {
    const line = (o: any) => ({ l: { "1": { o } } }), P = { x: { f: "f3289940", m: { "314": line({ "4": { O: 2.3 }, "5": { O: 1.6 } }), "318": line({ a: { n: "1 (+3.5)", O: 1.85 }, b: { n: "2 (-3.5)", O: 1.9 } }), "324": line({ a: { n: "+214.5", O: 1.85 }, b: { n: "-214.5", O: 1.9 } }) } } };
    const frames = [{ B: { S: { "2": { m: { "314": "Zwycięzca meczu", "318": "Handicap (z dogrywką)", "324": "Liczba punktów (z dogrywką)" }, C: { a: { n: "USA", T: { t: { n: "NBA", FX: { f3289940: { H: "Boston Celtics", A: "Miami Heat", pr: { t: 1798160400 } } } } } } } } } }, P }];
    expect(show(nbaMarkets(frames, "f3289940"))).toBe("home=2.3 away=1.6 hcp_home3.5=1.85 hcp_away-3.5=1.9 over214.5=1.85 under214.5=1.9");
    expect(indexNba(frames).matches).toMatchObject([{ id: "f3289940", home: "Boston Celtics", tournament: "NBA" }]);
  });
  it("1. kwarta oraz zwycięzca z sumą punktów: zapisy z oferty 24.12.2026", () => {
    const ny = { home_code: "NYK", away_code: "SAS" }, read = (x: any[]) => readNba(x, ny).prices.map((p) => `${p.pick}${p.line ?? ""}=${p.price}`).join(" ");
    const N = "New York Knicks", S = "San Antonio Spurs";
    expect(read([m("1.kwarta: handicap", [["2 (-1.5)", S + " (-1.5)"], 1.88], [["1 (+1.5)", N + " (+1.5)"], 1.9]), m("1.kwarta: handicap", [["2 (-2.5)", S + " (-2.5)"], 2.07], [["1 (+2.5)", N + " (+2.5)"], 1.73]),
      m("1.kwarta: wynik", [["0", "Remis"], 17], [["2", S], 1.66], [["1", N], 2.24]), m("1.kwarta: wynik/liczba punktów", ["1/+", 4.3], ["1/-", 4.1], ["2/+", 3.1]),
      m("zwycięzca/liczba punktów (z dogrywką)", [["1/+ 214.5", N + "/+ 214.5"], 4.9], [["1/- 214.5", N + "/- 214.5"], 4.7], [["2/+ 214.5", S + "/+ 214.5"], 2.75], [["2/- 214.5", S + "/- 214.5"], 2.7])]))
      .toBe("q1_home=2.24 q1_away=1.66 q1_hcp_home1.5=1.9 q1_hcp_away-1.5=1.88 home_over214.5=4.9 home_under214.5=4.7 away_over214.5=2.75 away_under214.5=2.7");
    expect(read([m("Zwycięzca i liczba punktów", ["NY Knicks Wygra & Powyżej 214,5", 5.05], ["NY Knicks Wygra & Poniżej 214,5", 4.85], [S + " Wygra & Powyżej 214,5", 2.82], [S + " Wygra & Poniżej 214,5", 2.76]), m("1. kw. Suma punktów", ["Powyżej 54,5", 1.8], ["Poniżej 54,5", 1.9])]))
      .toBe("q1_over54.5=1.8 q1_under54.5=1.9 home_over214.5=5.05 home_under214.5=4.85 away_over214.5=2.82 away_under214.5=2.76");
    expect(read([m("Zwycięzca meczu i suma punktów", [[S + " i powyżej (213.5)", S + " and over 213.5"], 2.7], [[S + " i poniżej (213.5)"], 2.75], [[N + " i powyżej (213.5)"], 4.5], [[N + " i poniżej (213.5)"], 4.7]), m("1. Kwarta - Handicap", [[N + " (1.5)", N + " 1.5"], 1.88], [[S + " (-1.5)"], 1.92]),
      m("1 kwarta - rezultat (3-drogowo)", [N, 2.3], ["Remis", 14], [S, 1.75]), m("1. Kwarta - " + N + " Suma Punktów", ["Powyżej 26.5", 1.8], ["Poniżej 26.5", 1.9])]))
      .toBe("q1_home=2.3 q1_away=1.75 q1_hcp_home1.5=1.88 q1_hcp_away-1.5=1.92 home_over213.5=4.5 home_under213.5=4.7 away_over213.5=2.7 away_under213.5=2.75");
    expect(read([m("1. kwarta - wynik", [N, 2.25], ["Remis", 16], [S, 1.65]), m("1. kwarta - handicap +1.5", [N + " (+1.5)", 1.85], [S + " (-1.5)", 1.83]), m("1x2 i liczba punków (bez dogrywki)", ["1 i +214.5", 5], ["2 i +214.5", 3])])).toBe("q1_home=2.25 q1_away=1.65 q1_hcp_home1.5=1.85 q1_hcp_away-1.5=1.83");
    const q = (line: string, h: number) => ({ name: "X. kwarta - 1X2", line, outcomes: [{ labels: ["1", line + ". kwarta - 1"], odds: h }, { labels: ["0", line + ". kwarta - X"], odds: 14 }, { labels: ["2", line + ". kwarta - 2"], odds: 1.78 }] });
    expect(read([q("2", 2.5), q("1", 2.2), m("2. kwarta - handicap", ["1 (+1.5)", 1.9], ["2 (-1.5)", 1.9])])).toBe("q1_home=2.2 q1_away=1.78");
  });
  it("BETFAN: kategoria USA w koszykówce, nie w innym sporcie", () => {
    expect(usa({ data: { categories: [{ sportId: 1, level: 1, children: [{ categoryName: "USA", categoryId: 9 }] }, { sportId: 2, level: 1, children: [{ categoryName: "Polska" }, { categoryName: "USA", categoryId: 7 }] }] } })?.categoryId).toBe(7);
  });
  it("odwołania do meczów i lista bukmacherów", () => {
    const ok = { id: "ufo:mtch:1yt-00v", start: "2026-12-24T00:30:00Z", home: "A", away: "B", home_code: "BOS", away_code: "MIA" };
    expect(validNbaRefs([ok])).toHaveLength(1); expect(() => validNbaRefs([{ ...ok, away_code: "XXX" }])).toThrow(); expect(() => validNbaRefs(Array(6).fill(ok))).toThrow();
    expect(/NBA_PROVIDERS = "(.*)"/.exec(readFileSync("wrangler.odds-orchestrator.toml", "utf8"))![1]!.split(",")).toHaveLength(6);
  });
});
