import { describe, expect, it } from "vitest";
import markets from "./__fixtures__/unibet-nhl.json";
import { leagueCode, readPrices } from "../shared/football";
import { nbaMatch, teamCode } from "../shared/nba";
import { readNhl } from "../shared/nhl";
import { readNba } from "../shared/nba";
import { betclicLeague, betclicMarkets } from "./betclic";
import { parisToUtc, parseEvents, parseMarkets, toRawMarkets, type UnibetMarket } from "./unibet-page";

const event = (url: string, home: string, away: string, start: string, league: string) => ({ "@type": "SportsEvent", url: "https://www.unibet.fr" + url, startDate: start, superEvent: { name: league }, homeTeam: { name: home }, awayTeam: { name: away } });
const html = (list: unknown) => `<html><script id="sport-main-jsonLd" type="application/ld+json">${JSON.stringify(list)}</script></html>`;

describe("Unibet.fr: publiczna strona", () => {
  it("godzina paryska na UTC, także latem i w dniu zmiany czasu", () => {
    expect(parisToUtc("2026-12-27T00:00:00")).toBe("2026-12-26T23:00:00.000Z");
    expect(parisToUtc("2027-06-10T21:00:00")).toBe("2027-06-10T19:00:00.000Z");
    expect(parisToUtc("2027-03-28T04:00:00")).toBe("2027-03-28T02:00:00.000Z");
    expect(parisToUtc("jutro")).toBeNull();
  });
  it("lista meczów z danych strukturalnych trafia do wspólnego rozpoznawania NHL", () => {
    const [e] = parseEvents(html([event("/paris-hockey-sur-glace/etats-unis/nhl/3402206/flo-panthers-vs-tb-lightning", "FLO Panthers", "TB Lightning", "2026-12-27T00:00:00", "NHL"), { "@type": "SportsEvent", url: "https://inny.example/x" }]));
    expect(e).toMatchObject({ id: "3402206", path: "/paris-hockey-sur-glace/etats-unis/nhl/3402206/flo-panthers-vs-tb-lightning", country: "USA" });
    expect(nbaMatch(e!, Date.parse("2026-12-25T08:00:00Z"), "nhl")).toMatchObject({ home_code: "FLA", away_code: "TBL", start: "2026-12-26T23:00:00.000Z" });
    expect(() => parseEvents("<html></html>")).toThrow(/brak listy/);
  });
  it("skrócone nazwy drużyn NHL i NBA", () => {
    const names = { "BOS Bruins": "BOS", "BUF Sabres": "BUF", "CAL Flames": "CGY", "CAR Hurricanes": "CAR", "CLB BJackets": "CBJ", "DET Red Wings": "DET", "LA Kings": "LAK", "MIN Wild": "MIN", "MON Canadiens": "MTL", "NAS Predators": "NSH", "NJ Devils": "NJD", "NY Islanders": "NYI", "PIT Penguins": "PIT", "SJ Sharks": "SJS", "TOR MapleLeafs": "TOR", "UTA HockeyClub": "UTA", "VAN Canucks": "VAN", "VEG GKnights": "VGK", "WAS Capitals": "WSH", "WIN Jets": "WPG" };
    for (const [n, c] of Object.entries(names)) expect(teamCode(n, "nhl"), n).toBe(c);
    expect(teamCode("MIN TWolves")).toBe("MIN"); expect(teamCode("PHI 76ers")).toBe("PHI");
  });
  it("NHL na prawdziwych rynkach: zwycięzca, 60 minut, handicap i suma bez dogrywki; tercje i rynki drużyn odpadają", () => {
    const r = readNhl(toRawMarkets(markets as UnibetMarket[], "nhl"), { home_code: "FLA", away_code: "TBL" });
    expect(Object.fromEntries(r.prices.map((p) => [p.pick + (p.line === null ? "" : p.line), p.price]))).toEqual({ home: 1.69, away: 1.85, home60: 2.2, draw60: 3.7, away60: 2.45, "hcp_home-1.5": 2.5, "hcp_away1.5": 1.32, "over605.5": 1.6, "under605.5": 1.8 });
  });
  it("piłka: 1X2, 2,5 gola i obie strzelą", () => {
    const m = (name: string, o: Array<[string, string]>, period = "Temps Réglementaire"): UnibetMarket => ({ name, period, outcomes: o.map(([label, odds]) => ({ label, odds })) });
    const list = [m("1 N 2", [["Aston Villa", "2,10"], ["N", "3,30"], ["Leeds Utd", "3,10"]]), m("Plus / Moins 2,5 But(s)", [["Plus 2,5", "1,75"], ["Moins 2,5", "1,80"]]), m("Plus / Moins 3,5 But(s)", [["Plus 3,5", "2,75"], ["Moins 3,5", "1,30"]]),
      m("Les 2 équipes marquent", [["Oui", "1,62"], ["Non", "1,95"]]), m("1 N 2", [["Aston Villa", "2,60"], ["N", "2,00"], ["Leeds Utd", "3,60"]], "1ère Mi-temps")];
    const r = readPrices(toRawMarkets(list, "football"), { home: "Aston Villa", away: "Leeds Utd" });
    expect(Object.fromEntries(r.prices.map((p) => [p.pick, p.price]))).toEqual({ home: 2.1, draw: 3.3, away: 3.1, over25: 1.75, under25: 1.8, btts_yes: 1.62, btts_no: 1.95 }); expect(r.ambiguous).toEqual([]);
  });
  it("strona meczu: tytuł z okresem, przycisk wyłączony bez kursu, puste pole pominięte", () => {
    const o = (l: string, p: string, x = "") => `<td class="psel-market__outcome"><button type="button" class="psel-outcome psel-outcome--rating" aria-disabled="${x || "false"}"><span class="psel-outcome__label">${l}</span><span class="psel-outcome__data">${p}</span></button></td>`;
    const card = (t: string, b: string) => `<div class="psel-market-card"><span _ngcontent-1="" class="psel-title-market__label" data-group-id="1">${t}</span><table class="psel-market">${b}</table></div>`;
    const m = parseMarkets(card("1 N 2 - 90 Mins", o("Brest", "2,45") + o("N", "3,60") + o("Connah&#39;s", "2,35", "true")) + card("Plus / Moins 2,5 But(s) - Brest - 90 Mins", o("Plus 2,5", "5,00") + "<td></td>" + o("Moins 2,5", "1,12")) + card("Bez okresu", o("a", "2,00")));
    expect(m).toEqual([{ name: "1 N 2", period: "90 Mins", outcomes: [{ label: "Brest", odds: "2,45" }, { label: "N", odds: "3,60" }, { label: "Connah's", odds: null }] }, { name: "Plus / Moins 2,5 But(s) - Brest", period: "90 Mins", outcomes: [{ label: "Plus 2,5", odds: "5,00" }, { label: "Moins 2,5", odds: "1,12" }] }, { name: "Bez okresu", period: "", outcomes: [{ label: "a", odds: "2,00" }] }]);
    expect(toRawMarkets(parseMarkets(card("Plus / Moins Buts", o("Plus 2.5", "1,75") + o("Moins 2.5", "1,80")) + card("Plus / Moins Buts - 1ère Mi-Temps", o("Plus 2.5", "4,75"))), "football").map((x) => x.name)).toEqual(["Liczba goli", "fr: Plus / Moins Buts (1ère Mi-Temps)"]);
    expect(toRawMarkets(m, "football").map((x) => x.name)).toEqual(["Wynik meczu", "fr: Plus / Moins 2,5 But(s) - Brest (90 Mins)", "fr: Bez okresu ()"]);
  });
  it("Betclic.fr: skrót kraju przed ligą", () => {
    const l = (competitionId: string, competitionName: string) => betclicLeague({ competitionId, competitionName } as never);
    expect([l("3", "Angl. Premier League"), l("4", "Ligue 1 McDonald's"), l("9", "Coupe de France")]).toEqual(["Anglia Premier League", "Francja Ligue 1", "Coupe de France"]);
  });
  const view = (p: Array<{ pick: string; line?: number | null; price: number | null }>) => Object.fromEntries(p.map((x) => [x.pick + (x.line == null ? "" : "|" + x.line), x.price]));
  const raw = (name: string, ...o: Array<[string, number]>) => ({ name, outcomes: o.map(([l, odds]) => ({ labels: [l], odds })) }), K = "New York Knicks", S = "San Antonio Spurs", teams = { home_code: "NYK", away_code: "SAS" };
  it("Betclic.fr: NBA, NHL i piłka z nazwami z żywej oferty", () => {
    const nba = readNba(betclicMarkets([raw("Vainqueur du match", [K, 2.8], [S, 1.5]), raw("Écart de points entre les équipes", [K + " gagne de 5 ou +", 3.18], [S + " ne perd pas ou perd de 4 ou -", 1.24], [K + " ne perd pas ou perd de 5 ou -", 1.85], [S + " gagne de 6 ou +", 1.9]),
      raw("Nombre total de points", ["+ de 213,5", 1.86], ["- de 213,5", 1.84]), raw("Nombre total de points - " + K, ["+ de 104,5", 1.8], ["- de 104,5", 1.8]), raw("1er QT - Nombre total de points", ["+ de 54,5", 1.8], ["- de 54,5", 1.88]),
      raw("Vainqueur du match & Nombre total de points", [K + " gagne & + de 213,5", 4.55], [K + " gagne & - de 213,5", 4.4], [S + " gagne & + de 213,5", 2.59], [S + " gagne & - de 213,5", 2.58])]), teams);
    expect(view(nba.prices)).toEqual({ home: 2.8, away: 1.5, "hcp_home|5.5": 1.85, "hcp_away|-5.5": 1.9, "over|213.5": 1.86, "under|213.5": 1.84, "q1_over|54.5": 1.8, "q1_under|54.5": 1.88, "home_over|213.5": 4.55, "home_under|213.5": 4.4, "away_over|213.5": 2.59, "away_under|213.5": 2.58 });
    const nhl = readNhl(betclicMarkets([raw("Résultat du match (tps rég.)", ["Florida Panthers", 2.28], ["Nul", 3.85], ["Tampa Bay Lightning", 2.55]), raw("Vainqueur du match", ["Florida Panthers", 1.72], ["Tampa Bay Lightning", 1.88]), raw("Nombre total de buts (prolongations et penaltys inclus)", ["+ de 5,5", 1.7], ["- de 5,5", 1.95])]), { home_code: "FLA", away_code: "TBL" });
    expect(view(nhl.prices)).toEqual({ home: 1.72, away: 1.88, home60: 2.28, draw60: 3.85, away60: 2.55, "over|5.5": 1.7, "under|5.5": 1.95 });
  });
  it("Unibet.fr: NBA bez handicapu liczonego bez dogrywki, NHL z sumą w jednej karcie", () => {
    const m = (name: string, period: string, ...o: Array<[string, string]>): UnibetMarket => ({ name, period, outcomes: o.map(([label, odds]) => ({ label, odds })) });
    const nba = readNba(toRawMarkets([m("Face à Face", "Match", ["NY Knicks", "2,65"], ["SA Spurs", "1,47"]), m("Face à Face Handicap Points", "TR", ["NY Knicks [+5,5]", "1,75"], ["SA Spurs [-5,5]", "1,75"]), m("Plus / Moins Points", "Match", ["Plus 213.5", "1,75"], ["Moins 213.5", "1,70"]), m("Plus / Moins Points - Equipe", "Match", ["Plus 104.5", "1,75"], ["Moins 104.5", "1,70"]),
      m("1 N 2", "1er Quart-temps", ["NY Knicks", "2,25"], ["N", "14"], ["SA Spurs", "1,55"]), m("Face à Face Handicap Points", "1er QT", ["NY Knicks [+1,5]", "1,72"], ["SA Spurs [-1,5]", "1,72"]), m("Plus / Moins Points", "1er QT", ["Plus 55.5", "1,80"], ["Moins 55.5", "1,65"])], "nba"), teams);
    expect(view(nba.prices)).toEqual({ home: 2.65, away: 1.47, "over|213.5": 1.75, "under|213.5": 1.7, q1_home: 2.25, q1_away: 1.55, "q1_hcp_home|1.5": 1.72, "q1_hcp_away|-1.5": 1.72, "q1_over|55.5": 1.8, "q1_under|55.5": 1.65 });
    expect(view(readNhl(toRawMarkets([m("Plus / Moins Buts", "Temps réglementaire", ["Plus 5.5", "1,60"], ["Moins 5.5", "1,80"]), m("Plus / Moins But(s) - Equipe", "Temps réglementaire", ["Plus 5,5", "9"], ["Moins 5,5", "1,02"])], "nhl"), { home_code: "FLA", away_code: "TBL" }).prices)).toEqual({ "over60|5.5": 1.6, "under60|5.5": 1.8 });
  });
  it("nazwy lig Unibet i suma NBA tylko z wyrównaną linią", () => {
    const ev = (land: string, slug: string, name: string) => event(`/paris-football/${land}/${slug}/1/a-vs-b`, "A", "B", "2026-12-27T16:00:00", name);
    const got = parseEvents(html([ev("belgique", "d1-belgique", "D1 Belgique"), ev("ecosse", "d1-ecosse", "D1 Ecosse"), ev("allemagne", "bundesliga-1", "Bundesliga 1"), ev("france", "ligue-1-mcdonalds", "Ligue 1 McDonalds"), ev("france", "ligue-2-bkt", "Ligue 2 BKT"), ev("maroc", "d1-maroc", "D1 Maroc")]));
    expect(got.map((e) => leagueCode(e.country, e.tournament))).toEqual(["B1", "SC0", "D1", "F1", null, null]);
    const total = (...o: Array<[string, string]>) => toRawMarkets([{ name: "Plus / Moins Points", period: "Match", outcomes: o.map(([label, odds]) => ({ label, odds })) }], "nba");
    expect(total(["Plus 215.5", "1,20"], ["Moins 215.5", "3,00"], ["Plus 217.5", "1,28"], ["Moins 217.5", "2,60"])[0]!.name).toMatch(/^fr:/);
    expect(total(["Plus 212.5", "1,70"], ["Moins 212.5", "1,80"], ["Plus 208.5", "1,48"], ["Moins 208.5", "2,15"])[0]!.outcomes).toHaveLength(2);
    expect(betclicMarkets([raw("Nombre total de buts (t. rég)", ["+ de 2,5", 1.76], ["- de 2,5", 1.83]), raw("Total de buts (t. rég) - Leeds", ["+ de 2,5", 5]), raw("1ère mi-temps (seule) - Nombre total de buts", ["+ de 2,5", 5])]).map((m) => m.name)).toEqual(["Liczba goli", "fr: Total de buts (t. rég) - Leeds", "fr: 1ère mi-temps (seule) - Nombre total de buts"]);
  });
  it("NHL bez podpisu okresu to czas regulaminowy, tercja i drużyna nadal odpadają, NBA nie zgadujemy", () => {
    const m = (name: string, period: string): UnibetMarket => ({ name, period, outcomes: [{ label: "Plus 5,5", odds: "1,60" }, { label: "Moins 5,5", odds: "1,80" }] });
    expect(toRawMarkets([m("Plus / Moins Buts", ""), m("Plus / Moins Buts", "Tiers-Temps"), m("Plus / Moins Buts (Equipe)", "")], "nhl").map((x) => x.name.startsWith("fr:"))).toEqual([false, true, true]);
    expect(toRawMarkets([m("Plus / Moins Points", "")], "nba")[0]!.name).toMatch(/^fr:/);
  });
});
