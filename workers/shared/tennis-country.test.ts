import { describe, expect, it } from "vitest";
import { lateItems } from "./late-odds";
import { attachDecisions, buildTennisDrops, buildTennisGames, sameGame, tennisRows, type BookRow } from "./tennis-country";
import { tennisDifferences, type TennisDecision } from "./value-differences";
import { countryKey, countryOf } from "./bookmakers";
import { buildTennisOffers } from "../user-api/rule-runner";
import { betsFromOffer } from "../user-api/late-runner";
import { refreshLiveTipOdds } from "../user-api/sport-tips";

const start = "2027-01-02T10:00:00.000Z", now = Date.parse("2027-01-01T10:00:00Z"), at = "2027-01-01T09:40:00.000Z";
const price = (pick: string, open: number, p: number, line = 0) => ({ pick, line, price: p, open, at, checked_at: at });
const row = (provider: string, home: string, away: string, prices: ReturnType<typeof price>[], s = start): BookRow => ({ provider, id: provider + "1", start_at: s, tournament: "United Cup", home, away, prices });
const known = [{ id: "3f0c1f1e-0000-4000-8000-000000000001", start_at: start, tournament: "United Cup", home: "Hubert Hurkacz", away: "Taylor Fritz" }];

describe("tenis w innym kraju", () => {
  it("łączy różne zapisy nazwisk i odwraca kolejność graczy razem z kursami", () => {
    const g = buildTennisGames([row("winamax_fr", "H. Hurkacz", "T. Fritz", [price("home", 2.5, 2.5), price("score_2_0", 4, 4)]), row("unibet_fr", "Fritz, Taylor", "Hurkacz, Hubert", [price("home", 1.5, 1.5), price("away", 2.6, 2.6), price("score_0_2", 4.2, 4.2), price("sets_hcp_home", 2, 2, -1.5)])], known);
    expect(g).toHaveLength(1); expect(g[0]!.event_id).toBe(known[0]!.id);
    expect(g[0]!.books[1]!.prices.map((p) => [p.pick, p.price])).toEqual([["away", 1.5], ["home", 2.6], ["score_2_0", 4.2], ["sets_hcp_away", 2]]);
  });
  it("samo nazwisko, inny dzień i inny rywal to nie ten sam mecz", () => {
    expect(sameGame({ home: "Hurkacz", away: "Fritz", start_at: start }, { home: "Hubert Hurkacz", away: "Taylor Fritz", start_at: start })).toBe(0);
    expect(sameGame({ home: "H. Hurkacz", away: "T. Fritz", start_at: "2027-01-04T10:00:00Z" }, { home: "Hubert Hurkacz", away: "Taylor Fritz", start_at: start })).toBe(0);
    expect(sameGame({ home: "H. Hurkacz", away: "B. Shelton", start_at: start }, { home: "Hubert Hurkacz", away: "Taylor Fritz", start_at: start })).toBe(0);
  });
  const books = ["winamax_fr", "betclic_fr", "bet365_fr"].map((p) => row(p, "Hubert Hurkacz", "Taylor Fritz", [price("home", 2.5, 2.2), price("away", 1.5, 1.62)]));
  const late = row("unibet_fr", "T. Fritz", "H. Hurkacz", [price("home", 1.5, 1.5), price("away", 2.5, 2.5)]);
  it("spadek potrzebuje trzech bukmacherów", () => {
    expect(buildTennisDrops(buildTennisGames(books.slice(0, 2), known), now)).toEqual([]);
    const [e] = buildTennisDrops(buildTennisGames([...books, late], known), now);
    expect(e!.drops).toHaveLength(1); expect(e!.drops[0]).toMatchObject({ selection: "player_a", bookmaker_count: 3, others: [{ provider: "unibet_fr", current_odds: 2.5 }] });
  });
  it("spóźniony bukmacher liczony tym samym kodem co w Polsce", () => {
    const items = lateItems(buildTennisOffers(tennisRows(buildTennisGames([...books, late], known))).flatMap(betsFromOffer));
    expect(items).toHaveLength(1); expect(items[0]).toMatchObject({ provider: "unibet_fr", kind: "price", odds: 2.5, label: "Hubert Hurkacz wygra" });
  });
  it("Market Edge: szansa Owl z decyzji, kursy z kraju", () => {
    const d: TennisDecision = { event_id: known[0]!.id, start_at: start, home: "Hubert Hurkacz", away: "Taylor Fritz", tournament: "United Cup", model: { p_a: 0.6 }, market: { p_a: 0.59, quotes: [{ provider: "sts", odds_a: 1.6, odds_b: 2.3 }] }, checks: [] };
    const [x] = tennisDifferences(attachDecisions(buildTennisGames([...books, late], known), [d]), now);
    expect(x).toMatchObject({ provider: "unibet_fr", odds: 2.5, books: 4, selection: "player_a" }); expect(x!.quotes.every((q) => q.provider.endsWith("_fr"))).toBe(true);
    expect(attachDecisions([], [d])).toEqual([]);
    // Wszystkie firmy razem (kraje bez bukmacherów): polskie kursy zostają, zagraniczne dochodzą.
    const pl = { ...d, market: { p_a: 0.5, quotes: [{ provider: "sts", odds_a: 1.9, odds_b: 1.9 }] } } as typeof d; expect(attachDecisions([], [pl], true)[0]!.market!.quotes!.map((q) => q.provider)).toEqual(["sts"]);
    const both = attachDecisions(buildTennisGames([...books, late], known), [pl], true)[0]!.market!.quotes!.map((q) => q.provider); expect(both[0]).toBe("sts"); expect(both.length).toBeGreaterThan(1);
  });
  it("osobne pliki kraju, Polska pod dotychczasowym adresem", () => {
    expect([countryKey("value/late-odds.json", "pl"), countryKey("value/late-odds.json", "de"), countryOf("de"), countryOf(null)]).toEqual(["value/late-odds.json", "value/de/late-odds.json", "de", null]);
  });
});
describe("typy w innym kraju", () => {
  it("kurs typu bierze się z bukmacherów kraju i trafia do osobnego pliku", async () => {
    const event = "3f0c1f1e-0000-4000-8000-000000000001", put: Record<string, string> = {};
    const offers = buildTennisOffers(tennisRows(buildTennisGames([row("winamax_fr", "H. Hurkacz", "T. Fritz", [price("home", 2.5, 2.4), price("away", 1.5, 1.55)])], known)));
    const sql = async (q: TemplateStringsArray) => (q.join("").includes("tennis_events") ? [{ id: "t1", sport: "tennis", match_key: event, market_key: "TENNIS_MATCH_WINNER", selection_key: "player_a", line: null }] : []);
    expect(await refreshLiveTipOdds(sql as any, { get: async () => null, put: async (k, v) => { put[k] = v; } }, new Date(now), "de", offers)).toBe(1);
    expect(JSON.parse(put["tips/de/live-odds.json"]!).tips.t1.best).toEqual({ provider: "winamax_fr", odds: 2.4 });
  });
});
