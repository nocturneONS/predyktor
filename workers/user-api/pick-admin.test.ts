import { describe, expect, it } from "vitest";
import { DEFAULT_PICK_ENGINE_CONFIG, evaluateEvent } from "../shared/pick-engine";
import { isPickAdminRoute, snapshotFromDecision, summariseShadow } from "./pick-admin";

const NOW = new Date("2026-12-20T10:00:00Z");
const at = (h: number) => new Date(NOW.getTime() + h * 3600e3).toISOString();
const book = (a: number, b: number) => ({ markets: [{ canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null, outcomes: [
  { canonical_selection: "PARTICIPANT_A", odds: a, updated_at: at(-1) }, { canonical_selection: "PARTICIPANT_B", odds: b, updated_at: at(-1) }] }] });

describe("pick admin", () => {
  it("routes", () => {
    expect(isPickAdminRoute("/admin/picks")).toBe(true);
    expect(isPickAdminRoute("/admin/picks/00000000-0000-4000-8000-000000000001/approve")).toBe(true);
    expect(isPickAdminRoute("/admin/picks/x/approve")).toBe(false);
    expect(isPickAdminRoute("/admin/tips/event-markets")).toBe(true);
  });
  it("builds a publication snapshot accepted by the database rules", () => {
    const d = evaluateEvent({ event_id: "e", event_start: at(20), status: "scheduled", tour: "ATP",
      bookmakers: { a: book(1.66, 2.12), b: book(1.65, 2.15), c: book(1.67, 2.10) } },
      { prediction_id: "p", family: "ml_v2", segment: "ATP", probability_a: 0.45, predicted_at: at(-1) }, DEFAULT_PICK_ENGINE_CONFIG, null, NOW);
    expect(d.category).toBe("VALUE_CONFIRMED");
    const s = snapshotFromDecision(d, { a: "Alcaraz", b: "Sinner" }, "prop", 1);
    expect(s.odds).toBeGreaterThan(1);
    expect(s.odds_source).toBeTruthy();
    expect(s.canonical_market_id).toBe("TENNIS_MATCH_WINNER");
    expect(s.selection_label).toBe("Sinner");
    expect(s.engine.label).toBe("model niezwalidowany");
    expect(s.model_probabilities.a).toBeCloseTo(0.45);
  });
  it("summarises shadow results: ROI, CLV and forecast quality", () => {
    const r = summariseShadow([
      { category: "VALUE_CONFIRMED", selection_key: "player_b", entry_odds: 2.2, closing_median: 2.0, ev: 0.06, winner_side: "B", result_type: "regular", p_model_a: 0.45, p_market_a: 0.55, hybrid_a: { w80: 0.53 }, segment: "ATP" },
      { category: "VALUE_CONFIRMED", selection_key: "player_a", entry_odds: 3.0, closing_median: 3.0, ev: 0.05, winner_side: "B", result_type: "regular", p_model_a: 0.36, p_market_a: 0.32, hybrid_a: { w80: 0.33 }, segment: "WTA" },
      { category: "NO_BET", selection_key: null, entry_odds: null, closing_median: null, ev: null, winner_side: null, result_type: null, p_model_a: null, p_market_a: null, hybrid_a: null, segment: null },
    ]);
    const vc = r.categories.VALUE_CONFIRMED as any;
    expect(vc.settled).toBe(2);
    expect(vc.roi).toBeCloseTo((1.2 - 1) / 2);
    expect(vc.avg_clv).toBeCloseTo(0.05);
    expect((r.forecasts.market as any).n).toBe(2);
    expect(r.forecasts).toHaveProperty("hybrid_w80");
  });
});
