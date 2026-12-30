import { describe, expect, it } from "vitest";
import type { Offer, Selection } from "../user-api/sport-tips";
import { offerDifferences } from "../user-api/model-runner";
import { betKey, compare, fairPlaces, goodPicks, mergeProposals, modelProposal, type Candidate, type ModelProbs } from "./model-rule";

const BOOKS = ["sts", "superbet", "betclic", "lvbet"];
const sel = (key: string, odds: number[]): Selection => ({ selection_key: key, line: null, label: key, best: { provider: BOOKS[odds.indexOf(Math.max(...odds))]!, odds: Math.max(...odds) }, books: odds.map((v, i) => ({ provider: BOOKS[i]!, open: v, current: v, change_pct: 0, history: [] })) });
const offer = (sport: Offer["sport"], markets: Offer["markets"]): Offer => ({ sport, match_key: "KC|BUF|2027-01-03", league: "NFL", home: "Kansas City Chiefs", away: "Buffalo Bills", home_key: "KC", away_key: "BUF", start_at: "2027-01-03T18:00:00.000Z", refs: [{ provider: "sts", id: "a:1" }, { provider: "superbet", id: "77" }], markets });
const winner = (h: number[], a: number[], key = "NFL_WINNER") => [{ market_key: key, line: null, name: "Zwycięzca", selections: [sel("home", h), sel("away", a)] }];
const probs = (home: number, key = "NFL_WINNER"): ModelProbs => ({ model: "x", p: new Map([[key + ":home", home], [key + ":away", 1 - home]]) });

const topPick = (l: Candidate[]) => goodPicks(l)[0] ?? null;
describe("propozycje z modelu", () => {
  it("model min. 5 pp wyżej, min. 3 bukmacherów, kurs 1,50-3,50", () => {
    const o = offer("nfl", winner([2, 2, 2.05], [1.85, 1.85, 1.8])), c = topPick(compare(o, probs(0.56)))!;
    expect([c.selection.selection_key, c.books, c.selection.best!.odds]).toEqual(["home", 3, 2.05]); expect(c.p_market).toBeCloseTo(0.48, 2);
    expect(topPick(compare(o, probs(0.52)))).toBeNull();
    expect(topPick(compare(offer("nfl", winner([2, 2], [1.85, 1.85])), probs(0.7)))).toBeNull();                       // dwóch bukmacherów
    expect(topPick(compare(offer("nfl", winner([1.4, 1.4, 1.42], [3, 3, 3])), probs(0.9)))).toBeNull();               // kurs za niski
    expect(topPick(compare(offer("nfl", winner([3.6, 3.7, 3.6], [1.3, 1.3, 1.3])), probs(0.5)))).toBeNull();          // kurs za wysoki
    expect(topPick(compare(offer("nfl", winner([2, 2, 2.05], [1.85, 1.85, 1.8], "NFL_HANDICAP")), probs(0.7)))).toBeNull();
    expect(compare(o, undefined)).toEqual([]);
  });
  it("w wyścigu odejmuje marżę z całej stawki i daje każdy zakład, który spełnia zasady", () => {
    const odds = Array.from({ length: 20 }, (_, i) => 1.15 + i * i * 0.2), fair = fairPlaces(odds, 3)!;
    expect(fair.reduce((a, b) => a + b, 0)).toBeCloseTo(3, 3); expect(fairPlaces(odds.slice(0, 10), 3)).toBeNull();
    const o = offer("f1", [{ market_key: "F1_PODIUM", line: null, name: "Podium", selections: odds.map((v, i) => sel("driver-" + String.fromCharCode(97 + i), [v, v, v])) }, { market_key: "F1_WINNER", line: null, name: "Zwycięzca", selections: odds.map((v, i) => sel("driver-" + String.fromCharCode(97 + i), [v, v, v])) }]);
    const p: ModelProbs = { model: "f1", p: new Map([["F1_PODIUM:driver-b", fair[1]! + 0.06], ["F1_PODIUM:driver-c", fair[2]! + 0.12], ["F1_PODIUM:driver-d", fair[3]! - 0.09], ["F1_WINNER:driver-c", 0.99]]) }, all = compare(o, p);
    expect(all.map((c) => c.market_key)).toEqual(["F1_PODIUM", "F1_PODIUM", "F1_PODIUM"]); expect(goodPicks(all).map((c) => c.selection.selection_key)).toEqual(all.filter((c) => c.p_model - c.p_market >= 0.05 && c.selection.best!.odds >= 1.5 && c.selection.best!.odds <= 3.5).sort((a, b) => b.p_model - b.p_market - a.p_model + a.p_market).map((c) => c.selection.selection_key)); expect(goodPicks(all)[0]!.selection.selection_key).toBe("driver-c");
    const d = offerDifferences(all); expect(d.map((x) => [x.market, x.selection, x.diff_pp > 0, x.event_id])).toEqual([["F1_PODIUM", "driver-b", true, "f1:KC|BUF|2027-01-03"], ["F1_PODIUM", "driver-c", true, "f1:KC|BUF|2027-01-03"], ["F1_PODIUM", "driver-d", false, "f1:KC|BUF|2027-01-03"]]);
  });
  it("Market Edge: jeden wpis na mecz, od strony faworyta modelu, z numerem meczu bukmachera", () => {
    const d = offerDifferences(compare(offer("nfl", winner([2], [1.85])), probs(0.6), 1));
    expect(d).toHaveLength(1); expect(d[0]).toMatchObject({ sport: "nfl", event_id: "nfl:superbet:77", market: "winner", selection: "home", model_pct: 60, books: 1 }); expect(d[0]!.diff_pp).toBeGreaterThan(5); expect(d[0]!.label).toBeUndefined();
    const e = compare(offer("euroleague", winner([2, 2, 2.05], [1.85, 1.85, 1.8], "EUROLEAGUE_WINNER")), { model: "euroleague-v1", p: new Map([["EUROLEAGUE_WINNER:home", 0.6], ["EUROLEAGUE_WINNER:away", 0.4]]) });
    expect(offerDifferences(e)[0]).toMatchObject({ sport: "euroleague", event_id: "euroleague:superbet:77", market: "winner" }); expect(modelProposal(topPick(e)!).evidence[0]!.note).toBe("Model nie zna kontuzji ani składu.");
  });
  it("ten sam zakład z reguły i z modelu to jedna propozycja", () => {
    const m = modelProposal(topPick(compare(offer("nfl", winner([2, 2, 2], [1.85, 1.85, 1.85])), probs(0.6)))!), drop = { ...m, rules: ["NHL 1"], evidence: [] };
    const all = mergeProposals([drop], [m]); expect(all).toHaveLength(1); expect(all[0]!.rules).toEqual(["NHL 1", "Model"]); expect(m.evidence[0]!.text).toContain("60,0%");
  });
});
