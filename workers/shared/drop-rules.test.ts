import { describe, expect, it } from "vitest";
import { evaluateOffer, evaluatePlayers, judged, signal, totalDirection, type NbaForm, type RuleOffer } from "./drop-rules";
import type { Market, Selection } from "../user-api/sport-tips";

const B = ["sts", "efortuna", "betclic", "superbet", "lvbet", "betfan"];
/** Kursy: otwarcie i spadki w % u kolejnych bukmacherów. */
const sel = (key: string, open: number, drops: number[], line: number | null = null): Selection => {
  const books = drops.map((d, i) => ({ provider: B[i]!, open, current: open * (1 - d / 100), change_pct: -d, history: [] as [] }));
  return { selection_key: key, line, label: key, best: { provider: B[0]!, odds: Math.max(...books.map((b) => b.current)) }, books };
};
const mk = (market_key: string, line: number | null, ...selections: Selection[]): Market => ({ market_key, line, name: market_key, selections });
const offer = (sport: RuleOffer["sport"], markets: Market[], more: Partial<RuleOffer> = {}): RuleOffer => ({ sport, match_key: "m1", league: "L", home: "H", away: "A", home_key: "BOS", away_key: "MIA", start_at: "2026-12-26T00:00:00Z", refs: [], markets, ...more });
const run = (o: RuleOffer, form?: NbaForm) => evaluateOffer(o, form).map((p) => `${p.rules.join("+")} ${p.market_key} ${p.selection.selection_key}${p.selection.line ?? ""}`);
const T = "TENNIS_MATCH_", still = [0, 0, 0];

