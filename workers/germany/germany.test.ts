import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ WorkflowEntrypoint: class {} }));
import { readFootballBook, view } from "./test-util";
import { nbaMatch, readNba } from "../shared/nba";
import { readNhl } from "../shared/nhl";
import { leagueCode } from "../shared/football";
import { readTennis } from "../shared/tennis-book";
import { collectGermany, germanBooks } from "../odds-orchestrator/germany";
import * as betano from "./betano"; import * as betway from "./betway"; import * as winamax from "./winamax";
import { AGENT, polite } from "./http"; import { league } from "./names";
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
    const books = germanBooks("winamax=https://w.example,betano=https://b.example,betway=https://y.example", { WINAMAX_DE_SYNC_TOKEN: "w", BETANO_DE_SYNC_TOKEN: "b" }); expect(books.map((b) => b.name)).toEqual(["winamax", "betano"]); expect(germanBooks("", {})).toEqual([]);
    const step = { do: async (_n: string, a: any, b?: any) => (b ?? a)() } as any, http = () => ({ read: async (u: string) => { if (u.includes("w.example")) throw new Error("winamax_de HTTP 403"); return { events: [] }; }, write: async () => ({}) });
    const r = await collectGermany(step, books, http); expect(Object.keys(r.winamax_de!)).toEqual(["football"]); expect(Object.keys(r.betano_de!)).toHaveLength(6);
  });
});
