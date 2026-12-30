import { describe, expect, it } from "vitest";
import { playerMarkets, withPlayerMarkets } from "./player-markets";
import type { Offer } from "./sport-tips";
import { ADDED_KEY, addedPredictions, addedStats, cs2View, modelPrediction, statLines, tipStats } from "./tip-stats";

const team = (n: number, games: any[], h2h: any, s: any) => ({ n, s, l5: s, games, h2h });
describe("statystyki do szczegółów typu", () => {
  it("kartki z meczów piłki: razem w formie i w bezpośrednich, a bez danych w źródle ich nie ma (28.12.2026)", async () => {
    const o = { sport: "football", home: "Burnley", away: "Lincoln City", home_key: "Burnley", away_key: "Lincoln" }, v = (h2h: any) => team(1, [["2026-12-19", "Stoke", 1, 3, 3, 1, 0], ["2016-01-01", "Stoke", 0, 1, 0]], h2h, { xg: 1, xga: 1, sot: 1, conv: 1 });
    const st = (await tipStats((async () => [{ key: "Burnley", name: "Burnley", view: v({ Lincoln: [0, 0, 1, [["2026-10-24", 0, 1, 4, 2, 0]]] }) }, { key: "Lincoln", name: "Lincoln", view: v({}) }]) as any, o as any, "FOOTBALL_1X2", "home", null))!;
    expect(st.a.games[0].cards).toEqual([1, 0]); expect(st.a.games[1]).not.toHaveProperty("cards"); expect(st.h2h.games[0]).toEqual({ date: "2026-10-24", home: false, score: "4:1", cards: [2, 0] });
  });
  it("piłka: remis, bezpośrednie mecze i wynik zapisany od gospodarza", async () => {
    const s = { xg: 1.53, xga: 1.78, sot: 4.6, conv: null }, sql = (async () => [
      { key: "Kilmarnock", name: "Kilmarnock", view: team(19, [["2026-12-19", "Falkirk", 0, 2, 2], ["2026-12-12", "Dundee", 1, 3, 1]], { Falkirk: [2, 1, 0, [["2026-12-19", 0, 2, 2]]] }, s) },
      { key: "Falkirk", name: "Falkirk", view: team(19, [["2026-12-19", "Kilmarnock", 1, 2, 2]], {}, s) }]) as any;
    const st = (await tipStats(sql, { sport: "football", home: "Kilmarnock", away: "Falkirk", home_key: "Kilmarnock", away_key: "Falkirk" }, "FOOTBALL_1X2", "home", null))!;
    expect(st).toMatchObject({ kind: "match", sport: "football", as_of: "2026-12-19", h2h: { a: 2, d: 1, b: 0, games: [{ score: "2:2", home: false }] } });
    expect(st.a.games[0]).toEqual({ date: "2026-12-19", opp: "Falkirk", home: false, win: false, draw: true, score: "2:2" }); expect(st.a.games[1]).not.toHaveProperty("draw");
    expect(st.rows.map((r: any) => r.key)).toEqual(["xg", "xga", "sot"]);
    const facts = statLines(st); expect(facts[0]).toBe("Kilmarnock, gole oczekiwane (xG): w sezonie 1,53, w 5 ostatnich meczach 1,53."); expect(facts.at(-1)).toContain("remisy 1");
  });
  it("hokej: rywale pełnymi nazwami; brak drużyny = brak statystyk", async () => {
    const v = team(1, [["2026-12-20", "ANA", 1, 3, 2]], {}, { gf: 3, ga: 2, sog: 30, pp: 7, pk: 6 }), rows = [{ key: "CBJ", name: "Columbus Blue Jackets", view: v }, { key: "ANA", name: "Anaheim Ducks", view: null }], o = { sport: "nhl", home: "a", away: "b", home_key: "CBJ", away_key: "EDM" };
    expect(await tipStats((async () => rows) as any, o, "NHL_WINNER", "home", null)).toBeNull();
    const st = (await tipStats((async () => [...rows, { key: "EDM", name: "Edmonton Oilers", view: v }]) as any, o, "NHL_WINNER", "home", null))!; expect(st.a.games[0].opp).toBe("Anaheim Ducks"); expect(st.h2h).toEqual({ a: 0, b: 0, games: [] });
  });
  it("CS2: procent meczów i map z obu stron, stare mecze tylko w bezpośrednich", () => {
    const r = (day: string, home_id: string, away_id: string, home_maps: number, away_maps: number, recent = true) => ({ day, home_id, away_id, home: "D" + home_id, away: "D" + away_id, home_maps, away_maps, recent });
    const v = cs2View([r("2026-12-02", "1", "3", 2, 0), r("2026-12-01", "2", "1", 2, 1), r("2024-01-01", "1", "2", 2, 0, false)], "1", "2");
    expect(v).toMatchObject({ n: 2, s: { won: 50, maps: 60 } }); expect(v.h2h["2"]).toEqual([1, 0, 1, [["2026-12-01", 0, 1, 2], ["2024-01-01", 1, 2, 0]]]); expect(v.games[1]).toEqual(["2026-12-01", "D2", 0, 1, 2]);
  });
});

