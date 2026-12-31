import { describe, expect, it, vi } from "vitest";
const start = "2099-01-02T20:00:00.000Z";
const sel = (selection_key: string, line: number | null = null, odds = 1.9) => ({ selection_key, line, label: selection_key, best: { provider: "sts", odds }, books: [{ provider: "sts", open: 2, current: odds, change_pct: 0, history: [] }] });
const football = { sport: "football", match_key: "E1|Burnley|Lincoln|2099-01-02", league: "Championship", home: "Burnley", away: "Lincoln City", home_key: "Burnley", away_key: "Lincoln", start_at: start, refs: [{ provider: "superbet", id: "15" }],
  markets: [{ market_key: "FOOTBALL_1X2", line: null, name: "", selections: [sel("home", null, 2.25), sel("away")] }, { market_key: "FOOTBALL_TOTAL_GOALS", line: 2.5, name: "", selections: [sel("over", 2.5), sel("under", 2.5)] }] };
const nhl = { ...football, sport: "nhl", match_key: "BOS|MTL|2099-01-02", refs: [{ provider: "superbet", id: "a:7" }], markets: [{ market_key: "NHL_TOTAL_GOALS_60", line: 5.5, name: "", selections: [sel("over", 5.5), sel("under", 5.5)] }, { market_key: "NHL_HANDICAP", line: -1.5, name: "", selections: [sel("home", -1.5), sel("away", 1.5)] }] };
const save = vi.fn(async (..._a: any[]) => ({ tip: { id: "t1", status: "published" }, duplicate: false }));
vi.mock("./sport-tips", async (orig) => ({ ...await orig<object>(), loadOffers: async (_s: unknown, sport: string) => (sport === "football" ? [football] : [nhl]), saveSportTip: (...a: any[]) => save(...a) }));
vi.mock("./rule-runner", () => ({ tennisOffers: async () => [{ ...football, sport: "tennis", event_id: "uuid-1", markets: [{ market_key: "TENNIS_MATCH_WINNER", line: null, name: "", selections: [sel("player_a"), sel("player_b")] }] }] }));
import { betOf, communityStats, handleCommunity, offerOf, promoteCommunity } from "./community";

