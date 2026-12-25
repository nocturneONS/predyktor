import { again } from "./winamax";
import { afterEach, describe, expect, it, vi } from "vitest";
import state from "./__fixtures__/winamax.json";
import { readPrices, toMatch } from "../shared/football";
import { readNba } from "../shared/nba";
import { readNhl } from "../shared/nhl";
import worker from "./index";
import { readState, toMatches, toRawMarkets, type WinamaxState } from "./winamax-page";

const list = state.list as unknown as WinamaxState, match = state.match as unknown as WinamaxState, now = Date.parse("2026-12-25T08:00:00Z");
const html = (s: unknown) => `<script type="text/javascript">\n var PRELOADED_STATE = ${JSON.stringify(s)};var BETTING = {"a":1};</script>`;
const all = { home: 2.45, draw: 3.6, away: 2.35, over25: 1.56, under25: 1.9, btts_yes: 1.48, btts_no: 2 };
afterEach(() => vi.unstubAllGlobals());

describe("Winamax.fr: publiczna strona", () => {
  it("wycina stan ze strony, także gdy w tekście są nawiasy i cudzysłowy", () => {
    const s = { ...list, teasers: [{ rule: 'a } { "b" \\' }] }; expect(readState(html(s))).toEqual(s);
    expect(() => readState("<html></html>")).toThrow(/brak stanu/); expect(() => readState('PRELOADED_STATE = {"a":{')).toThrow(/ucięty/); expect(() => readState('PRELOADED_STATE = {"a":1}')).toThrow(/niepełny/);
  });
  it("mecze trafiają do naszych lig, zakład na mistrza odpada", () => {
    const m = toMatches(list, 1); expect(m).toHaveLength(3);
    expect(m.map((x) => toMatch(x, now, 12 * 86400e3)?.league)).toEqual(["F1", "F1", "E1"]);
    expect(toMatch(m.find((x) => x.home === "Brest")!, now, 12 * 86400e3)).toMatchObject({ id: "72036364", away: "Marseille", start: "2027-01-02T16:00:00.000Z" });
  });
  it("prawdziwy mecz: 1X2, 2,5 gola i obie strzelą; połowy i rynki drużyn odpadają", () => {
    const r = readPrices(toRawMarkets(match, "72036364", "football"), { home: "Brest", away: "Marseille" });
    expect(Object.fromEntries(r.prices.map((p) => [p.pick, p.price]))).toEqual(all); expect(r.ambiguous).toEqual([]);
  });
  it("NBA i NHL po numerach rynków; druga kwarta i nieznany rynek odpadają", () => {
    let id = 0; const st = { matches: {}, bets: {}, outcomes: {}, odds: {} } as WinamaxState;
    const bet = (marketId: number, sv: string | null, outs: Array<[string, string, number]>, title = "x") => { const b = ++id; st.bets[b] = { betId: b, matchId: 7, marketId, specialBetValue: sv, available: true, betTitle: title, outcomes: outs.map(([label, code, o]) => { const k = ++id; st.outcomes[k] = { label, code, available: true }; st.odds[k] = o; return k; }) }; };
    const N = "New York Knicks", S = "San Antonio Spurs", F = "Florida Panthers", T = "Tampa Bay Lightning";
    bet(219, "type=prematch", [[N, "4", 2.7], [S, "5", 1.42]]); bet(223, "hcp=6.5", [[N + " +6.5", "a", 1.84], [S + " -6.5", "b", 1.8]]); bet(225, "total=221.5", [["Plus de 221,5", "over", 1.82], ["Moins de 221,5", "under", 1.82]]);
    bet(235, "quarternr=1", [[N, "1", 2.3], ["Match nul", "x", 13], [S, "2", 1.62]]); bet(236, "quarternr=1|total=55.5", [["Plus", "over", 1.8], ["Moins", "under", 1.78]]); bet(236, "quarternr=2|total=57.5", [["Plus", "over", 1.8], ["Moins", "under", 1.8]]);
    const nba = readNba(toRawMarkets(st, "7", "nba"), { home_code: "NYK", away_code: "SAS" }), view = (p: Array<{ pick: string; line: number | null; price: number }>) => Object.fromEntries(p.map((x) => [x.pick + (x.line === null ? "" : "|" + x.line), x.price]));
    expect(view(nba.prices)).toEqual({ home: 2.7, away: 1.42, "hcp_home|6.5": 1.84, "hcp_away|-6.5": 1.8, "over|221.5": 1.82, "under|221.5": 1.82, q1_home: 2.3, q1_away: 1.62, "q1_over|55.5": 1.8, "q1_under|55.5": 1.78 });
    st.bets = {}; bet(1, "type=prematch", [[F, "1", 2.2], ["Match nul", "x", 3.8], [T, "2", 2.5]]); bet(406, null, [[F, "4", 1.76], [T, "5", 1.84]]); bet(410, "hcp=-1.5", [[F + " -1.5", "a", 2.55], [T + " +1.5", "b", 1.36]]); bet(412, "total=5.5", [["Plus", "over", 1.6], ["Moins", "under", 2]]); bet(446, "periodnr=1|total=5.5", [["Plus", "over", 9], ["Moins", "under", 1.02]]);
    expect(view(readNhl(toRawMarkets(st, "7", "nhl"), { home_code: "FLA", away_code: "TBL" }).prices)).toEqual({ home60: 2.2, draw60: 3.8, away60: 2.5, home: 1.76, away: 1.84, "hcp_home|-1.5": 2.55, "hcp_away|1.5": 1.36, "over|5.5": 1.6, "under|5.5": 2 });
  });
  it("Worker tylko czyta i zatrzymuje się po odmowie", async () => {
    const call = (p: string, method = "GET") => worker.fetch(new Request("https://x" + p, { method }), {});
    expect((await call("/winamax/football/sync", "POST")).status).toBe(401);
    const f = vi.fn(async (_url: string) => new Response("nie", { status: 403 })); vi.stubGlobal("fetch", f);
    const r = await call("/winamax/football/discover"); expect(r.status).toBe(502); expect(await r.json()).toMatchObject({ error: "winamax_fr HTTP 403" }); expect(f).toHaveBeenCalledTimes(1);
  });
  it("niepełna strona dostaje jedną ponowną próbę, odmowa żadnej", async () => {
    let n = 0; expect(await again(async () => { if (!n++) throw new Error("winamax_fr: niepełny stan strony"); return "ok"; })).toBe("ok");
    n = 0; await expect(again(async () => { n++; throw new Error("winamax_fr HTTP 403"); })).rejects.toThrow("403"); expect(n).toBe(1);
  });
});
