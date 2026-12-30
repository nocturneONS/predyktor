import { describe, expect, it } from "vitest";
import { CODES } from "../shared/nba";
import { buildCs2Offers, buildOffers, frozenOdds, handleSportTips, TEAM_NAMES, type OddsRow } from "./sport-tips";

const at = new Date(Date.now() + 5 * 3600e3).toISOString();
const p = (provider: string, pick: string, price: number, line: number | null = null, open_price = price, open_line = line) => ({ provider, pick, line, price, open_line, open_price });
const nba = (provider: string, prices: ReturnType<typeof p>[], start_at = at): OddsRow => ({ provider, id: provider + "1", home_key: "BOS", away_key: "MIA", start_at, prices });

describe("oferta do typów", () => {
  it("ma nazwę każdej drużyny z kursów", () => {
    for (const l of ["nba", "nhl"] as const) expect(new Set(Object.keys(TEAM_NAMES[l]))).toEqual(CODES[l]);
  });
  it("NBA: łączy bukmacherów, osobno każda linia, najwyższy kurs pierwszy", () => {
    const [o, ...rest] = buildOffers("nba", [
      nba("sts", [p("sts", "home", 1.5), p("sts", "away", 2.6), p("sts", "hcp_home", 1.9, -5.5), p("sts", "hcp_away", 1.92, 5.5), p("sts", "over", 1.9, 214.5, 1.8, 212.5)]),
      nba("lvbet", [p("lvbet", "home", 1.55, null, 1.6), p("lvbet", "hcp_home", 1.88, -6.5), p("lvbet", "hcp_away", 1.94, 6.5)]),
    ]);
    expect(rest).toEqual([]);
    expect(o).toMatchObject({ league: "NBA", home: "Boston Celtics", away: "Miami Heat", home_key: "BOS" });
    const win = o!.markets.find((m) => m.market_key === "NBA_WINNER")!;
    expect(win.selections[0]).toMatchObject({ selection_key: "home", label: "Boston Celtics wygra", best: { provider: "lvbet", odds: 1.55 } });
    expect(win.selections[0]!.books[0]).toMatchObject({ provider: "lvbet", open: 1.6, change_pct: -3.13 });
    const h = o!.markets.filter((m) => m.market_key === "NBA_HANDICAP");
    expect(h.map((m) => m.selections.map((s) => s.label))).toEqual([["Boston Celtics −6,5", "Miami Heat +6,5"], ["Boston Celtics −5,5", "Miami Heat +5,5"]]);
    const t = o!.markets.find((m) => m.market_key === "NBA_TOTAL_POINTS")!.selections[0]!;
    expect(t).toMatchObject({ label: "Powyżej 214,5 punktu", line: 214.5 });
    expect(t.books[0]!.change_pct).toBe(0);  // otwarcie było na innej linii
  });
  it("NHL: remis po 60 minutach nie jest typem, a rynki 60 minut są osobno", () => {
    const [o] = buildOffers("nhl", [nba("sts", [p("sts", "home60", 2.4), p("sts", "draw60", 4), p("sts", "away60", 2.6), p("sts", "over60", 1.9, 5.5), p("sts", "under60", 1.9, 5.5)])]);
    expect(o!.markets.map((m) => m.market_key)).toEqual(["NHL_WINNER_60", "NHL_TOTAL_GOALS_60"]);
    expect(o!.markets[0]!.selections.map((s) => s.selection_key)).toEqual(["home", "away"]);
  });
  it("remis jest wyborem tylko w MLS i nie w Value Bets", () => {
    const row = (league: string) => ({ provider: "sts", id: "9", league, home_key: "Inter Miami", away_key: "FC Cincinnati", home: "Inter Miami", away: "FC Cincinnati", start_at: at, p_home: 0.5, p_away: 0.22, prices: [p("sts", "home", 1.9), p("sts", "draw", 4), p("sts", "away", 3.9)] });
    const keys = (league: string, detail = false) => buildOffers("football", [row(league)], detail)[0]!.markets[0]!.selections.map((s) => s.selection_key + ":" + s.label);
    expect(keys("MLS")).toEqual(["home:Inter Miami wygra", "draw:Remis", "away:FC Cincinnati wygra"]); expect(keys("MLS", true)).toHaveLength(2); expect(keys("E0")).toHaveLength(2);
    expect(buildOffers("football", [row("MLS")])[0]).toMatchObject({ league: "MLS", p_draw: expect.closeTo(0.28) });
  });
  it("piłka: gole zawsze na linii 2,5, nazwy z oferty, klucz z nazwy ujednoliconej", () => {
    const [o] = buildOffers("football", [{ provider: "sts", id: "7", league: "E0", home_key: "Man United", away_key: "Arsenal", home: "Manchester Utd", away: "Arsenal", start_at: at, prices: [p("sts", "over25", 1.8), p("sts", "btts_no", 2)] }]);
    expect(o).toMatchObject({ league: "Premier League", home: "Manchester Utd", home_key: "Man United" });
    expect(o!.match_key).toMatch(/^E0\|Man United\|Arsenal\|\d{4}-\d\d-\d\d$/);
    expect(o!.markets.map((m) => [m.market_key, m.line, m.selections[0]!.label])).toEqual([["FOOTBALL_TOTAL_GOALS", 2.5, "Powyżej 2,5 gola"], ["FOOTBALL_BTTS", null, "Nie strzelą obie drużyny"]]);
  });
  it("CS2: linie zależą od długości meczu", () => {
    const row = { id: "5", league: "BLAST", tournament: "Playoffs", home: "Vitality", away: "Spirit", home_id: "1", away_id: "2", start_at: at };
    const keys = (best_of: number) => buildCs2Offers([{ ...row, best_of }])[0]!.markets.map((m) => m.market_key + (m.line ?? ""));
    expect(keys(1)).toEqual(["CS2_WINNER"]);
    expect(keys(3)).toEqual(["CS2_WINNER", "CS2_TOTAL_MAPS2.5", "CS2_HANDICAP_MAPS-1.5", "CS2_HANDICAP_MAPS1.5"]);
    expect(keys(5)).toContain("CS2_TOTAL_MAPS4.5");
  });
});