describe("gole i starsze typy (27.12.2026, 14:07)", () => {
  const s = { xg: 1, xga: 1, sot: 4, conv: 30 }, A = team(6, [["2026-12-19", "x", 0, 2, 2], ["2026-12-12", "x", 1, 3, 1], ["2026-12-05", "x", 1, 0, 0], ["2026-12-02", "x", 1, 1, 0], ["2026-12-01", "x", 1, 1, 1], ["2026-11-01", "x", 1, 4, 2]], {}, s), B = team(1, [["2026-12-19", "x", 1, 0, 1]], {}, s);
  const sql = (async () => [{ key: "Kilmarnock", name: "Kilmarnock", view: A }, { key: "Falkirk", name: "Falkirk", view: B }]) as any, o = { sport: "football", home: "Kilmarnock", away: "Falkirk", home_key: "Kilmarnock", away_key: "Falkirk" };
  it("liczba goli: same gole z sezonu i 5 ostatnich", async () => {
    const over = (await tipStats(sql, o, "FOOTBALL_TOTAL_GOALS", "over", 2.5))!;
    expect(over.rows).toEqual([{ key: "gf", a: [1.83, 1.4], b: [0, 0] }, { key: "ga", a: [1, 0.8], b: [1, 1] }, { key: "total", a: [2.83, 2.2], b: [1, 1] }, { key: "over", line: 2.5, a: [50, 40], b: [0, 0] }]);
    expect(statLines(over)).toContain("Kilmarnock, mecze powyżej 2,5 gola: w sezonie 50%, w 5 ostatnich meczach 40%.");
    const under = (await tipStats(sql, o, "FOOTBALL_TOTAL_GOALS", "under", 2.5))!.rows; expect(under[2]).toMatchObject({ key: "total", low: true }); expect(under[3]).toMatchObject({ key: "under", a: [50, 60] });
    expect((await tipStats(sql, o, "FOOTBALL_BTTS", "yes", null))!.rows[3]).toEqual({ key: "btts", a: [67, 60], b: [0, 0] }); expect((await tipStats(sql, o, "FOOTBALL_1X2", "home", null))!.rows[0].key).toBe("xg");
  });
  it("typ sprzed statystyk: liczone raz, zapis w R2, rozpoczęte i już zamrożone pomijane", async () => {
    const files: Record<string, string> = {}, bucket = { get: async (k: string) => (files[k] ? { text: async () => files[k]! } : null), put: async (k: string, v: string) => { files[k] = v; } }, now = Date.parse("2026-12-27T13:00:00Z");
    const tip = { id: "t1", match_id: "m", status: "published", sport: "football", player_a: "Kilmarnock", player_b: "Falkirk", home_key: "Kilmarnock", away_key: "Falkirk", market_key: "FOOTBALL_TOTAL_GOALS", selection_key: "over", line_value: "2.5000", scheduled_at: "2026-12-30T19:45:00Z", publication_snapshot: {} };
    let calls = 0; const db = () => { calls++; return sql; }, rows = [tip, { ...tip, id: "t2", scheduled_at: "2026-12-20T19:45:00Z" }, { ...tip, id: "t3", publication_snapshot: { statistics: {} } }];
    const got = await addedStats(bucket, rows, db, now); expect(Object.keys(got)).toEqual(["t1"]); expect(got.t1!.rows[3].line).toBe(2.5); expect(files[ADDED_KEY]).toContain("t1");
    expect(await addedStats(bucket, rows, db, now + 1)).toEqual(got); expect(calls).toBe(1);
  });
});

