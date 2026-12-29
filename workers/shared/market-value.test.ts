import { describe, expect, it } from "vitest";
import { buildMarketValueSnapshot, limitMarketValue, MODEL_VALUE_STATUS } from "./market-value";

const now = new Date("2026-12-19T12:00:00Z");
const fresh = "2026-12-19T09:00:00Z";

function winner(a: number, b: number, opts: { changedAt?: string; prevA?: number } = {}) {
  const changed = opts.changedAt ?? "2026-12-19T09:00:00Z";
  const hist = (odds: number, prev?: number) => [
    { odds: prev ?? odds, updated_at: "2026-12-19T01:00:00Z" },
    { odds, updated_at: changed },
  ];
  return { markets: [{ canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null, label: "Zwycięzca meczu", outcomes: [
    { canonical_selection: "PARTICIPANT_A", odds: a, updated_at: fresh, history: hist(a, opts.prevA) },
    { canonical_selection: "PARTICIPANT_B", odds: b, updated_at: fresh, history: hist(b) },
  ] }] };
}

function event(books: Record<string, any>, extra: Record<string, any> = {}) {
  return { event_id: "e1", event_start: "2026-12-19T18:00:00Z", status: "scheduled", home_player: "A", away_player: "B", bookmakers: books, ...extra };
}

describe("market value", () => {
  it("flags a bookmaker priced above the de-margined median of the others", () => {
    const r = buildMarketValueSnapshot([event({
      sts: winner(2.30, 1.60), betclic: winner(2.00, 1.80), superbet: winner(2.02, 1.78), lvbet: winner(1.98, 1.82),
    })], now);
    expect(r.count).toBe(1);
    const s = r.events[0].signals[0];
    expect(s.provider).toBe("sts");
    expect(s.selection).toBe("player_a");
    expect(s.reference_count).toBe(3);
    expect(s.ev_pct).toBeGreaterThan(3);
  });

  it("needs at least three reference bookmakers", () => {
    const r = buildMarketValueSnapshot([event({ sts: winner(2.30, 1.60), betclic: winner(2.00, 1.80), superbet: winner(2.02, 1.78) })], now);
    expect(r.count).toBe(0);
  });

  it("skips started matches, stale quotes and odds outside 1.30–6.00", () => {
    const books = { sts: winner(2.30, 1.60), betclic: winner(2.00, 1.80), superbet: winner(2.02, 1.78), lvbet: winner(1.98, 1.82) };
    expect(buildMarketValueSnapshot([event(books, { event_start: "2026-12-19T11:00:00Z" })], now).count).toBe(0);
    const old: any = structuredClone(books);
    for (const o of old.sts.markets[0].outcomes) o.updated_at = "2026-12-19T04:00:00Z";
    expect(buildMarketValueSnapshot([event(old)], now).count).toBe(0);
    const longshot = { sts: winner(7.5, 1.10), betclic: winner(6.0, 1.12), superbet: winner(6.2, 1.12), lvbet: winner(5.9, 1.13) };
    expect(buildMarketValueSnapshot([event(longshot)], now).count).toBe(0);
  });

  it("labels stale bookmaker vs own move", () => {
    const stale = buildMarketValueSnapshot([event({
      sts: winner(2.30, 1.60, { changedAt: "2026-12-18T20:00:00Z" }),
      betclic: winner(2.00, 1.80, { prevA: 2.3 }), superbet: winner(2.02, 1.78, { prevA: 2.3 }), lvbet: winner(1.98, 1.82, { prevA: 2.3 }),
    })], now);
    expect(stale.events[0].signals[0].signal_type).toBe("stale_bookmaker");
    const own = buildMarketValueSnapshot([event({
      sts: winner(2.30, 1.60, { prevA: 2.0 }), betclic: winner(2.00, 1.80), superbet: winner(2.02, 1.78), lvbet: winner(1.98, 1.82),
    })], now);
    expect(own.events[0].signals[0].signal_type).toBe("own_move");
  });

  it("keeps lines apart and scopes the list on the server", () => {
    const tg = (line: number, over: number) => ({ markets: [{ canonical_market_id: "TENNIS_MATCH_TOTAL_GAMES", canonical_line: line, outcomes: [
      { canonical_selection: "OVER", odds: over, updated_at: fresh }, { canonical_selection: "UNDER", odds: 1.85, updated_at: fresh }] }] });
    const r = buildMarketValueSnapshot([event({ sts: tg(22.5, 2.2), betclic: tg(23.5, 1.85), superbet: tg(23.5, 1.86), lvbet: tg(23.5, 1.84) })], now);
    expect(r.count).toBe(0);
    expect(limitMarketValue([1, 2, 3, 4], 3)).toEqual([1, 2, 3]);
    expect(limitMarketValue([1, 2, 3, 4], null).length).toBe(4);
    expect(MODEL_VALUE_STATUS.status).toBe("disabled");
  });
});
