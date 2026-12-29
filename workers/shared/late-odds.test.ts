import { describe, expect, it } from "vitest";
import { lateItem, lateItems, readLate, saveLate, type LateBet, type LateQuote } from "./late-odds";
import { betsFromOffer, betsFromPlayers, runLate, type LinesRow } from "../user-api/late-runner";
import { buildOffers, type OddsRow } from "../user-api/sport-tips";

const P = ["sts", "efortuna", "betclic", "superbet", "lvbet", "betfan"], at = "2026-12-24T20:30:00Z";
const q = (i: number, open: number, odds: number, line: number | null = null, open_line = line, checked_at = at): LateQuote => ({ provider: P[i]!, line, odds, open_line, open, checked_at });
const bet = (quotes: LateQuote[], more: Partial<LateBet> = {}): LateBet => ({ sport: "nba", event_id: "e", event_start: "2026-12-25T20:00:00Z", home: "H", away: "A", competition: "NBA", market: "NBA_WINNER", market_name: "Zwycięzca meczu", side: "home", harder: 0, scale: 1, label: (l) => "H " + (l ?? ""), quotes, ...more });

describe("Value Bets: spóźniony bukmacher", () => {
  it("kurs: trzech obniżyło, czwarty stoi", () => {
    expect(lateItem(bet([q(0, 2, 1.8), q(1, 2, 1.82), q(2, 2, 1.78), q(3, 2, 2)]))).toMatchObject({ kind: "price", provider: "superbet", odds: 2, rest_odds: 1.8, gap_pct: 11.1, rest_move_pct: -10, rest_moved: 3 });
  });
  it("sam wyższy kurs bez ruchu reszty to nie spóźnienie", () => {
    expect(lateItem(bet([q(0, 1.8, 1.8), q(1, 1.8, 1.8), q(2, 1.8, 1.8), q(4, 2, 2)]))).toBeNull();
  });
  it("odpada: tylko dwóch obniżyło, on też obniżył, za mała różnica, stary odczyt, podejrzanie wysoki kurs", () => {
    const three = [q(0, 2, 1.8), q(1, 2, 1.8), q(2, 2, 1.8)];
    expect([lateItem(bet([q(0, 2, 1.8), q(1, 2, 1.8), q(2, 1.8, 1.8), q(3, 2, 2)])), lateItem(bet([...three, q(3, 2.15, 1.98)])), lateItem(bet([...three, q(3, 1.84, 1.84)])), lateItem(bet([...three, q(3, 2, 2, null, null, "2026-12-24T18:30:00Z")])), lateItem(bet([...three, q(3, 2.4, 2.4)]))]).toEqual([null, null, null, null, null]);
  });
  it("linia: trzech podniosło sumę, jeden został na starej za ten sam kurs", () => {
    const total = (own: number, i = 4) => bet([q(0, 1.9, 1.9, 237.5, 235.5), q(1, 1.9, 1.88, 237.5, 235.5), q(2, 1.9, 1.9, 236.5, 235.5), q(i, own, own, 235.5)], { harder: 1, scale: 18, market: "NBA_TOTAL_POINTS" });
    expect(lateItem(total(1.9))).toMatchObject({ kind: "line", provider: "lvbet", line: 235.5, rest_line: 237.5, rest_moved: 3 }); expect(lateItem(total(1.8))).toBeNull();
    expect(lateItem({ ...total(1.9), harder: -1 })).toBeNull();
  });
  it("oferty: handicap i suma na różnych liniach razem, remis nie jest zakładem", () => {
    const row = (provider: string, line: number, open_line: number): OddsRow => ({ provider, id: provider, home_key: "BOS", away_key: "MIA", start_at: "2026-12-25T20:00:00Z", prices: [["hcp_home", line, open_line], ["hcp_away", -line, -open_line]].map(([pick, l, ol]) => ({ provider, pick: String(pick), line: Number(l), price: 1.9, open_line: Number(ol), open_price: 1.9, checked_at: at })) });
    const bets = buildOffers("nba", [row("sts", -5.5, -3.5), row("lvbet", -5.5, -3.5), row("betfan", -4.5, -3.5), row("superbet", -3.5, -3.5)], true).flatMap(betsFromOffer);
    expect(bets.map((b) => [b.market, b.side, b.harder, b.quotes.length])).toEqual([["NBA_HANDICAP", "home", -1, 4], ["NBA_HANDICAP", "away", -1, 4]]);
    // Faworyt: linia poszła z -3,5 na -5,5; -3,5 u ostatniego jest łatwiejsze. Dla rywala +3,5 jest gorsze niż +5,5.
    expect(lateItems(bets)).toMatchObject([{ kind: "line", provider: "superbet", label: "Boston Celtics −3,5", rest_line: -5.5 }]);
    const f: OddsRow = { provider: "sts", id: "1", league: "E0", home_key: "a", away_key: "b", home: "A", away: "B", start_at: "2026-12-25T20:00:00Z", prices: [{ provider: "sts", pick: "home", line: null, price: 2, open_line: null, open_price: 2 }, { provider: "sts", pick: "draw", line: null, price: 3, open_line: null, open_price: 3 }] };
    expect(buildOffers("football", [f], true).flatMap(betsFromOffer).map((b) => b.side)).toEqual(["home"]);
  });
  it("zawodnicy: nazwa z formy, nieznany zawodnik odpada", () => {
    const offer = { sport: "nba", match_key: "k", league: "NBA", home: "GSW", away: "DEN", home_key: "GSW", away_key: "DEN", start_at: "2026-12-25T20:00:00Z", refs: P.map((p) => ({ provider: p, id: p })), markets: [] } as any;
    const row = (p: string, a: number, c: number): LinesRow => ({ provider: p, id: p, open: { "jamal murray|dd": [0.5, a, null], "nikt nieznany|dd": [0.5, a, null] }, current: { "jamal murray|dd": [0.5, c, null], "nikt nieznany|dd": [0.5, c, null] }, checked_at: at });
    expect(lateItems(betsFromPlayers(offer, [row("sts", 5.9, 4.3), row("lvbet", 5.8, 4.2), row("superbet", 5.9, 4.3), row("betfan", 4.8, 4.9)], new Map([["jamal murray", "Jamal Murray"]])))).toMatchObject([{ label: "Jamal Murray: double-double", provider: "betfan", odds: 4.9 }]);
  });
  it("błąd jednej dyscypliny nie zabiera reszty; mecz po starcie znika z odczytu", async () => {
    let saved = ""; const bucket = { get: async () => ({ text: async () => saved }), put: async (_k: string, v: string) => { saved = v; } };
    const sql: any = async (s: TemplateStringsArray) => { if (/nhl_matches/.test(s.join(""))) throw new Error("x"); return []; };
    expect((await runLate(sql, bucket)).errors).toEqual(["nhl: x"]);
    const item = lateItem(bet([q(0, 2, 1.8), q(1, 2, 1.8), q(2, 2, 1.8), q(3, 2, 2)]))!; await saveLate(bucket, [item], new Date("2026-12-25T19:00:00Z"));
    expect((await readLate(bucket, Date.parse("2026-12-25T19:30:00Z"))).items).toHaveLength(1); expect((await readLate(bucket, Date.parse("2026-12-25T20:30:00Z"))).items).toHaveLength(0);
  });
});
