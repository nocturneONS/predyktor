import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ WorkflowEntrypoint: class {} }));
import { readFootballBook, view } from "./test-util";
import { nbaMatch, readNba } from "../shared/nba";
import { readNhl } from "../shared/nhl"; import { readNfl } from "../shared/nfl";
import { leagueCode } from "../shared/football";
import { readTennis, tennisMatch } from "../shared/tennis-book";
import { collectGermany, germanBooks } from "../odds-orchestrator/germany";
import * as bet365 from "./bet365"; import * as onexbet from "./onexbet"; import * as betsson from "./betsson"; import * as williamhill from "./williamhill"; import * as sportingbet from "./sportingbet"; import * as betano from "./betano"; import * as betway from "./betway"; import * as winamax from "./winamax";
import { AGENT, polite, robotsAllow, withRobots } from "./http"; import { league } from "./names";
import worker from "./index";

type Out = [string, string, number];
const state = (matchId: number, sport: number, names: [string, string], bets: Array<[number, string | null, Out[]]>): winamax.State => { let id = 0; const s = { matches: { [matchId]: { matchId, sportId: sport, categoryId: 1, tournamentId: 1, competitor1Name: names[0], competitor2Name: names[1], status: "PREMATCH", matchStart: 1798833600 } }, bets: {}, outcomes: {}, odds: {}, categories: { 1: { categoryName: "England" } }, tournaments: { 1: { tournamentName: "Premier League" } } } as winamax.State;
  for (const [marketId, sv, outs] of bets) s.bets[++id] = { matchId, marketId, specialBetValue: sv, available: true, betTitle: "", outcomes: outs.map(([label, code, o]) => { s.outcomes[++id] = { label, code, available: true }; s.odds[id] = o; return id; }) }; return s; };

