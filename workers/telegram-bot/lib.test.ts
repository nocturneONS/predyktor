import { describe, expect, it } from "vitest";
import { dropCandidates, dropDigest, inQuietHours, newLinkCode, normalizePrefs, webhookSecret, DEFAULT_PREFS } from "./lib";

const ev = { event_id: "e1", event_start: "2026-12-20T15:00:00Z", event_name: null, home_player: "Iga <Świątek>", away_player: "Coco Gauff", tournament_name: "WTA Brisbane", tour: null, category_name: null };
describe("telegram alerts", () => {
  it("normalizes preferences with safe bounds", () => {
    const p = normalizePrefs({ value: { enabled: true }, dropping: { min_drop: 500 }, quiet: { from: "25:00", to: "07:30" } });
    expect(p).not.toHaveProperty("value");
    expect(p.dropping.min_drop).toBe(80);
    expect(p.quiet.from).toBe("23:00");
    expect(p.quiet.to).toBe("07:30");
  });

  it("respects quiet hours across midnight in Warsaw time", () => {
    expect(inQuietHours(DEFAULT_PREFS, new Date("2026-12-19T23:30:00Z"))).toBe(true); // 00:30 PL
    expect(inQuietHours(DEFAULT_PREFS, new Date("2026-12-19T11:00:00Z"))).toBe(false); // 12:00 PL
    expect(inQuietHours(normalizePrefs({ quiet: { enabled: false } }), new Date("2026-12-19T23:30:00Z"))).toBe(false);
  });

  it("re-alerts dropping odds only when the drop grows by another 5 points", () => {
    const d = (pct: number) => [{ ...ev, drops: [{ market: { kind: "match_winner", canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null }, selection: "player_a", bookmaker_count: 3, best_drop: { provider: "sts", opening_odds: 2, current_odds: 1.8, drop_pct: pct } }] }];
    expect(dropCandidates(d(7) as any, DEFAULT_PREFS)[0].key).toBe(dropCandidates(d(9.9) as any, DEFAULT_PREFS)[0].key);
    expect(dropCandidates(d(7) as any, DEFAULT_PREFS)[0].key).not.toBe(dropCandidates(d(10.1) as any, DEFAULT_PREFS)[0].key);
    expect(dropCandidates(d(7) as any, normalizePrefs({ dropping: { min_drop: 8 } }))).toEqual([]);
  });

  it("spadek: największy procent, bez bukmachera, kursów, nagłówka i stopki", () => {
    const text = dropDigest([{ key: "k", event: ev as any, drop: { market: { canonical_market_id: "TENNIS_MATCH_TOTAL_GAMES", canonical_line: 22.5 }, selection: "over", bookmaker_count: 4, best_drop: { provider: "superbet", opening_odds: 2, current_odds: 1.56, drop_pct: 22 } } }], 2);
    expect(text).toBe("<b>Iga &lt;Świątek&gt; – Coco Gauff</b>\nWTA Brisbane · 20.12, 16:00\nLiczba gemów: Powyżej 22.5\nSpadek kursu: <b>−22%</b>\n\n+2 więcej na stronie Owltips.");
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
