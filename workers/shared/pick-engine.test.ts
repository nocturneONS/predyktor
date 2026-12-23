import { describe, expect, it } from "vitest";
import { DEFAULT_PICK_ENGINE_CONFIG as C, evaluateEvent, normalizeConfig, featureMissingShare } from "./pick-engine";

const NOW = new Date("2026-12-20T10:00:00Z");
const at = (h: number) => new Date(NOW.getTime() + h * 3600e3).toISOString();
function book(a: number, b: number, hist?: Array<[number, number, number]>) {
  const h = (i: 1 | 2) => (hist ?? []).map(([hh, oa, ob]) => ({ odds: i === 1 ? oa : ob, updated_at: at(hh) }));
  return { markets: [{ canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null, outcomes: [
    { canonical_selection: "PARTICIPANT_A", odds: a, updated_at: at(-1), history: h(1) },
    { canonical_selection: "PARTICIPANT_B", odds: b, updated_at: at(-1), history: h(2) },
  ] }] };
}
const event = (books: Record<string, any>, extra: Record<string, unknown> = {}) => ({ event_id: "e1", event_start: at(20), status: "scheduled", tour: "ATP", bookmakers: books, ...extra });
const model = (pA: number, extra: Record<string, unknown> = {}) => ({ prediction_id: "p1", family: "ml_v2", segment: "ATP", probability_a: pA, predicted_at: at(-2), ...extra });
const market = { sts: book(1.66, 2.12), betclic: book(1.65, 2.15), lvbet: book(1.67, 2.10), superbet: book(1.64, 2.18) };

describe("pick engine", () => {
  it("spec example: market 1.66/2.12, model 1.80/1.90 → underdog is value", () => {
    const d = evaluateEvent(event(market), model(1 / 1.80 / (1 / 1.80 + 1 / 1.90)), C, null, NOW);
    expect(d.category).toBe("VALUE_CONFIRMED");
    expect(d.selection_key).toBe("player_b");
    expect(d.chosen!.best_odds).toBe(2.18);
    expect(d.chosen!.ev!).toBeGreaterThan(0.04);
    expect(d.chosen!.deviation_pp).toBeGreaterThan(3);
    expect(d.min_odds_profitable).toBeCloseTo(2.06, 2); // 1 / p_model(B) po usunięciu marży z 1.80/1.90
    expect(Object.keys(d.chosen!.hybrid)).toEqual(["w70", "w80", "w90"]);
  });
  it("becomes PREMIUM only when strong and stable across two runs", () => {
    const strong = model(0.40);
    const first = evaluateEvent(event(market), strong, C, null, NOW);
    expect(first.category).toBe("VALUE_CONFIRMED");
    const second = evaluateEvent(event(market), strong, C, { category: first.category, side: first.side }, NOW);
    expect(second.category).toBe("PREMIUM");
  });
  it("model agrees with market and no value → MARKET_AGREEMENT, no side", () => {
    const d = evaluateEvent(event(market), model(0.565), C, null, NOW);
    expect(d.category).toBe("MARKET_AGREEMENT");
    expect(d.side).toBeNull();
  });
  it("model picks the other favourite but EV too low → MARKET_DISAGREEMENT", () => {
    const even = { a: book(1.90, 1.95), b: book(1.92, 1.93), c: book(1.91, 1.94) };
    const d = evaluateEvent(event(even), model(0.49), C, null, NOW);
    expect(d.category).toBe("MARKET_DISAGREEMENT");
  });
  it("big model edge but negative EV is never published", () => {
    const short = { a: book(1.20, 4.6), b: book(1.21, 4.5), c: book(1.19, 4.7) };
    const d = evaluateEvent(event(short), model(0.80), C, null, NOW);
    expect(["NO_BET", "OBSERVATION", "MARKET_AGREEMENT"]).toContain(d.category);
  });
  it("fewer than 3 books → NO_BET", () => {
    const d = evaluateEvent(event({ sts: book(1.66, 2.12), betclic: book(1.65, 2.15) }), model(0.4), C, null, NOW);
    expect(d.category).toBe("NO_BET");
    expect(d.reasons[0]).toMatch(/bukmacher/);
  });
  it("disabled segment (ITF), stale prediction and started match → NO_BET", () => {
    expect(evaluateEvent(event(market, { tour: "ITF" }), model(0.4, { segment: "ITF" }), C, null, NOW).category).toBe("NO_BET");
    expect(evaluateEvent(event(market), model(0.4, { predicted_at: at(-100) }), C, null, NOW).category).toBe("NO_BET");
    expect(evaluateEvent(event(market, { event_start: at(-1) }), model(0.4), C, null, NOW).category).toBe("NO_BET");
    expect(evaluateEvent(event(market), null, C, null, NOW).category).toBe("NO_BET");
  });
  it("ignores an outlier quote for EV", () => {
    const withOutlier = { ...market, betfan: book(1.5, 3.5) };
    const d = evaluateEvent(event(withOutlier), model(0.45), C, null, NOW);
    expect(d.chosen!.best_odds).not.toBe(3.5);
  });
  it("ruch kursu jest tylko informacją i nie zmienia wyboru typu", () => {
    const hist: Array<[number, number, number]> = [[-30, 1.95, 1.85], [-1, 1.66, 2.12]];
    const moving = { sts: book(1.66, 2.12, hist), betclic: book(1.65, 2.15, hist), lvbet: book(1.67, 2.10, hist), superbet: book(1.64, 2.18, hist) };
    const d = evaluateEvent(event(moving), model(0.45), C, null, NOW);
    expect(d.category).toBe("VALUE_CONFIRMED");
    expect(d.checks.find((c) => c.id === "market_move")).toMatchObject({ ok: false, blocking: false });
  });
  it("data quality: too many missing features → NO_BET", () => {
    expect(featureMissingShare({ a: 1, b: null, c: null })).toBeCloseTo(2 / 3);
    expect(evaluateEvent(event(market), model(0.4, { feature_snapshot: { a: 1, b: null, c: null } }), C, null, NOW).category).toBe("NO_BET");
  });
  it("normalizeConfig keeps safe defaults and reports bad values", () => {
    const { config, errors } = normalizeConfig({ min_ev: 0.06, min_books: 99, segments: { ITF: { enabled: true } } });
    expect(config.min_ev).toBe(0.06);
    expect(config.min_books).toBe(3);
    expect(config.segments.ITF.enabled).toBe(true);
    expect(errors[0]).toMatch(/min_books/);
  });
});