describe("predykcja modelu przy typie (27.12.2026, 14:20)", () => {
  const row = { model: "v1", predicted_at: "2026-12-27T12:02:11Z", p_home: 0.6343, p_away: 0.1232, p_over25: 0.542, p_under25: 0.458, p_btts_yes: 0.518, p_btts_no: 0.482 }, sql = (async () => [row]) as any;
  const o = { sport: "football", home: "Burnley", away: "Lincoln City", home_key: "Burnley", away_key: "Lincoln", start_at: "2026-12-29T19:45:00Z" };
  it("rynek typu decyduje, które szanse pokazujemy; remis dopełnia do całości", async () => {
    const w = (await modelPrediction(sql, o, "FOOTBALL_1X2", null))!; expect(w.rows).toEqual([{ key: "home", p: 0.6343 }, { key: "draw", p: 0.2425 }, { key: "away", p: 0.1232 }]);
    expect((await modelPrediction(sql, o, "FOOTBALL_TOTAL_GOALS", 2.5))!).toMatchObject({ line: 2.5, rows: [{ key: "over", p: 0.542 }, { key: "under", p: 0.458 }] }); expect((await modelPrediction(sql, o, "FOOTBALL_BTTS", null))!.rows[0]).toEqual({ key: "yes", p: 0.518 });
    expect(await modelPrediction(sql, o, "FOOTBALL_TOTAL_GOALS", 3.5)).toBeNull(); expect(await modelPrediction((async () => []) as any, o, "FOOTBALL_1X2", null)).toBeNull();
    expect(await modelPrediction(sql, { ...o, sport: "cs2" }, "CS2_TOTAL_MAPS", 2.5)).toBeNull();
  });
  it("NFL, CS2 i Formuła 1 (29.12.2026): szanse i zdanie, czego model nie wie", async () => {
    const q = (r: any) => (async () => [r]) as any, base = { model: "m", predicted_at: "2026-12-30T01:00:00Z" }, m = { home: "A", away: "B", start_at: "2027-01-03T18:00:00Z" };
    const nfl = await modelPrediction(q({ ...base, p_home: 0.6, p_home60: null, p_draw60: null, margin: 3.24, total: 44.2 }), { ...m, sport: "nfl", home_key: "KC", away_key: "BUF" }, "NFL_HANDICAP", -2.5);
    expect(nfl).toMatchObject({ limits: "nfl", expected: { kind: "margin", unit: "points", value: 3.2, side: "home" } }); expect(nfl!.dry).toBeUndefined();
    expect(await modelPrediction(q({ ...base, p: 0.71 }), { ...m, sport: "cs2", home_key: "1", away_key: "2" }, "CS2_WINNER", null)).toMatchObject({ source: "cs2", limits: "cs2", rows: [{ key: "home", p: 0.71 }, { key: "away", p: 0.29 }] });
    const f1 = { ...m, sport: "f1", home_key: "bahrain", away_key: "2027" }; expect(await modelPrediction(q({ ...base, p: 0.58 }), f1, "F1_PODIUM", null, "kimi-antonelli")).toMatchObject({ rows: [{ key: "yes", p: 0.58 }, { key: "no", p: 0.42 }] });
    expect(await modelPrediction(q({ ...base, p: 0.58 }), f1, "F1_WINNER", null, "kimi-antonelli")).toBeNull();
  });
  it("NBA i NHL: szanse na wygraną, a przy linii przewidywana liczba", async () => {
    const r = { model: "dry-v1", predicted_at: "2026-12-27T13:35:12Z", p_home: 0.372, p_home60: 0.284, p_draw60: 0.221, margin: -0.68, total: 6.04 }, q = (async () => [r]) as any, h = { sport: "nhl", home: "Columbus Blue Jackets", away: "Edmonton Oilers", home_key: "CBJ", away_key: "EDM", start_at: "2026-12-27T23:00:00Z" }, get = (m: string, l: number | null = null) => modelPrediction(q, h, m, l);
    expect(await get("NHL_WINNER")).toMatchObject({ source: "us", dry: true, rows: [{ key: "home", p: 0.372 }, { key: "away", p: 0.628 }] }); expect((await get("NHL_WINNER_60"))!.rows.map((x) => x.p)).toEqual([0.284, 0.221, 0.495]);
    expect((await get("NHL_HANDICAP", 1.5))!).toMatchObject({ line: 1.5, rows: [], expected: { kind: "margin", unit: "goals", value: 0.7, side: "away" } }); expect((await get("NHL_TOTAL_GOALS", 5.5))!.expected).toEqual({ kind: "total", unit: "goals", value: 6 }); expect((await get("NHL_TOTAL_GOALS_60", 5.5))!.expected!.value).toBe(5.8);
    expect(await get("NBA_WINNER")).toBeNull(); expect(await modelPrediction(q, { ...h, sport: "nba" }, "NBA_PLAYER_POINTS", 19.5)).toBeNull(); expect(await modelPrediction(q, { ...h, sport: "nba" }, "NBA_Q1_WINNER", null)).toBeNull();
  });
  it("starszy typ dostaje ją raz, typ z zapisaną predykcją nie jest liczony", async () => {
    const files: Record<string, string> = {}, bucket = { get: async (k: string) => (files[k] ? { text: async () => files[k]! } : null), put: async (k: string, v: string) => { files[k] = v; } }, now = Date.parse("2026-12-27T13:00:00Z");
    const tip = { id: "t1", match_id: "m", status: "published", sport: "football", player_a: "Burnley", player_b: "Lincoln City", home_key: "Burnley", away_key: "Lincoln", market_key: "FOOTBALL_1X2", selection_key: "away", line_value: null, scheduled_at: new Date("2026-12-29T19:45:00Z"), publication_snapshot: {} };
    const got = await addedPredictions(bucket, [tip, { ...tip, id: "t2", publication_snapshot: { model_event: {} } }], () => sql, now); expect(Object.keys(got)).toEqual(["t1"]);
    expect(await addedPredictions(bucket, [tip], () => { throw new Error("drugi raz nie liczymy"); }, now + 1)).toEqual(got);
  });
});