describe("Winamax.de, kursy z żywej oferty 30.12.2026", () => {
  it("piłka: komplet siedmiu kursów, stan strony z HTML", () => {
    const s = state(72221566, 1, ["Leeds United", "Everton FC"], [[1, "type=prematch", [["Leeds", "1", 1.78], ["Unentschieden", "x", 3.75], ["Everton FC", "2", 4.5]]], [18, "total=2", [["Über 2", "over", 1.56], ["Unter 2", "under", 2.4]]], [18, "total=2.5", [["Über 2,5", "over", 2.05], ["Unter 2,5", "under", 1.74]]], [29, null, [["Ja", "74", 1.98], ["Nein", "76", 1.8]]], [75, null, [["Ja", "74", 5], ["Nein", "76", 1.14]]]]);
    const read = winamax.readState(`<script>var PRELOADED_STATE = ${JSON.stringify(s)};</script>`), m = winamax.matches(read, 1)[0]!; expect(m).toMatchObject({ country: "Anglia", tournament: "Premier League" });
    expect(readFootballBook(winamax.markets(read, m, "football"), m)).toEqual({ home: 1.78, draw: 3.75, away: 4.5, over25: 2.05, under25: 1.74, btts_yes: 1.98, btts_no: 1.8 });
  });
  it("NBA: główna linia i strony handicapu ze znaku", () => {
    const m = { id: "1", home: "Chicago Bulls", away: "Boston Celtics", home_code: "CHI", away_code: "BOS" };
    const s = state(1, 2, [m.home, m.away], [[219, "type=prematch", [["Chicago Bulls", "1", 5.7], ["Boston Celtics", "2", 1.16]]], [223, "hcp=11.5", [["Chicago Bulls +11.5", "no", 2], ["Boston Celtics -11.5", "yes", 1.74]]], [223, "hcp=1.5", [["Chicago Bulls +1.5", "no", 4.9], ["Boston Celtics -1.5", "yes", 1.16]]]]);
    expect(view(readNba(winamax.markets(s, m, "nba"), m).prices)).toEqual({ home: 5.7, away: 1.16, "hcp_home|11.5": 2, "hcp_away|-11.5": 1.74 });
  });
  it("NHL: skrócone nazwy („Florida +1.5”) nie gubią strony; 1X2 to 60 minut", () => {
    const m = { id: "1", home: "Florida Panthers", away: "Buffalo Sabres", home_code: "FLA", away_code: "BUF" };
    const s = state(1, 4, [m.home, m.away], [[1, "type=prematch", [["Florida", "1", 1.95], ["Unentschieden", "x", 4.3], ["Buffalo", "2", 3.2]]], [406, "", [["Florida", "1", 1.55], ["Buffalo", "2", 2.45]]], [410, "hcp=-1.5", [["Florida -1.5", "yes", 2.4], ["Buffalo +1.5", "no", 1.52]]], [412, "total=5.5", [["Über 5,5", "over", 1.84], ["Unter 5,5", "under", 1.88]]]]);
    expect(view(readNhl(winamax.markets(s, m, "nhl"), m).prices)).toEqual({ home: 1.55, away: 2.45, home60: 1.95, draw60: 4.3, away60: 3.2, "hcp_home|-1.5": 2.4, "hcp_away|1.5": 1.52, "over|5.5": 1.84, "under|5.5": 1.88 });
  });
  it("tenis", () => {
    const m = { id: "1", home: "Dino Prizmic", away: "Alexander Shevchenko" }, s = state(1, 5, [m.home, m.away], [[186, "type=prematch", [["D. Prizmic", "1", 1.56], ["A. Shevchenko", "2", 2.55]]], [314, "total=2.5", [["Über 2,5", "over", 2.25], ["Unter 2,5", "under", 1.52]]], [188, "hcp=-1.5", [["D. Prizmic -1.5", "yes", 2.2], ["A. Shevchenko +1.5", "no", 1.54]]], [199, "variant=sr:correct_score:bestof:3", [["2 - 0", "2:0", 2.2]]], [202, "setnr=1", [["D. Prizmic", "1", 1.56], ["A. Shevchenko", "2", 2.1]]]]);
    s.outcomes[900] = { label: "2 - 1", code: "2:1" }; expect(view(readTennis(winamax.markets(s, m, "tennis")).prices)).toEqual({ home: 1.56, away: 2.55, "sets_over|2.5": 2.25, "sets_under|2.5": 1.52, "sets_hcp_home|-1.5": 2.2, "sets_hcp_away|1.5": 1.54 });
  });
});
describe("Betano.de, 30.12.2026", () => {
  const e: betano.BetanoEvent = { id: "97053866", url: "/quoten/leeds-united-everton-fc/97053866/", startTime: 1798833600000, regionName: "England", leagueName: "Premier League", participants: [{ name: "Leeds United" }, { name: "Everton FC" }], markets: [
    { type: "MRES", name: "Endergebnis", selections: [{ name: "1", price: 1.8 }, { name: "X", price: 3.6 }, { name: "2", price: 4.6 }] }, { type: "BTSC", name: "Beide Teams treffen", selections: [{ name: "Ja", price: 1.91 }, { name: "Nein", price: 1.8 }] },
    { type: "HCTG", name: "Über/Unter Tore Gesamt", handicap: 2.5, selections: [], tableLayout: { rows: [["1.5", 1.35, 3.1], ["2.5", 2.02, 1.75]].map(([l, a, b]) => ({ groupSelections: [{ selections: [{ name: "Über " + l, price: a as number, handicap: Number(l) }, { name: "Unter " + l, price: b as number, handicap: Number(l) }] }] })) } },
    { type: "H1RS", name: "1. Halbzeit Ergebnis", selections: [{ name: "Leeds United", price: 2.45 }, { name: "Unentschieden", price: 2.1 }, { name: "Everton FC", price: 4.9 }] }] };
  it("mecz, adres i siedem kursów; połowy nie wchodzą", () => {
    const m = betano.matches([e, { ...e, id: "2", liveNow: true }], "football"); expect(m).toHaveLength(1); expect(betano.path({ id: m[0]!.id, home: m[0]!.home, away: m[0]!.away })).toBe("/api" + e.url);
    expect(readFootballBook(betano.markets(e, "football"), m[0]!)).toEqual({ home: 1.8, draw: 3.6, away: 4.6, btts_yes: 1.91, btts_no: 1.8, over25: 2.02, under25: 1.75 });
  });
  const ev = (home: string, away: string, ...m: Array<[string, string, Array<[string, number, number?]>]>): betano.BetanoEvent => ({ ...e, participants: [{ name: home }, { name: away }], markets: m.map(([type, name, o]) => ({ type, name, selections: o.map(([n, price, handicap]) => ({ name: n, price, handicap: handicap ?? 0 })) })) });
  it("NBA, NHL i tenis: typy rynków z oferty 30.12.2026", () => {
    const d = "Detroit Pistons", n = "New Orleans Pelicans", nba = ev(d, n, ["H2HT", "Sieger", [[d, 1.22], [n, 3.95]]], ["FHOT", "Handicap", [[d + " -9.5", 1.87, -9.5], [n + " +9.5", 1.87, 9.5]]], ["FTPO", "Gesamtpunkte", [["Über 217.5", 1.85, 217.5], ["Unter 217.5", 1.9, 217.5]]], ["T1DN", "1. Viertel - Sieger", [[d, 1.45], [n, 2.77]]], ["OUHO", "Gesamtpunkte " + d, [["Über 102.5", 1.13, 102.5], ["Unter 102.5", 4.5, 102.5]]]);
    expect(view(readNba(betano.markets(nba, "nba"), { home_code: "DET", away_code: "NOP" }).prices)).toEqual({ home: 1.22, away: 3.95, "hcp_home|-9.5": 1.87, "hcp_away|9.5": 1.87, "over|217.5": 1.85, "under|217.5": 1.9 });
    const f = "Florida Panthers", b = "Buffalo Sabres", nhl = ev(f, b, ["MRES", "Erg. Ende reguläre Spielzeit", [["1", 1.88], ["X", 4.15], ["2", 3.2]]], ["HCTG", "Tore Gesamt (Reg. Spielzeit)", [["Über 6.5", 2.1, 6.5], ["Unter 6.5", 1.7, 6.5]]], ["AHOT", "Handicap", [[f + " -1.5", 2.2, -1.5], [b + " +1.5", 1.62, 1.5]]]);
    expect(view(readNhl(betano.markets(nhl, "nhl"), { home_code: "FLA", away_code: "BUF" }).prices)).toEqual({ home60: 1.88, draw60: 4.15, away60: 3.2, "over60|6.5": 2.1, "under60|6.5": 1.7, "hcp_home|-1.5": 2.2, "hcp_away|1.5": 1.62 });
    const p = "Dino Prizmic", s = "Alexander Shevchenko", t = ev(p, s, ["HTOH", "Sieger", [[p, 1.55], [s, 2.47]]], ["BTOF", "Satzwetten", [["2 - 0", 2.37], ["2 - 1", 3.75], ["0 - 2", 4.45], ["1 - 2", 5]]], ["MSSH", "Spiel Handicap (Satz)", [[p + " -1.5", 2.37, -1.5], [s + " +1.5", 1.55, 1.5]]]);
    expect(view(readTennis(betano.markets(t, "tennis")).prices)).toEqual({ home: 1.55, away: 2.47, "sets_hcp_home|-1.5": 2.37, "sets_hcp_away|1.5": 1.55, score_2_0: 2.37, score_2_1: 3.75, score_0_2: 4.45, score_1_2: 5 });
  });
  it("ligi z niemieckich nazw", () => {
    for (const [r, n, code] of [["Deutschland", "Bundesliga", "D1"], ["England", "Championship", "E1"], ["Spanien", "LaLiga", "SP1"], ["Belgien", "1A Pro League", "B1"], ["Belgien", "Jupiler Pro League", "B1"], ["Griechenland", "Super League 1", "G1"], ["Türkei", "Süper Lig", "T1"], ["Portugal", "Liga Portugal", "P1"], ["Schottland", "Premiership", "SC0"], ["Niederlande", "Eredivisie", "N1"]] as const) { const x = league(r, n); expect([n, leagueCode(x.country, x.tournament)]).toEqual([n, code]); }
    for (const [r, n] of [["Deutschland", "2. Bundesliga"], ["Schottland", "Championship"], ["Portugal", "Liga Portugal 2"], ["Griechenland", "Super League 2"], ["Italien", "Serie B"]] as const) { const x = league(r, n); expect([n, leagueCode(x.country, x.tournament)]).toEqual([n, null]); }
    expect(betano.wanted("nba", { region: "USA", name: "WNBA" })).toBe(false); expect(betano.wanted("euroleague", { region: "Euroleague", name: "Euroleague" })).toBe(true); expect(betano.wanted("tennis", { region: "Australian Open", name: "Australian Open (D)" })).toBe(false);
  });
});
describe("Betway.de, 30.12.2026", () => {
  const out = (id: number, team: string, text: string, h: number | string = "$undefined") => ({ [id]: { id, name: { default: team }, suspended: false, displayed: true, teamCName: team, oddsText: text, handicapDecimal: h } });
  const mk = (id: number, marketCName: string, outcomes: number[]) => ({ [id]: { id, name: { default: "x" }, marketCName, eventId: 7, handicap: 0, outcomes, suspended: false } });
  const data = { events: { 7: { id: 7, name: "Detroit Pistons - New Orleans Pelicans", started: false, outright: false, suspended: false, groupName: "NBA", groupCName: "nba", categoryCName: "basketball", subcategoryName: "USA", startsAt: "2026-12-31T00:00:00.000Z" } }, markets: { ...mk(1, "money-line", [11, 12]), ...mk(2, "-point-spread---0", [21, 22]), ...mk(3, "-total-points---0", [31, 32]) },
    outcomes: { ...out(11, "--away-team-", "4.25"), ...out(12, "--home-team-", "1.22"), ...out(21, "--away-team-", "1.95", 9.5), ...out(22, "--home-team-", "1.90", -9.5), ...out(31, "over", "1.90", 217.5), ...out(32, "under", "1.95", 217.5) } };
  const text = "1:" + JSON.stringify(data), html = [text.slice(0, 300), text.slice(300)].map((t) => `<script nonce="a">self.__next_f.push([1,${JSON.stringify(t)}])</script>`).join("");
  it("strumień dzielony na części, trzy rynki NBA", () => {
    const o = betway.offer(html), raw = betway.matches(o, "nba")[0]!, m = nbaMatch(raw, Date.parse("2026-12-30T21:00:00Z"))!;
    expect(view(readNba(betway.markets(o, m, "nba"), m).prices)).toEqual({ home: 1.22, away: 4.25, "hcp_home|-9.5": 1.9, "hcp_away|9.5": 1.95, "over|217.5": 1.9, "under|217.5": 1.95 });
  });
  it("suma goli w hokeju nie jest zapisywana, dopóki nie wiemy, czy liczy dogrywkę", () => {
    const o = betway.offer(html); o.markets["3"]!.marketCName = "-total-goals---5-5"; o.outcomes["31"]!.handicapDecimal = 5.5; o.outcomes["32"]!.handicapDecimal = 5.5;
    expect(readNhl(betway.markets(o, { id: "7", home: "Florida Panthers", away: "Buffalo Sabres" }, "nhl"), { home_code: "FLA", away_code: "BUF" }).prices.filter((p) => /over|under/.test(p.pick))).toEqual([]);
  });
  it("tylko strony lig: adresów zamkniętych w robots.txt nie pytamy", async () => {
    const asked: string[] = [], b = betway.betway(async (p) => { asked.push(p); return html + '<a href="/de/de/sports/grp/soccer/england/championship">'; }, { provider: "betway_de", role: "predyktor_betway_de_ingest" });
    await b.football.discover(); expect(asked).toContain("/de/de/sports/grp/soccer/england/championship"); expect(asked.every((p) => /^\/de\/de\/sports\/(cat|grp)\//.test(p))).toBe(true);
  });
});
describe("Sportingbet.de, plik właściciela z 31.12.2026", () => {
  type O = [name: string, odds: number, source?: string, types?: string[]];
  const mk = (name: string, params: Record<string, string>, ...o: O[]) => ({ name: { value: name }, status: "Visible", parameters: Object.entries(params).map(([key, value]) => ({ key, value })), options: o.map(([n, odds, src, types]) => ({ name: { value: n }, ...(src ? { sourceName: { value: src } } : {}), status: "Visible", price: { odds }, parameters: { optionTypes: types } })) });
  const fx = (title: string, comp: [string, string], teams: Array<[string, string?]>, ...optionMarkets: ReturnType<typeof mk>[]): sportingbet.Fixture => ({ id: "2:7939715", name: { value: title }, startDate: "2027-01-01T08:00:00.000Z", stage: "PreMatch", isOpenForBetting: true, region: { name: { value: comp[0] } }, competition: { name: { value: comp[1] } }, participants: teams.map(([v, type]) => ({ name: { value: v }, ...(type ? { properties: { type } } : {}) })), optionMarkets });
  const rt = (MarketType: string, Period = "RegularTime") => ({ Happening: "Goal", MarketType, Period });
  it("piłka: siedem kursów; połowy i gole drużyny nie wchodzą", () => {
    const h = "Western Sydney Wanderers FC", a = "Macarthur FC", f = fx(`${h} - ${a}`, ["Australien", "A-League"], [["Aydan Hammond", "Player"], [h, "HomeTeam"], [a, "AwayTeam"]],
      mk("Ergebnis 1. Hälfte", rt("3way", "FirstHalf"), [h, 1.95], ["X", 2.7], [a, 4.2]), mk("Spielresultat", rt("3way"), [h, 1.58, "1", ["Max"]], ["X", 4.5, "", ["Draw"]], ["Macarthur", 4.6, "2", ["Max"]]), mk("Beide Teams treffen", rt("BTTS"), ["Ja", 1.5], ["Nein", 2.4]), mk("Beide Teams treffen in der 1. Hälfte", rt("BTTS", "FirstHalf"), ["Ja", 3.5], ["Nein", 1.26]),
      mk("Gesamtanzahl Tore", rt("Over/Under"), ["Mehr als 2,5", 1.42], ["Weniger als 2,5", 2.65]), mk("Gesamtanzahl Tore", rt("Over/Under"), ["Mehr als 3,5", 2.3], ["Weniger als 3,5", 1.57]), mk(h + " - Gesamtanzahl Tore", rt("Over/Under"), ["Mehr als 2,5", 2.6], ["Weniger als 2,5", 1.45]));
    const m = sportingbet.matches([f, { ...f, id: "2", stage: "Live" }]); expect(m).toHaveLength(1); expect(m[0]).toMatchObject({ home: h, away: a });
    expect(readFootballBook(sportingbet.markets(f, "football"), m[0]!)).toEqual({ home: 1.58, draw: 4.5, away: 4.6, btts_yes: 1.5, btts_no: 2.4, over25: 1.42, under25: 2.65 });
    expect(readFootballBook(sportingbet.markets({ ...f, isOpenForBetting: false }, "football"), m[0]!)).toEqual({ home: null, draw: null, away: null, btts_yes: null, btts_no: null, over25: null, under25: null });
  });
  const E = "Edmonton Oilers", B = "Boston Bruins", hcp = "Handicap (inkl. Verlängerung und Penaltyschießen)", tot = "Gesamt (inkl. Verlängerung und Penalties)";
  const nhl = fx(`${E} bei ${B}`, ["USA", "NHL"], [[E], [B]], mk("2-Weg (inkl. Verl. und Pen.)", {}, ["Oilers", 1.74, "1"], ["Bruins", 2.15, "2"]), mk("3-Weg (reguläre Spielzeit)", {}, ["Oilers", 2.18, "1"], ["X", 4, "X"], ["Bruins", 2.7, "2"]), mk(hcp, {}, [E + " -1,5", 2.85], [B + " +1,5", 1.44]), mk(hcp, {}, [E + " +1,5", 1.3], [B + " -1,5", 3.4]), mk(tot, {}, ["Mehr als 5,5", 1.65], ["Weniger als 5,5", 2.18]), mk(tot, {}, ["Mehr als 6", 1.83], ["Weniger als 6", 2]));
  it("NHL: „A bei B” to goście u gospodarzy", () => {
    const m = nbaMatch(sportingbet.matches([nhl])[0]!, Date.parse("2026-12-31T00:00:00Z"), "nhl")!; expect([m.home_code, m.away_code]).toEqual(["BOS", "EDM"]);
    expect(view(readNhl(sportingbet.markets(nhl, "nhl"), m).prices)).toEqual({ home: 2.15, away: 1.74, home60: 2.7, draw60: 4, away60: 2.18, "hcp_home|1.5": 1.44, "hcp_away|-1.5": 2.85, "over|5.5": 1.65, "under|5.5": 2.18 });
    const old = { ...nhl, optionMarkets: [], games: nhl.optionMarkets!.map((x) => ({ name: x.name, visibility: "Visible", results: x.options.map((o) => ({ name: o.name, sourceName: o.sourceName, odds: o.price?.odds })) })) } as sportingbet.Fixture; expect(sportingbet.markets(old, "nhl")).toEqual(sportingbet.markets(nhl, "nhl"));
  });
  it("koszykówka (nazwy rynków z oferty, kursy przykładowe): skrócona nazwa w handicapie, połowa nie wchodzi", () => {
    const f = fx("New Orleans Pelicans bei Detroit Pistons", ["USA", "NBA"], [["New Orleans Pelicans"], ["Detroit Pistons"]], mk("Siegwette", {}, ["Pelicans", 3.9, "1"], ["Pistons", 1.25, "2"]), mk("Spread", {}, ["NO Pelicans +9,5", 1.87], ["Detroit Pistons -9,5", 1.88]), mk("1. Halbzeit Spread", {}, ["NO Pelicans +4,5", 1.8], ["Detroit Pistons -4,5", 1.95]), mk("Gesamtzahl", {}, ["Mehr als 217,5", 1.9], ["Weniger als 217,5", 1.86]));
    const m = nbaMatch(sportingbet.matches([f])[0]!, Date.parse("2026-12-31T00:00:00Z"))!; expect(view(readNba(sportingbet.markets(f, "nba"), m).prices)).toEqual({ home: 1.25, away: 3.9, "hcp_home|-9.5": 1.88, "hcp_away|9.5": 1.87, "over|217.5": 1.9, "under|217.5": 1.86 });
  });
  it("NBA, NFL i tenis z podglądu 31.12.2026, 0:34", () => {
    const T = (MarketType: string, Period = "FullTime") => ({ MarketType, Period }), N = "New Orleans Pelicans", D = "Detroit Pistons", now = Date.parse("2026-12-30T23:00:00Z"), at = { startDate: "2027-01-01T01:15:00.000Z" };
    const n = { ...fx(`${N} bei ${D}`, ["Nordamerika", "NBA"], [[N], [D]], mk("Gesamt", T("Over/Under"), ["Mehr als 216,5", 1.85], ["Weniger als 216,5", 1.93]), mk("Handicap (-10,5)", T("2wayHandicap"), [N + " +10,5", 1.83], [D + " -10,5", 1.93]), mk("Siegerwette", T("2way"), [N, 4.2], [D, 1.22]), mk("1. Halbzeit - Handicap (-5,5)", T("2wayHandicap", "FirstHalf"), [N + " +5,5", 1.82], [D + " -5,5", 1.78]), mk(D + " Gesamt", T("Over/Under"), ["Mehr als 112,5", 1.8], ["Weniger als 112,5", 1.9])), ...at };
    expect(view(readNba(sportingbet.markets(n, "nba"), nbaMatch(sportingbet.matches([n])[0]!, now)!).prices)).toEqual({ home: 1.22, away: 4.2, "hcp_home|-10.5": 1.93, "hcp_away|10.5": 1.83, "over|216.5": 1.85, "under|216.5": 1.93 });
    const b = "Baltimore Ravens", c = "Cincinnati Bengals", f = { ...fx(`${b} bei ${c}`, ["USA", "NFL"], [[b], [c]], mk("Totals", T("Over/Under"), ["Mehr als 51,5", 1.88], ["Weniger als 51,5", 1.88]), mk("Spread", T("2wayHandicap"), [b + " (+11,5)", 1.9], [c + " (-11,5)", 1.85]), mk("Moneyline", T("2way"), [b, 5.75], [c, 1.16]), mk("1st half moneyline", T("2way", "FirstHalf"), [b, 3.7], [c, 1.22])), ...at };
    expect(view(readNfl(sportingbet.markets(f, "nfl"), nbaMatch(sportingbet.matches([f])[0]!, now, "nfl")!).prices)).toEqual({ home: 1.16, away: 5.75, "hcp_home|-11.5": 1.85, "hcp_away|11.5": 1.9, "over|51.5": 1.88, "under|51.5": 1.88 });
    const t = fx("Dino Prizmic (CRO) - Aleksandr Shevchenko (KAZ)", ["Welt", "United Cup (AUS) - Hardcourt"], [["Dino Prizmic (CRO)"], ["Aleksandr Shevchenko (KAZ)"]], mk("Sieger", {}, ["D. Prizmic", 1.53], ["A. Shevchenko", 2.4]), mk("Sieger Satz 2", {}, ["D. Prizmic", 1.6], ["A. Shevchenko", 2.25])); expect(sportingbet.matches([t])[0]).toMatchObject({ home: "Dino Prizmic", away: "Aleksandr Shevchenko" }); expect(view(readTennis(sportingbet.markets(t, "tennis")).prices)).toEqual({ home: 1.53, away: 2.4 });
  });
  it("jedna lista na sport, stronicowana; NBA i Euroliga z tego samego zapytania", async () => {
    const asked: URL[] = [], b = sportingbet.sportingbet(async (p) => { const u = new URL(p, sportingbet.ORIGIN); asked.push(u); return JSON.stringify({ totalCount: 60, fixtures: Array.from({ length: u.searchParams.get("skip") === "0" ? 50 : 10 }, (_, i) => ({ ...nhl, id: u.searchParams.get("skip") + ":" + i })) }); }, { provider: "sportingbet_de", role: "predyktor_sportingbet_de_ingest" }, { SPORTINGBET_ACCESS_ID: "x" });
    await b.us("nba").discover(); await b.us("euroleague").discover(); expect(asked.map((u) => [u.pathname, u.searchParams.get("sportIds"), u.searchParams.get("skip")])).toEqual([["/cds-api/bettingoffer/fixtures", "7", "0"], ["/cds-api/bettingoffer/fixtures", "7", "50"]]); expect((await b.us("nhl").discover()).matches).toHaveLength(60);
  });
});
describe("bet365 przez MoviOdds", () => {
  const q = (group_id: string, market_id: string, side: string | null, handicap: string | null, odds_dec: number, label: string | null = null, n2: string | null = null) => ({ group_id, market_id, side, handicap, odds_dec, label, n2, line: null });
  const m = (home: string, away: string, league: string, ...quotes: ReturnType<typeof q>[]): bet365.Match => ({ id: "7", home, away, league, kickoff_utc: "2027-01-01T17:00:00Z", quotes });
  it("piłka, NBA, NHL i tenis; nieznane numery tylko w podglądzie", () => {
    const f = m("Aston Villa", "Leeds", "England Premier League", q("40", "40", null, null, 2.2, "Aston Villa", "1"), q("40", "40", null, null, 3.6, "Draw", "X"), q("40", "40", null, null, 3.1, "Leeds", "2"), q("981", "981", "Over", "2.5", 1.8), q("981", "981", "Under", "2.5", 2), q("10143", "10143", "Over", "2.5", 1.85), q("10150", "10150", null, null, 1.65, "Yes"), q("10150", "10150", null, null, 2.1, "No"));
    expect(bet365.matches([f, { ...f, in_play: true }, { ...f, virtual: true }], "football")).toMatchObject([{ country: "Anglia", tournament: "Premier League" }]); expect(readFootballBook(bet365.markets(f, "football"), f)).toEqual({ home: 2.2, draw: 3.6, away: 3.1, over25: 1.8, under25: 2, btts_yes: 1.65, btts_no: 2.1 }); expect(bet365.markets(f, "football").some((x) => x.name === "de: 10143/10143")).toBe(true);
    const n = m("NY Knicks", "SA Spurs", "NBA", q("1453", "1453", "SA Spurs", "-5.5", 1.94), q("1453", "1453", "NY Knicks", "+5.5", 1.87), q("1453", "1454", "Over", "213.5", 1.95), q("1453", "1454", "Under", "213.5", 1.87), q("1453", "960", "SA Spurs", null, 1.47), q("1453", "960", "NY Knicks", null, 2.75));
    expect(view(readNba(bet365.markets(n, "nba"), { home_code: "NYK", away_code: "SAS" }).prices)).toEqual({ home: 2.75, away: 1.47, "hcp_home|5.5": 1.87, "hcp_away|-5.5": 1.94, "over|213.5": 1.95, "under|213.5": 1.87 });
    const h = m("FLA Panthers", "TB Lightning", "NHL", q("972", "1530", "Over", "5.5", 1.8), q("972", "1530", "Under", "5.5", 2), q("972", "972", "TB Lightning", "+1.5", 1.4), q("972", "972", "FLA Panthers", "-1.5", 2.9), q("972", "973", "TB Lightning", null, 2.05), q("972", "973", "FLA Panthers", null, 1.8));
    expect(view(readNhl(bet365.markets(h, "nhl"), { home_code: "FLA", away_code: "TBL" }).prices)).toEqual({ home: 1.8, away: 2.05, "hcp_home|-1.5": 2.9, "hcp_away|1.5": 1.4, "over|5.5": 1.8, "under|5.5": 2 });
    const t = m("Dino Prizmic", "Alexander Shevchenko", "ATP Brisbane", q("83", "83", null, null, 1.44, "Dino Prizmic"), q("83", "83", null, null, 2.75, "Alexander Shevchenko"), q("130107", "130107", "Over", "22.5", 1.9), q("130107", "130107", "Under", "22.5", 1.9)); expect(view(readTennis(bet365.markets(t, "tennis")).prices)).toEqual({ home: 1.44, away: 2.75, "games_over|22.5": 1.9, "games_under|22.5": 1.9 });
  });
  it("NFL z podglądu 31.12.2026, 0:34", () => {
    const b = "BAL Ravens", c = "CIN Bengals", x = m(c, b, "NFL", q("120503", "120501", b, null, 5.5), q("1441", "1441", b, "+11.5", 1.885), q("1441", "1441", c, "-11.5", 1.935), q("1441", "1442", "Over", "51.5", 1.877), q("1441", "1442", "Under", "51.5", 1.943), q("1441", "936", b, null, 5.5), q("1441", "936", c, null, 1.167));
    expect(view(readNfl(bet365.markets(x, "nfl"), { home_code: "CIN", away_code: "BAL" }).prices)).toEqual({ home: 1.167, away: 5.5, "hcp_home|-11.5": 1.935, "hcp_away|11.5": 1.885, "over|51.5": 1.877, "under|51.5": 1.943 });
  });
  it("klucz tylko z sekretu; dodatkowe nagłówki nie zmieniają tego, jak się przedstawiamy", async () => {
    expect(bet365.headers({})).not.toHaveProperty("x-api-key"); let sent: any; await polite("bet365_de", bet365.ORIGIN, { fetch: async (_u, i) => { sent = i!.headers; return new Response("{}"); } }, 0, { ...bet365.headers({ MOVIODDS_API_KEY: "k" }), "user-agent": "inny" })("/odds?sport=soccer"); expect(sent).toMatchObject({ "x-api-key": "k", "user-agent": AGENT });
  });
});
describe("William Hill Hiszpania, kształt z prób 31.12.2026", () => {
  type S = [string, string, number, number, string?]; let id = 0; const now = Date.parse("2026-12-31T09:00:00Z");
  const mk = (name: string, extra: object, ...s: S[]) => ({ id: "OB_MA" + ++id, name, marketGroupName: name, active: true, displayed: true, status: "A", ...extra, selections: s.map(([n, fbResult, currentPriceNum, currentPriceDen, selectionType]) => ({ name: n, fbResult, selectionType, currentPriceNum, currentPriceDen, active: true, displayed: true, status: "A" })) });
  const ev = (name: string, ...markets: ReturnType<typeof mk>[]): williamhill.Event => ({ id: "OB_EV" + ++id, name, startDateTime: "2026-12-31T18:00:00.000+0000", state: "PM", isInPlay: false, markets });
  const as = (e: williamhill.Event, name: string) => williamhill.matches([{ event: e, ...williamhill.competition(name) }])[0]!;
  it("NBA: „goście @ gospodarze”, handicap i suma", () => {
    const e = ev("San Antonio Spurs @ Charlotte Hornets", mk("Puntos con hándicap", { marketClass: "STATIC_HANDICAP_2WAY", line: 9.5 }, ["Charlotte Hornets +9.5 ", "-", 8, 11, "home"], ["San Antonio Spurs -9.5 ", "-", 1, 1, "away"]), mk("Total de puntos", { line: 206.5 }, ["Más de 206.5 ", "-", 10, 11], ["Menos de 206.5 ", "-", 10, 11]), mk("Ganador del partido", {}, ["San Antonio Spurs", "A", 1, 4], ["Charlotte Hornets", "H", 3, 1]));
    const m = nbaMatch(as(e, "NBA"), now)!; expect([m.home_code, m.start]).toEqual(["CHA", "2026-12-31T18:00:00.000Z"]);
    expect(view(readNba(williamhill.markets(e, "nba"), m).prices)).toEqual({ home: 4, away: 1.25, "hcp_home|9.5": 1.727, "hcp_away|-9.5": 2, "over|206.5": 1.909, "under|206.5": 1.909 });
  });
  it("piłka: „2 goles de ventaja” nigdy nie jest wynikiem meczu", () => {
    const three: S[] = [["Leeds", "H", 78, 100], ["Empate", "D", 5, 2], ["Everton", "A", 7, 2]], e = ev("Leeds \u208b Everton", mk("Ganador del Partido - 2 goles de ventaja", {}, ["Leeds", "H", 3, 4], ["Empate", "D", 5, 2], ["Everton", "A", 16, 5]), mk("Ganador del partido", { marketToken: "|90 Minutes - 2 Up - Spain|" }, ["Leeds", "H", 3, 4], ["Empate", "D", 5, 2], ["Everton", "A", 16, 5])), m = as(e, "Inglaterra - Premier League");
    expect(readFootballBook(williamhill.markets(e, "football"), m)).toEqual({}); e.markets!.push(mk("Ganador del partido", {}, ...three), mk("Partido Más/Menos 2.5 goles", { marketGroupName: "Total de goles Más/Menos 2.5 goles" }, ["Menos de 2.5", "-", 1, 1], ["Más de 2.5", "-", 4, 5]), mk("Ambos equipos marcarán", {}, ["Sí", "-", 7, 10], ["No", "-", 21, 20]));
    expect(readFootballBook(williamhill.markets(e, "football"), m)).toEqual({ home: 1.78, draw: 3.5, away: 4.5, over25: 1.8, under25: 2, btts_yes: 1.7, btts_no: 2.05 });
  });
  it("NFL i NHL z podglądu 31.12.2026; mecz drużyn w tenisie odpada", () => {
    const h = { marketClass: "STATIC_HANDICAP_2WAY" }, f = ev("Baltimore Ravens @ Cincinnati Bengals", mk("Hándicap", { ...h, line: -11.5 }, ["Cincinnati Bengals -11.5 ", "-", 10, 11, "home"], ["Baltimore Ravens +11.5 ", "-", 10, 11, "away"]), mk("Total de puntos del partido", { line: 51.5 }, ["Más de 51.5 Points", "-", 10, 11], ["Menos de 51.5 Points", "-", 10, 11]), mk("Ganador del partido", {}, ["Baltimore Ravens", "A", 21, 5], ["Cincinnati Bengals", "H", 2, 13]));
    expect(view(readNfl(williamhill.markets(f, "nfl"), nbaMatch(as({ ...f, startDateTime: "2027-01-01T01:15:00.000+0000" }, "NFL"), now, "nfl")!).prices)).toEqual({ home: 1.154, away: 5.2, "hcp_home|-11.5": 1.909, "hcp_away|11.5": 1.909, "over|51.5": 1.909, "under|51.5": 1.909 });
    const n = ev("Carolina Hurricanes @ Detroit Red Wings", mk("Apuestas con Puck Line (Prórroga incluida)", { ...h, line: 1.5 }, ["Detroit Red Wings +1.5 ", "-", 10, 11, "home"], ["Carolina Hurricanes -1.5 ", "-", 10, 11, "away"]), mk("Total de goles en el partido (Prórroga incluida)", { line: 6.5 }, ["Más de 6.5 goles", "-", 1, 1], ["Menos de 6.5 goles", "-", 4, 5]), mk("Ganador del partido", {}, ["Carolina Hurricanes", "A", 4, 11], ["Detroit Red Wings", "H", 21, 10]));
    expect(view(readNhl(williamhill.markets(n, "nhl"), nbaMatch(as(n, "NHL"), now, "nhl")!).prices)).toEqual({ home: 3.1, away: 1.364, "hcp_home|1.5": 1.909, "hcp_away|-1.5": 1.909, "over|6.5": 2, "under|6.5": 1.8 });
    expect(tennisMatch(as(ev("Croacia \u208b Kazajistán"), "United Cup"), now)).toBeNull(); expect(tennisMatch(as(ev("Dino Prizmic \u208b Alexander Shevchenko"), "United Cup - Individuales masculinos"), now)).not.toBeNull();
  });
  it("ligi i turnieje z hiszpańskich nazw", () => {
    const c = (n: string, kind: any) => williamhill.competitions({ competitionFilters: [{ competitions: [{ name: n, competition_id: "OB_TY1", hasMatches: true }] }] }, kind).mine.length;
    for (const n of ["Inglaterra - Premier League", "España - LaLiga EA Sports", "Escocia - William Hill Scottish Premiership", "Holanda - Eredivisie", "Alemania - Bundesliga", "Portugal - Primeira Liga"]) expect([n, c(n, "football")]).toEqual([n, 1]);
    for (const n of ["España - LaLiga Hypermotion", "Austria - Bundesliga", "Irlanda del Norte - Premiership", "Escocia - William Hill Scottish Championship", "Arabia Saudí - Premier League"]) expect([n, c(n, "football")]).toEqual([n, 0]);
    expect([c("NBA", "nba"), c("eBasketball NBA", "nba"), c("United Cup - Individuales masculinos", "tennis"), c("ITF Monastir", "tennis"), c("ATP Brisbane - Dobles", "tennis")]).toEqual([1, 0, 1, 0, 0]);
  });
  it("każda liga i rynek osobno, tylko listy, bez stron meczów", async () => {
    const asked: string[] = [], b = williamhill.williamhill(async (p) => { asked.push(p); return p.endsWith("/configuration") ? JSON.stringify({ competitionFilters: [{ competitions: [{ name: "Inglaterra - Premier League", competition_id: "OB_TY295", hasMatches: true }, { name: "Italia - Serie A", competition_id: "OB_TY321", hasMatches: true }] }] }) : JSON.stringify({ events: [], hasMore: false }); }, { provider: "williamhill_es", role: "predyktor_williamhill_es_ingest" });
    await b.football.discover(); expect(asked).toHaveLength(7); expect(asked.every((p) => p.startsWith("/data/ngs/matches-competitions/matches/es-es/OB_SP9"))).toBe(true); expect(asked.some((p) => p.includes("%2C"))).toBe(false);
  });
});
describe("1xBet Hiszpania, plik właściciela z 31.12.2026", () => {
  const E = (...x: Array<[number, number, number, number?]>) => x.map(([G, T, C, P]) => ({ G, T, C, ...(P === undefined ? {} : { P }) }));
  const g = (O1: string, O2: string, LE: string, e: onexbet.Game["E"], ae: onexbet.Game["AE"] = [], extra = {}): onexbet.Game => ({ I: 782717563, O1, O2, LE, S: 1798833600, E: e, AE: ae, TG: "", PN: "", V: "", ...extra });
  it("piłka: linia 2,5 także z listy dodatkowych; sumy kolejki i statystyki odpadają", () => {
    const x = g("Leeds United", "Everton", "England. Premier League", E([1, 1, 1.775], [1, 2, 3.64], [1, 3, 4.64], [4, 9, 2.93, 3], [4, 10, 1.408, 3], [21, 180, 1.89], [21, 181, 1.86]), [{ G: 4, ME: E([4, 9, 2.05, 2.5], [4, 10, 1.77, 2.5]) }]);
    const m = onexbet.matches([x, { ...x, O1: "Locales", O2: "Visitantes" }, { ...x, O1: "Locales (Apuestas especiales)", O2: "Visitante (Apuestas especiales)" }, { ...x, TG: "Faltas" }, { ...x, PN: "1 Mitad" }], "football"); expect(m).toHaveLength(1); expect(m[0]).toMatchObject({ country: "Anglia", tournament: "Premier League" });
    expect(readFootballBook(onexbet.markets(x, "football"), m[0]!)).toEqual({ home: 1.775, draw: 3.64, away: 4.64, over25: 2.05, under25: 1.77, btts_yes: 1.89, btts_no: 1.86 });
  });
  it("NBA i tenis; hokej tylko z wynikiem 60 minut", () => {
    const x = g("Charlotte Hornets", "San Antonio Spurs", "NBA", E([3, 7, 1.944, 8.5], [3, 8, 1.856, -8.5], [4, 9, 1.912, 206.5], [4, 10, 1.885, 206.5], [38, 401, 3.84], [38, 402, 1.26], [939, 3653, 4.36])), m = nbaMatch(onexbet.matches([x], "nba")[0]!, Date.parse("2026-12-31T09:00:00Z"))!;
    expect(view(readNba(onexbet.markets(x, "nba"), m).prices)).toEqual({ home: 3.84, away: 1.26, "hcp_home|8.5": 1.944, "hcp_away|-8.5": 1.856, "over|206.5": 1.912, "under|206.5": 1.885 });
    expect(view(readTennis(onexbet.markets(g("A B", "C D", "United Cup", E([1, 1, 1.5], [1, 3, 2.6], [4, 9, 1.9, 22.5], [4, 10, 1.9, 22.5])), "tennis")).prices)).toEqual({ home: 1.5, away: 2.6, "games_over|22.5": 1.9, "games_under|22.5": 1.9 });
    expect(view(readNhl(onexbet.markets(g("Detroit Red Wings", "Carolina Hurricanes", "NHL", E([1, 1, 4.2], [1, 2, 4.6], [1, 3, 1.6], [4, 9, 1.9, 5.5], [4, 10, 1.9, 5.5])), "nhl"), { home_code: "DET", away_code: "CAR" }).prices)).toEqual({ home60: 4.2, draw60: 4.6, away60: 1.6 });
  });
  it("ligi z menu", () => { const d = { Value: [{ I: 1, L: [{ L: "Inglaterra. Premier League", LE: "England. Premier League", LI: 88637 }, { L: "España. Segunda División", LI: 27687 }, { L: "x", LI: 1, SC: [{ LE: "Spain. La Liga", LI: 127733 }] }] }] }; expect(onexbet.champs(d, "football").mine.map((c) => c.id)).toEqual([88637, 127733]); });
});
describe("Betsson Włochy, plik właściciela z 31.12.2026", () => {
  const row = (cs: number, d: string, h: number, ...q: number[]) => ({ cs, d, h, eqs: q.map((x, i) => ({ ce: i + 1, q: x })) }), e = (IT: string, ts: string, ...scs: ReturnType<typeof row>[]): betsson.Event => ({ p: 36533, a: 6492, dsl: { IT }, ts, lv: false, sh: true, ant: false, scs });
  it("NBA: odwrócony znak handicapu, najpierw „poniżej”, czas rzymski", () => {
    const x = e("New Orleans Pelicans - La Lakers", "20270101 02:00:00", row(110, "T/T", 0, 545, 114), row(26, "T/T INFO1 HANDICAP", -1150, 193, 185), row(14863, "U/O (INCL. OT)", 22650, 188, 189)), m = nbaMatch(betsson.matches([{ event: x, country: "USA", tournament: "NBA" }])[0]!, Date.parse("2026-12-31T09:00:00Z"))!;
    expect([m.start, m.home_code, m.away_code]).toEqual(["2027-01-01T01:00:00.000Z", "NOP", "LAL"]); expect(betsson.rome("20270701 20:00:00")).toBe("2027-07-01T18:00:00.000Z");
    expect(view(readNba(betsson.markets(x, "nba"), m).prices)).toEqual({ home: 5.45, away: 1.14, "hcp_home|11.5": 1.93, "hcp_away|-11.5": 1.85, "over|226.5": 1.89, "under|226.5": 1.88 });
  });
  it("piłka, hokej i tenis", () => {
    const f = e("Leeds - Everton", "20270101 21:00:00", row(3, "1X2", 0, 180, 360, 450), row(7989, "U/O", 50, 1000, 102), row(7989, "U/O", 250, 175, 203), row(18, "GG/NG", 0, 190, 185), row(15, "1X", 0, 120, 430)); expect(readFootballBook(betsson.markets(f, "football"), { home: "Leeds", away: "Everton" })).toEqual({ home: 1.8, draw: 3.6, away: 4.5, under25: 1.75, over25: 2.03, btts_yes: 1.9, btts_no: 1.85 });
    expect(view(readNhl(betsson.markets(e("Detroit Red Wings - Carolina Hurricanes", "20261231 20:00:00", row(293, "1X2 (SOLO TR)", 0, 420, 450, 158), row(2, "TESTA A TESTA", 0, 310, 136)), "nhl"), { home_code: "DET", away_code: "CAR" }).prices)).toEqual({ home: 3.1, away: 1.36, home60: 4.2, draw60: 4.5, away60: 1.58 });
    expect(view(readTennis(betsson.markets(e("Prizmic D. - Shevchenko A.", "20270101 03:00:00", row(20540, "T/T (ESCL. RITIRO)", 0, 153, 240)), "tennis")).prices)).toEqual({ home: 1.53, away: 2.4 });
  });
  it("z menu tylko ligi z meczami; jedno pytanie na ligę", async () => {
    const t = (id: number, IT: string, ba: number) => ({ id, dsl: { IT }, ba }), menu = { sps: [{ id: 1, cts: [{ id: 1, dsl: { IT: "INGHILTERRA" }, tns: [t(1, "Premier League", 319), t(3, "League One", 319)] }, { id: 46, dsl: { IT: "TURCHIA" }, tns: [t(62, "Super Lig", 1924)] }, { id: 33, dsl: { IT: "BELGIO" }, tns: [t(-1162, " Pro League", 319)] }] }] }, asked: string[] = [];
    const b = betsson.betsson(async (p) => { asked.push(p); return p === "/robots.txt" ? "User-agent: *\nDisallow: /admin" : JSON.stringify(p.includes("getMenu") ? menu : { avs: null }); }, { provider: "betsson_it", role: "predyktor_betsson_it_ingest" }); await b.football.discover(); await b.football.discover(); expect(asked).toHaveLength(4); expect(asked[2]).toContain("tournamentId=1&idAggregata=319");
  });
});
describe("robots.txt", () => {
  it("zakaz to odmowa, wygrywa najdłuższa reguła, inne roboty nas nie dotyczą", async () => {
    const t = "User-agent: Bot\nDisallow: /\n\nUser-agent: *\nDisallow: /service/ # x\nAllow: /service/oldfeedline/\nDisallow: /*.pdf$"; expect(["/a", "/service/x", "/service/oldfeedline/y?z=1", "/b.pdf", "/b.pdf?x"].map((p) => robotsAllow(t, p))).toEqual([true, false, true, false, true]);
    const asked: string[] = [], get = withRobots("x_es", async (p) => { asked.push(p); return p === "/robots.txt" ? t : "ok"; }); await expect(get("/service/x")).rejects.toThrow("HTTP 403 (robots.txt"); expect(await get("/a")).toBe("ok"); expect(asked).toEqual(["/robots.txt", "/a"]);
    await expect(withRobots("x_es", async (p) => (p === "/robots.txt" ? "" : "<!DOCTYPE html><title>Acceso restringido</title>"))("/a")).rejects.toThrow("HTTP 403 (strona zamiast danych: Acceso restringido)");
    await expect(withRobots("x_es", async () => { throw new Error("x_es HTTP 403"); })("/a")).rejects.toThrow("403"); expect(await withRobots("x_es", async (p) => { if (p === "/robots.txt") throw new Error("x_es HTTP 404"); return "ok"; })("/a")).toBe("ok");
  });
});
describe("odmowa i zabezpieczenia", () => {
  const net = (r: () => Response, url = "") => { const calls: any[] = []; return { calls, fetch: async (_u: string, i: any) => { calls.push(i.headers["user-agent"]); const x = r(); if (url) Object.defineProperty(x, "url", { value: url }); return x; } }; };
  it("403, test antybotowy, inna domena i strona o blokadzie to odmowa", async () => {
    for (const n of [net(() => new Response("", { status: 403 })), net(() => new Response("ok", { headers: { "cf-mitigated": "challenge" } })), net(() => new Response("ok"), "https://inna.example/x"), net(() => new Response("ok"), "https://help.a.de/closed"), net(() => new Response("<h3>Country blocked</h3>"))]) await expect(polite("x_de", "https://www.a.de", n, 0)("/p")).rejects.toThrow("HTTP 403");
    const good = net(() => new Response("ok"), "https://www.a.de/p"); expect(await polite("x_de", "https://www.a.de", good, 0)("/p")).toBe("ok"); expect(good.calls).toEqual([AGENT]);
  });
  it("Worker bez tokenu nie pyta bukmachera, a w trybie odczytu nie zapisuje", async () => {
    const n = net(() => new Response("", { status: 500 })), env = { BOOK: "betano", EGRESS: n, SYNC_TOKEN: "t", PROVIDER_MODE: "preview", WRITE_ENABLED: "false" };
    expect((await worker.fetch(new Request("https://w/football/preview"), env)).status).toBe(401); expect(n.calls).toEqual([]);
    const ref = { id: "1", league: "E0", tournament: "Premier League", start: "2027-01-01T20:00:00Z", home: "A", away: "B" };
    expect((await worker.fetch(new Request("https://w/football/sync", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ matches: [ref] }) }), env)).status).toBe(503); expect(n.calls).toEqual([]);
  });
  it("partia: odmowa jednej firmy zatrzymuje tylko ją; bez tokenu firma jest pomijana", async () => {
    const books = germanBooks("winamax=https://w.example,betano=https://b.example,betway=https://y.example", { WINAMAX_DE_SYNC_TOKEN: "w", BETANO_DE_SYNC_TOKEN: "b" }); expect(books.map((b) => b.name)).toEqual(["winamax", "betano"]); expect(germanBooks("", {})).toEqual([]); expect(germanBooks("williamhill=https://h.example", { WILLIAMHILL_ES_SYNC_TOKEN: "h" })).toHaveLength(1); expect(germanBooks("williamhill=https://h.example", { WILLIAMHILL_DE_SYNC_TOKEN: "h" })).toEqual([]);
    const step = { do: async (_n: string, a: any, b?: any) => (b ?? a)() } as any, http = () => ({ read: async (u: string) => { if (u.includes("w.example")) throw new Error("winamax_de HTTP 403"); return { events: [] }; }, write: async () => ({}) });
    const r = await collectGermany(step, books, http); expect(Object.keys(r.winamax_de!)).toEqual(["football"]); expect(Object.keys(r.betano_de!)).toHaveLength(6);
    const es = await collectGermany(step, [{ name: "williamhill", url: "https://h.example", token: "h" }], () => ({ read: async () => ({ events: [] }), write: async () => ({ discovered: 2, read: 2, prices: 14 }) })); expect(es.williamhill_es!.football).toMatchObject({ prices: 14 });
  });
});
