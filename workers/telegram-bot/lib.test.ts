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
    expect(inQuietHours(DEFAULT_PREFS, new Date("2026-12-19T23:30:00Z"), "Europe/Warsaw")).toBe(true); // 00:30 PL
    expect(inQuietHours(DEFAULT_PREFS, new Date("2026-12-19T11:00:00Z"), "Europe/Warsaw")).toBe(false); // 12:00 PL
    expect(inQuietHours(normalizePrefs({ quiet: { enabled: false } }), new Date("2026-12-19T23:30:00Z"), "Europe/Warsaw")).toBe(false);
    // Strefa z ustawień: w Nowym Jorku o 23:30 UTC jest 18:30, a o 5:00 UTC północ (31.12.2026).
    expect(["2026-12-19T23:30:00Z", "2026-12-20T05:00:00Z", "2026-12-20T12:59:00Z", "2026-12-20T13:00:00Z"].map((t) => inQuietHours(DEFAULT_PREFS, new Date(t), "America/New_York"))).toEqual([false, true, true, false]);
  });

  it("re-alerts dropping odds only when the drop grows by another 5 points", () => {
    const d = (pct: number) => [{ ...ev, drops: [{ market: { kind: "match_winner", canonical_market_id: "TENNIS_MATCH_WINNER", canonical_line: null }, selection: "player_a", bookmaker_count: 3, best_drop: { provider: "sts", opening_odds: 2, current_odds: 1.8, drop_pct: pct } }] }];
    expect(dropCandidates(d(7) as any, DEFAULT_PREFS)[0].key).toBe(dropCandidates(d(9.9) as any, DEFAULT_PREFS)[0].key);
    expect(dropCandidates(d(7) as any, DEFAULT_PREFS)[0].key).not.toBe(dropCandidates(d(10.1) as any, DEFAULT_PREFS)[0].key);
    expect(dropCandidates(d(7) as any, normalizePrefs({ dropping: { min_drop: 8 } }))).toEqual([]);
  });

  it("spadek: największy procent, stary i obecny kurs, bez bukmachera, nagłówka i stopki", () => {
    const text = dropDigest([{ key: "k", event: ev as any, drop: { market: { canonical_market_id: "TENNIS_MATCH_TOTAL_GAMES", canonical_line: 22.5 }, selection: "over", bookmaker_count: 4, best_drop: { provider: "superbet", opening_odds: 2, current_odds: 1.56, drop_pct: 22 } } }], 2);
    expect(text).toBe("<b>Iga &lt;Świątek&gt; – Coco Gauff</b>\nWTA Brisbane · 20.12, 16:00\nLiczba gemów: Powyżej 22,5\nSpadek kursu: <b>−22%</b>\n<s>2.00</s> → <b>1.56</b>\n\n+2 więcej na stronie Owltips.");
  });

  it("spadki w każdej dyscyplinie: nazwy zakładów jak na stronie (30.12.2026, 23:32)", () => {
    const line = (sport: string, id: string, selection: string, canonical_line: number | null = null, more = {}) => dropDigest([{ key: "k", event: { ...ev, sport, home_player: "Dom", away_player: sport === "f1" ? "" : "Gość", tournament_name: sport === "football" ? "E1" : sport } as any, drop: { market: { canonical_market_id: id, canonical_line, ...more }, selection, best_drop: { drop_pct: 7 } } }], 0).split("\n");
    expect(line("football", "FOOTBALL_WINNER", "away").slice(1, 3)).toEqual(["Championship · 20.12, 16:00", "Zwycięzca meczu: Gość"]);
    expect([["football", "FOOTBALL_GOALS", "over25", 2.5], ["football", "FOOTBALL_BTTS", "btts_no"], ["nhl", "NHL_REGULATION", "home60"], ["nhl", "NHL_TOTAL60", "under60", 5.5], ["nfl", "NFL_HANDICAP", "hcp_away", 3.5], ["nba", "NBA_HANDICAP", "hcp_home", -7.5], ["euroleague", "EUROLEAGUE_TOTAL", "over", 160.5]].map((x) => (line as any)(...x)[2]))
      .toEqual(["Liczba goli: Powyżej 2,5", "Obie drużyny strzelą: Nie", "Zwycięzca meczu: Dom", "Liczba goli po 60 minutach: Poniżej 5,5", "Handicap: Gość +3,5", "Handicap: Dom −7,5", "Liczba punktów: Powyżej 160,5"]);
    expect([line("f1", "F1_WINNER", "x", null, { name: "Zwycięzca wyścigu", label: "Lando Norris wygra wyścig" })[0], line("f1", "F1_WINNER", "x", null, { name: "Zwycięzca wyścigu", label: "Lando Norris wygra wyścig" })[2]]).toEqual(["<b>Dom</b>", "Zwycięzca wyścigu: Lando Norris wygra wyścig"]);
  });
  it("ten sam mecz pod identyfikatorem innego bukmachera nie daje drugiego powiadomienia", () => {
    const key = (event_id: string, event_start: string) => dropCandidates([{ ...ev, sport: "nba", event_id, event_start, drops: [{ market: { canonical_market_id: "NBA_WINNER", canonical_line: null }, selection: "home", best_drop: { drop_pct: 7 } }] }] as any, DEFAULT_PREFS)[0].key;
    expect(key("nba:sts:1", "2027-01-02T00:10:00Z")).toBe(key("nba:superbet:9", "2027-01-01T23:58:00Z")); expect(key("nba:sts:1", "2027-01-02T00:10:00Z")).not.toBe(key("nba:sts:1", "2027-01-04T00:10:00Z"));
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