describe("reguły spadków", () => {
  it("żelazna zasada: 3 bukmacherów z wymaganym spadkiem", () => {
    expect(signal(sel("x", 2, [5, 5, 4.9, 4.9]).books, 5)).toBeNull();
    expect(signal(sel("x", 2, [5, 6, 9, 0]).books, 5)).toMatchObject({ open: 2, drop: expect.closeTo(6), books: [{ provider: "betclic", drop_pct: 9 }, { drop_pct: 6 }, { drop_pct: 5 }] });
    expect(run(offer("tennis", [mk(T + "WINNER", null, sel("player_a", 1.7, [12, 12]), sel("player_b", 2.2, still))]))).toEqual([]);
  });
  it("MLS remis: model 3 pp nad kursami, 3 bukmacherów, kurs 3,00–4,50; inne ligi nigdy (30.12.2026, 12:34)", () => {
    const go = (p_draw: number | undefined, x = 4, league = "MLS", books = still) => run(offer("football", [mk("FOOTBALL_1X2", null, sel("home", 2, books), sel("draw", x, books), sel("away", 3.7, books))], { league, p_draw }));
    // Kursy 2,00 / 4,00 / 3,70 bez marży dają remisowi ok. 24%.
    expect(go(0.28)).toEqual(["MLS remis FOOTBALL_1X2 draw"]); expect(go(0.26)).toEqual([]); expect(go(undefined)).toEqual([]); expect(go(0.28, 4, "Premier League")).toEqual([]); expect(go(0.35, 4.8)).toEqual([]); expect(go(0.35, 4, "MLS", [0, 0])).toEqual([]);
  });
  it("tenis 1–4", () => {
    const extra = [mk(T + "SET_HANDICAP", 1.5, sel("player_a", 1.4, still, 1.5), sel("player_b", 2.8, still, -1.5)), mk(T + "TOTAL_GAMES", 20.5, sel("over", 1.6, [0, 0, 0, 0], 20.5), sel("under", 2.3, [0, 0, 0, 0], 20.5)), mk(T + "TOTAL_GAMES", 21.5, sel("over", 1.85, [0, 0, 0, 0], 21.5), sel("under", 1.9, [0, 0, 0, 0], 21.5))];
    const t = (open: number, d: number) => run(offer("tennis", [mk(T + "WINNER", null, sel("player_a", open, [d, d, d]), sel("player_b", 1.8, still)), ...extra]));
    expect(t(1.7, 5)).toEqual([`Tenis 1 ${T}WINNER player_a`]);
    expect(t(1.45, 9)).toEqual([]);
    expect(t(2.1, 6)).toEqual([`Tenis 2 ${T}SET_HANDICAP player_a1.5`]);
    expect(t(2.1, 8)).toEqual([`Tenis 2 ${T}SET_HANDICAP player_a1.5`]);
    expect(t(2.1, 9)).toEqual([`Tenis 2 ${T}WINNER player_a`]);
    expect(t(2.6, 9)).toEqual([]);
    expect(t(2.6, 10)).toEqual([`Tenis 3 ${T}TOTAL_GAMES over21.5`]);
    expect(t(4.2, 15)).toEqual([]);
    expect(run(offer("tennis", [mk(T + "SET_SCORE", null, sel("2:0", 2.2, [6, 6, 6]), sel("0:2", 4, [7, 7, 7]), sel("1:2", 5, [9, 9]))]))).toEqual([`Tenis 4 ${T}SET_SCORE 0:2`]);
  });
  it("piłka: faworyt, over albo BTTS według większego spadku, underdog przy stojącym remisie", () => {
    const draw = (d: number) => sel("draw", 3.4, [d, d, d]).books, W = "FOOTBALL_1X2";
    expect(run(offer("football", [mk(W, null, sel("home", 1.8, [5, 6, 7]), sel("away", 4, still))]))).toEqual([`Piłka 1 ${W} home`]);
    const two = (o: number, b: number, d = 6) => run(offer("football", [mk(W, null, sel("home", 2.1, [d, d, d]), sel("away", 3, still)), mk("FOOTBALL_TOTAL_GOALS", 2.5, sel("over", 1.9, [o, o, o], 2.5), sel("under", 1.9, still, 2.5)), mk("FOOTBALL_BTTS", null, sel("yes", 1.8, [b, b, b]), sel("no", 1.9, still))]));
    expect(two(3, 2)).toEqual(["Piłka 2 FOOTBALL_TOTAL_GOALS over2.5"]); expect(two(2, 3)).toEqual(["Piłka 2 FOOTBALL_BTTS yes"]); expect(two(0, 0)).toEqual([]); expect(two(3, 2, 9)).toEqual([]);
    const dog = (d: number, x: number, open = 4) => run(offer("football", [mk(W, null, sel("home", 1.95, still), sel("away", open, [d, d, d]))], { draw: draw(x) }));
    expect(dog(12, 2)).toEqual([`Piłka 3 ${W} away`]); expect(dog(12, -3)).toEqual([`Piłka 3 ${W} away`]); expect(dog(12, 8)).toEqual([]); expect(dog(10, 0)).toEqual([]); expect(dog(12, 0, 1.94)).toEqual([]);
    expect(run(offer("football", [mk(W, null, sel("home", 1.95, still), sel("away", 4, [12, 12, 12]))]))).toEqual([]);
  });
  it("NBA: główna linia, 1. kwarta dla underdoga, zwycięzca z sumą według średnich", () => {
    const W = "NBA_WINNER", form = (f: number, a: number): NbaForm => ({ teams: new Map([["BOS", { games: 28, for: f, against: a }], ["MIA", { games: 28, for: f, against: a }], ["LAL", { games: 28, for: 111, against: 111 }]]), players: new Map() });
    const combo = mk("NBA_WINNER_TOTAL", 220.5, ...["home_over", "home_under", "away_over", "away_under"].map((k) => sel(k, 3.5, still, 220.5))), o = offer("nba", [mk(W, null, sel("home", 2, [8, 8, 8]), sel("away", 1.8, still)), combo]);
    expect(run(o)).toEqual([`NBA 1 ${W} home`]);
    expect(run(o, form(115, 112))).toEqual([`NBA 1 ${W} home`, "NBA 4 NBA_WINNER_TOTAL home_over220.5"]);
    expect(run(o, form(106, 105))).toEqual([`NBA 1 ${W} home`, "NBA 4 NBA_WINNER_TOTAL home_under220.5"]);
    expect(run(o, form(111, 111))).toEqual([`NBA 1 ${W} home`]);
    const q = [mk("NBA_Q1_WINNER", null, sel("home", 1.5, still), sel("away", 2.6, still)), mk("NBA_Q1_HANDICAP", -3.5, sel("home", 1.9, still, -3.5), sel("away", 1.9, still, 3.5))], dog = mk(W, null, sel("home", 1.2, still), sel("away", 4.5, [5, 5, 5]));
    expect(run(offer("nba", [dog, ...q]))).toEqual(["NBA 2 NBA_Q1_HANDICAP away3.5"]); expect(run(offer("nba", [dog, q[0]!]))).toEqual(["NBA 2 NBA_Q1_WINNER away"]); expect(run(offer("nba", [dog]))).toEqual([]);
  });
  it("NBA 4: profil drużyn, a przy mieszanym strona spadku sumy u trzech", () => {
    const t = (f: number, a: number) => ({ games: 28, for: f, against: a }), off = t(120, 116), def = t(106, 104), form: NbaForm = { teams: new Map([["BOS", off], ["MIA", def], ["LAL", t(112, 112)]]), players: new Map() };
    const mv = (open_line: number, line: number, over: [number, number] = [1.9, 1.9], under: [number, number] = [1.9, 1.9]) => ({ provider: "x", open_line, line, over, under });
    expect(totalDirection(off, off, form)?.side).toBe("over"); expect(totalDirection(def, def, form)?.side).toBe("under"); expect(totalDirection(off, def, form)).toBeNull();
    expect(totalDirection(off, def, form, [mv(220.5, 222.5), mv(220.5, 221.5), mv(221.5, 221.5, [1.9, 1.8], [1.9, 2])])?.side).toBe("over");
    expect(totalDirection(off, def, form, [mv(220.5, 218.5), mv(220.5, 219.5), mv(220.5, 220.5)])).toBeNull();
    expect(totalDirection(off, def, form, [mv(220.5, 218.5), mv(220.5, 219.5), mv(220.5, 220, [1.9, 2], [1.9, 1.8]), mv(220.5, 222.5)])?.side).toBe("under");
    // Średnie 223: over dopiero, gdy linia jest o co najmniej 4 niżej i spadki też wskazują over.
    const go = (line: number, move: number) => run(offer("nba", [mk("NBA_WINNER", null, sel("home", 1.4, [8, 8, 8]), sel("away", 3, still)), mk("NBA_WINNER_TOTAL", line, ...["home_over", "home_under"].map((k) => sel(k, 3.5, still, line)))], { total_moves: [1, 2, 3].map(() => mv(line, line + move)) }), form);
    expect([go(219, 2), go(220, 2), go(219, -2), go(227, -2)]).toEqual([["NBA 4 NBA_WINNER_TOTAL home_over219"], [], [], ["NBA 4 NBA_WINNER_TOTAL home_under227"]]);
  });
  it("NHL i CS2", () => {
    const g = (open: number, d: number) => run(offer("nhl", [mk("NHL_WINNER", null, sel("home", open, [d, d, d]), sel("away", 1.9, still))]));
    expect([g(2.2, 8), g(2.2, 7.9), g(2.5, 9), g(3.1, 8), g(3.5, 8)]).toEqual([["NHL 1 NHL_WINNER home"], [], [], ["NHL 2 NHL_WINNER home"], []]);
    const c = (open: number, d: number) => run(offer("cs2", [mk("CS2_WINNER", null, sel("home", open, [d, d, d]), sel("away", 1.9, still))]));
    expect([c(1.7, 8), c(1.7, 7), c(2, 10)]).toEqual([["CS2 1 CS2_WINNER home"], [], []]);
  });
  it("zawodnik NBA: pokrywana linia i mały spadek na tej samej linii u trzech", () => {
    const now = Date.parse("2026-12-25T12:00:00Z"), pts = [25, 22, 28, 30, 21, 26, 27, 24, 31, 19, 28, 26], form: NbaForm = { teams: new Map(), players: new Map([["curry stephen", { name: "Stephen Curry", team: "BOS", last_game: "2026-12-23", pts }]]) };
    const line = (provider: string, open: [number, number, number], current: [number, number, number]) => ({ provider, id: provider, open: { "curry stephen|pts": open }, current: { "curry stephen|pts": current } });
    const o = offer("nba", [], { refs: B.map((p) => ({ provider: p, id: p })) }), rows = B.slice(0, 3).map((p) => line(p, [23.5, 1.9, 1.85], [23.5, 1.86, 1.9]));
    const r = evaluatePlayers(o, rows, form, now);
    expect(r).toHaveLength(1); expect(r[0]).toMatchObject({ market_key: "NBA_PLAYER_POINTS", selection: { selection_key: "curry stephen|over", line: 23.5, label: "Stephen Curry powyżej 23,5 punktu" }, rules: ["NBA 3"] }); expect(r[0]!.evidence[0]!.note).toContain("Pokrył w 9 z ostatnich 12");
    expect(evaluatePlayers(o, rows.slice(0, 2), form, now)).toEqual([]);
    expect(evaluatePlayers(o, [...rows.slice(0, 2), line("superbet", [24.5, 1.9, 1.85], [23.5, 1.8, 1.9])], form, now)).toEqual([]);
    expect(evaluatePlayers(o, rows, form, now + 20 * 86400e3)).toEqual([]);
  });
  it("mecz bez trzech bukmacherów nie wygasza propozycji", () => {
    expect([judged(offer("nba", [mk("NBA_WINNER", null, sel("home", 2, still))])), judged(offer("nba", [mk("NBA_WINNER", null, sel("home", 2, [0, 0]))])), judged(offer("nba", [mk("NBA_Q1_WINNER", null, sel("home", 2, still))]))]).toEqual([true, false, false]);
  });
});