describe("zakłady na zawodników w Dodaj typ", () => {
  const offer = { sport: "nba", match_key: "x", home: "Denver Nuggets", away: "Indiana Pacers", refs: [{ provider: "sts", id: "1" }, { provider: "superbet", id: "2" }], markets: [] } as unknown as Offer;
  const rows = [{ provider: "sts", id: "1", open: { "jokic nikola|reb": [11.5, 1.9, 1.9], "jokic nikola|pts": [28.5, 1.9, 1.9] }, current: { "jokic nikola|reb": [11.5, 2, 1.8], "jokic nikola|pts": [29.5, 1.85, 1.95], "nieznany gracz|pts": [5.5, 1.9, 1.9], "jokic nikola|td": [0.5, 2.2, null] }, checked_at: "" },
    { provider: "superbet", id: "2", open: {}, current: { "jokic nikola|reb": [11.5, 2.05, null], "jokic nikola|pts": [28.5, 1.8, 2] }, checked_at: "" }] as any;
  it("każda linia osobno, najlepszy kurs, kurs otwarcia tylko przy tej samej linii", () => {
    const m = playerMarkets(offer, rows, new Map([["jokic nikola", "Nikola Jokić"]]));
    expect(m.map((x) => [x.market_key, x.line, x.selections.length])).toEqual([["NBA_PLAYER_POINTS", 28.5, 2], ["NBA_PLAYER_POINTS", 29.5, 2], ["NBA_PLAYER_REB", 11.5, 2], ["NBA_PLAYER_TD", 0.5, 1]]);
    expect(m[2]!.selections[0]).toMatchObject({ selection_key: "jokic nikola|over", label: "Nikola Jokić powyżej 11,5 zbiórki", best: { provider: "superbet", odds: 2.05 } }); expect(m[2]!.selections[0]!.books[1]).toMatchObject({ open: 1.9, current: 2 });
    expect(m[1]!.selections[0]!.books[0]!.open).toBe(1.85); expect(m[3]!.selections[0]!.label).toBe("Nikola Jokić: triple-double");
  });
  it("inne dyscypliny bez zapytań do bazy", async () => { const o = [{ ...offer, sport: "cs2" }] as any; expect(await withPlayerMarkets((() => { throw new Error("bez bazy"); }) as any, o)).toBe(o); });
});