describe("typy społeczności", () => {
  it("nazwy zakładów z trzech sekcji sprowadza do nazw z typów", () => {
    expect(betOf("edge|football|15|winner|home", "edge", { sport: "football", market: "winner", selection: "home" })).toEqual({ market: "FOOTBALL_1X2", pick: "home", line: null });
    expect(betOf("edge|football|15|goals|under25", "edge", { sport: "football", market: "goals", selection: "under25" })).toEqual({ market: "FOOTBALL_TOTAL_GOALS", pick: "under", line: 2.5 });
    expect(betOf("drop|x", "drop", { sport: "football", market: "FOOTBALL_BTTS", selection: "btts_no" })).toEqual({ market: "FOOTBALL_BTTS", pick: "no", line: null });
    expect(betOf("drop|x", "drop", { sport: "nhl", market: "NHL_TOTAL60", selection: "over60", line: 5.5 })).toEqual({ market: "NHL_TOTAL_GOALS_60", pick: "over", line: 5.5 });
    expect(betOf("drop|x", "drop", { sport: "nba", market: "NBA_HANDICAP", selection: "hcp_away", line: -3.5 })).toEqual({ market: "NBA_HANDICAP", pick: "away", line: -3.5 });
    expect(betOf("edge|x", "edge", { sport: "tennis", market: "winner", selection: "player_b" })).toEqual({ market: "TENNIS_MATCH_WINNER", pick: "player_b", line: null });
    expect(betOf("late|nba:nba:DEN|IND|2099-01-02:NBA_WINNER_TOTAL:home_over:220.5", "late", { sport: "nba", event_id: "nba:DEN|IND|2099-01-02", market: "NBA_WINNER_TOTAL", line: 220.5 })).toEqual({ market: "NBA_WINNER_TOTAL", pick: "home_over", line: 220.5 });
  });
  it("znajduje mecz po numerze bukmachera albo kluczu oferty", () => {
    expect(offerOf([football] as any, "edge", { sport: "football", event_id: "15", home: "Burnley", away: "Lincoln City" })).toBe(football);
    expect(offerOf([football] as any, "late", { sport: "football", event_id: "football:" + football.match_key })).toBe(football);
    expect(offerOf([nhl] as any, "drop", { sport: "nhl", event_id: "nhl:superbet:a:7" })).toBe(nhl); expect(offerOf([nhl] as any, "drop", { sport: "nhl", event_id: "nhl:sts:a:7" })).toBeUndefined();
  });
  const db = (rows: any[]) => vi.fn(async (s: TemplateStringsArray, ..._v: unknown[]) => (s.join("").includes("HAVING") ? rows : s.join("").includes("WITH tip AS") ? [{ id: "t2" }] : s.join("").includes("community_config") ? [{ min_votes: 5, min_share: 80 }] : []) as any[]);
  it("dodaje z bieżącym kursem i kluczem głosów; zakład na zawodnika i zakład poza ofertą pomija", async () => {
    const row = (item: string, section: string, snapshot: any) => ({ item, section, event_start: start, snapshot, up: 11, down: 1 });
    const sql = db([row("edge|football|15|winner|home", "edge", { sport: "football", event_id: "15", home: "Burnley", away: "Lincoln City", market: "winner", selection: "home", odds: 2 }),
      row("late|nba:k:NBA_PLAYER_POINTS:x|over:", "late", { sport: "nba", event_id: "nba:k", market: "NBA_PLAYER_POINTS" }), row("drop|nhl|x", "drop", { sport: "nhl", event_id: "nhl:superbet:a:7", market: "NHL_TOTAL60", selection: "over60", line: 6.5 }),
      { ...row("edge|tennis|uuid-1|winner|player_a", "edge", { sport: "tennis", event_id: "uuid-1", market: "winner", selection: "player_a" }), up: 1, down: 9 }]);
    const r = await promoteCommunity(sql as any, { get: async () => null });
    expect(r).toMatchObject({ ready: 4, added: ["t1", "t2"] }); expect(r.skipped.map((x) => x.split(":")[0])).toEqual(["player_market", "not_in_offer"]);
    expect(save).toHaveBeenCalledTimes(1); expect(save.mock.calls[0]![4]).toMatchObject({ odds: 2.25, source: "sts", publish: true, userId: null, origin: "community", extra: { vote_item: "edge|football|15|winner|home", community_side: "up" } });
    expect(JSON.parse(String(sql.mock.calls.find(([s]) => s.join("").includes("WITH tip AS"))!.slice(1).find((v) => String(v).includes("vote_item"))))).toMatchObject({ community_side: "down" }); // większość na NIE daje typ na NIE
    const q = sql.mock.calls.find(([s]) => s.join("").includes("HAVING"))![0].join("?"); expect(q).toContain("v.event_start > now()"); expect(q).toMatch(/count\(\*\) >= \(SELECT min_votes[^]*100 \* greatest\([^]*min_share/);
  });
  it("progi w panelu: głosy od 1 do 1000 i udział od 51 do 100%", async () => {
    const promote = vi.fn(async () => null), put = (b: any) => handleCommunity(new Request("https://x/admin/community", { method: "PUT" }), db([]) as any, { json: (x, s = 200) => Response.json(x, { status: s }), error: (s, code) => Response.json({ code }, { status: s }), readJson: async () => b, userId: "u", promote });
    for (const b of [null, {}, { min_votes: 5 }, { min_votes: 0, min_share: 80 }, { min_votes: 2.5, min_share: 80 }, { min_votes: "5", min_share: 80 }, { min_votes: 1001, min_share: 80 }, { min_votes: 5, min_share: 50 }, { min_votes: 5, min_share: 101 }, { min_votes: 5, min_share: 80, x: 1 }]) expect((await put(b)).status).toBe(400);
    expect(promote).not.toHaveBeenCalled(); expect(await (await put({ min_votes: 5, min_share: 80 })).json()).toMatchObject({ min_votes: 5, min_share: 80, won: 0 }); expect(promote).toHaveBeenCalledOnce();
  });
  it("typ na NIE liczy się do trafień, ale nie do zysku", async () => {
    const r = (result: string, side: string) => ({ result, side, status: "settled", publication_odds: 2 }), sql = vi.fn(async (s: TemplateStringsArray) => (s.join("").includes("community_tip_history") ? [r("won", "up"), r("won", "down"), r("lost", "down")] : []) as any[]);
    expect(await communityStats(sql as any)).toMatchObject({ min_votes: 5, min_share: 80, won: 2, lost: 1, profit_units: 1 });
  });
});
