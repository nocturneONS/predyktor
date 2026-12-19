import { describe, expect, it } from "vitest";
import { allowance, dropCandidates, dropDigest, inQuietHours, newLinkCode, normalizePrefs, valueCandidates, valueDigest, webhookSecret, DEFAULT_PREFS } from "./lib";

const ev = { event_id: "e1", event_start: "2026-12-20T15:00:00Z", event_name: null, home_player: "Iga <Świątek>", away_player: "Coco Gauff", tournament_name: "WTA Brisbane", tour: null, category_name: null };
const sig = (ev_pct: number, type: "stale_bookmaker" | "own_move", provider = "sts") => ({
  market: { canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null, name: "Zwycięzca" }, selection: "player_a", provider,
  odds: 2.3, fair_prob: 0.46, fair_odds: 2.17, ev_pct, reference_count: 4, market_average_odds: 2.05, signal_type: type,
  quote_last_change_at: null, market_last_change_at: null,
});

describe("telegram alerts", () => {
  it("normalizes preferences with safe bounds", () => {
    const p = normalizePrefs({ value: { min_ev: 1, stale_only: "x" }, dropping: { min_drop: 500 }, quiet: { from: "25:00", to: "07:30" } });
    expect(p.value.min_ev).toBe(3);
    expect(p.value.stale_only).toBe(true);
    expect(p.dropping.min_drop).toBe(80);
    expect(p.quiet.from).toBe("23:00");
    expect(p.quiet.to).toBe("07:30");
  });

  it("respects quiet hours across midnight in Warsaw time", () => {
    expect(inQuietHours(DEFAULT_PREFS, new Date("2026-12-19T23:30:00Z"))).toBe(true); // 00:30 PL
    expect(inQuietHours(DEFAULT_PREFS, new Date("2026-12-19T11:00:00Z"))).toBe(false); // 12:00 PL
    expect(inQuietHours(normalizePrefs({ quiet: { enabled: false } }), new Date("2026-12-19T23:30:00Z"))).toBe(false);
  });

  it("filters value signals by type and threshold", () => {
    const events = [{ ...ev, signals: [sig(6, "stale_bookmaker"), sig(9, "own_move", "lvbet"), sig(3.5, "stale_bookmaker", "betfan")] }];
    expect(valueCandidates(events as any, DEFAULT_PREFS).map((c) => c.signal.provider)).toEqual(["sts", "betfan"]);
    const all = normalizePrefs({ value: { stale_only: false, min_ev: 5 } });
    expect(valueCandidates(events as any, all).map((c) => c.signal.provider)).toEqual(["lvbet", "sts"]);
    expect(valueCandidates(events as any, normalizePrefs({ value: { enabled: false } }))).toEqual([]);
  });

  it("re-alerts dropping odds only when the drop grows by another 5 points", () => {
    const d = (pct: number) => [{ ...ev, drops: [{ market: { kind: "match_winner", canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null }, selection: "player_a", bookmaker_count: 3, best_drop: { provider: "sts", opening_odds: 2, current_odds: 1.8, drop_pct: pct } }] }];
    expect(dropCandidates(d(7) as any, DEFAULT_PREFS)[0].key).toBe(dropCandidates(d(9.9) as any, DEFAULT_PREFS)[0].key);
    expect(dropCandidates(d(7) as any, DEFAULT_PREFS)[0].key).not.toBe(dropCandidates(d(10.1) as any, DEFAULT_PREFS)[0].key);
    expect(dropCandidates(d(7) as any, normalizePrefs({ dropping: { min_drop: 8 } }))).toEqual([]);
  });

  it("limits Free to the daily allowance and caps every digest", () => {
    expect(allowance("free", false, "value", 0)).toBe(3);
    expect(allowance("free", false, "value", 3)).toBe(0);
    expect(allowance("premium", false, "value", 500)).toBe(10);
    expect(allowance("free", true, "dropping", 99)).toBe(10);
  });

  it("formats messages with escaping and the 18+ footer", () => {
    const events = [{ ...ev, signals: [sig(6, "stale_bookmaker")] }];
    const text = valueDigest(valueCandidates(events as any, DEFAULT_PREFS), 2);
    expect(text).toContain("Iga &lt;Świątek&gt;");
    expect(text).toContain("STS <b>2.30</b>");
    expect(text).toContain("+6.0%");
    expect(text).toContain("spóźniony bukmacher");
    expect(text).toContain("+2 więcej");
    expect(text).toContain("18+");
    const drops = dropDigest([{ key: "k", event: ev as any, drop: { market: { canonical_market_id: "TENNIS_MATCH_TOTAL_GAMES", canonical_line: 22.5 }, selection: "over", bookmaker_count: 4, best_drop: { provider: "efortuna", opening_odds: 2, current_odds: 1.8, drop_pct: 10 } } }], 0);
    expect(drops).toContain("Powyżej 22.5");
    expect(drops).toContain("Fortuna 2.00 → <b>1.80</b>");
  });

  it("creates Telegram-safe link codes and a stable webhook secret", async () => {
    const c = newLinkCode();
    expect(c).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const a = await webhookSecret("123:abc"), b = await webhookSecret("123:abc");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{48}$/);
    expect(await webhookSecret("123:abd")).not.toBe(a);
  });
});

import { moveCandidates, moveDigest } from "./lib";
describe("market move alerts", () => {
  const mev = (shift: number, side: "player_a" | "player_b" = "player_a") => ({ event_id: "e1", event_start: "2026-12-20T15:00:00Z", event_name: null, home_player: "Iga", away_player: "Coco", tournament_name: "WTA", tour: null, category_name: null,
    move: { market: "TENNIS_MATCH_WINNER", side, open_prob: 0.5, current_prob: 0.5 + shift / 100, shift_pp: shift, shift_24h_pp: 2, agreeing: 4, providers_total: 5, strength: "strong", first_mover: { provider: "betclic", at: "2026-12-19T00:00:00Z" }, providers: [] } });
  it("filters by threshold and re-alerts every 3 pp", () => {
    expect(moveCandidates([mev(5)] as any, normalizePrefs({}))).toEqual([]);
    expect(moveCandidates([mev(7)] as any, normalizePrefs({})).length).toBe(1);
    expect(moveCandidates([mev(7)] as any, normalizePrefs({}))[0].key).toBe(moveCandidates([mev(8.5)] as any, normalizePrefs({}))[0].key);
    expect(moveCandidates([mev(7)] as any, normalizePrefs({}))[0].key).not.toBe(moveCandidates([mev(9.1)] as any, normalizePrefs({}))[0].key);
    expect(moveCandidates([mev(7)] as any, normalizePrefs({ move: { enabled: false } }))).toEqual([]);
  });
  it("says it is an estimate, not money", () => {
    const t = moveDigest(moveCandidates([mev(7)] as any, normalizePrefs({})), 0);
    expect(t).toContain("nie kwoty postawione");
    expect(t).toContain("50% → <b>57%</b>");
    expect(t).toContain("pierwszy ruszył Betclic");
  });
});