describe("CS2: kursy bukmacherów przy meczu z PandaScore", () => {
  const row = { id: "5", league: "BLAST", tournament: "Playoffs", home: "Vitality", away: "Spirit", home_id: "1", away_id: "2", start_at: at, best_of: 3 };
  const book = (provider: string, home: string, away: string, prices: ReturnType<typeof p>[]) => ({ provider, home, away, start_at: at, prices });
  it("łączy po nazwach, odwraca zamienione strony i pomija obce mecze", () => {
    const [o] = buildCs2Offers([row], [book("sts", "Team Vitality", "Team Spirit", [p("sts", "home", 1.6, 0), p("sts", "away", 2.3, 0), p("sts", "over", 1.9, 2.5)]),
      book("lvbet", "Spirit", "Vitality", [p("lvbet", "home", 2.4, 0), p("lvbet", "away", 1.55, 0), p("lvbet", "hcp_away", 2.7, -1.5)]), book("betfan", "FaZe", "MOUZ", [p("betfan", "home", 9, 0)])]);
    const best = (k: string, l: number | null, s: string) => o!.markets.find((m) => m.market_key === k && m.line === l)!.selections.find((x) => x.selection_key === s)!;
    expect(best("CS2_WINNER", null, "home").best).toEqual({ provider: "sts", odds: 1.6 });
    expect(best("CS2_WINNER", null, "away").best).toEqual({ provider: "lvbet", odds: 2.4 });
    expect(best("CS2_TOTAL_MAPS", 2.5, "over").books).toHaveLength(1);
    expect(best("CS2_HANDICAP_MAPS", -1.5, "home").best).toEqual({ provider: "lvbet", odds: 2.7 });
    expect(best("CS2_HANDICAP_MAPS", 1.5, "home").best).toBeNull();
  });
});

describe("dodanie typu", () => {
  const run = async (body: Record<string, unknown>, rows: unknown[]) => {
    const queries: Array<{ text: string; values: unknown[] }> = [];
    const sql = async (s: TemplateStringsArray, ...values: unknown[]) => { const text = s.join("?"); queries.push({ text, values }); return text.includes("INSERT INTO") ? [{ id: "x", status: "published" }] : text.includes("cs2_book_matches") ? [] : rows; };
    const r = (await handleSportTips(new Request("https://a/admin/tips/sport", { method: "POST" }), new URL("https://a/admin/tips/sport"), sql as any, {
      json: (b, status = 200) => new Response(JSON.stringify(b), { status }), error: (status, code) => new Response(JSON.stringify({ error: code }), { status }), readJson: async () => body, userId: "u" }))!;
    return { status: r.status, body: await r.json() as any, insert: queries.find((q) => q.text.includes("INSERT INTO")) };
  };
  const rows = [nba("sts", [p("sts", "home", 1.5), p("sts", "away", 2.6), p("sts", "hcp_home", 1.9, -5.5)])];
  const key = buildOffers("nba", rows)[0]!.match_key;
  const tip = { sport: "nba", match_key: key, market_key: "NBA_WINNER", selection_key: "home", access_tier: "free", publish: true };
  it("kurs i nazwę bierze z bazy, nie z przeglądarki", async () => {
    const r = await run(tip, rows);
    expect(r).toMatchObject({ status: 201, body: { label: "Boston Celtics wygra", odds: 1.5 } });
    const snap = JSON.parse(r.insert!.values.find((v) => typeof v === "string" && v.includes("odds_source")) as string);
    expect(snap).toMatchObject({ odds: 1.5, odds_source: "sts", canonical_market_id: "NBA_WINNER", selection_label: "Boston Celtics wygra" });
    expect(frozenOdds(snap, "NBA_WINNER", null)).toMatchObject({ best: { provider: "sts", odds: 1.5 }, frozen: true });
    expect((await run({ ...tip, odds: 9 }, rows)).status).toBe(400);
  });
  it("odrzuca mecz, linię i remis spoza oferty", async () => {
    expect((await run(tip, [])).status).toBe(409);
    expect((await run({ ...tip, market_key: "NBA_HANDICAP", line_value: -7.5 }, rows)).status).toBe(409);
    expect((await run({ ...tip, selection_key: "draw" }, rows)).status).toBe(409);
    expect((await run({ ...tip, sport: "darts" }, rows)).status).toBe(400);
  });
  it("CS2 bez kursu w bazie wymaga kursu i bukmachera od admina", async () => {
    const cs = [{ id: "5", league: "BLAST", tournament: "", home: "Vitality", away: "Spirit", home_id: "1", away_id: "2", start_at: at, best_of: 3 }];
    const t = { ...tip, sport: "cs2", match_key: "5", market_key: "CS2_WINNER" };
    expect((await run(t, cs)).status).toBe(400);
    expect((await run({ ...t, odds: 1.8, odds_source: "inny" }, cs)).status).toBe(400);
    expect(await run({ ...t, odds: 1.8, odds_source: "sts" }, cs)).toMatchObject({ status: 201, body: { odds: 1.8 } });
  });
});
