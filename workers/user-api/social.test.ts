import { describe, expect, it, vi } from "vitest";
import { SOCIAL_STATE_KEY, buildDrop, buildResult, buildTip, checkHook, compose, handleSocial, pickText, winnerScore, xLength } from "./social";

const now = Date.parse("2026-12-24T12:00:00Z");
const tip = { id: "t1", status: "published", market_key: "FOOTBALL_TOTAL_GOALS", selection_key: "over", line_value: 2.5, odds: "1.8", sport: "football", scheduled_at: "2026-12-26T15:00:00Z", tournament_name: "Super League (Grecja)", player_a: "Bayern Monachium", player_b: "Arsenal", analysis_text: null };
const settled = { ...tip, id: "t2", status: "settled", sport: "tennis", market_key: "TENNIS_MATCH_TOTAL_GAMES", selection_key: "under", line_value: 22.5, player_a: "Ekaterina Alexandrova", player_b: "Joanna Garland", result: "lost", revision: 1, official_result: { score_raw: "7-6(5) 4-6 6-3", winner_name: "Ekaterina Alexandrova" }, match_result: null };
const drop = (o: any = {}): any => ({ sport: "nba", event_start: "2026-12-26T01:00:00Z", home_player: "Boston Celtics", away_player: "Miami Heat", tournament_name: "NBA", ...o,
  drops: [{ market: { canonical_market_id: "NBA_HANDICAP", canonical_line: -5.5 }, selection: "hcp_home", bookmaker_count: 4, best_drop: { provider: "superbet", opening_odds: 2.1, current_odds: 1.8 }, bookmakers: [] }] });

describe("social: teksty", () => {
  it("zakłady po angielsku, nieznany rynek odpada", () => {
    expect(pickText("TENNIS_MATCH_WINNER", "player_b", null, "A", "B")).toBe("B to win");
    expect(pickText("TENNIS_MATCH_TOTAL_SETS", "over", 2.5, "A", "B")).toBe("Over 2.5 sets");
    expect(pickText("FOOTBALL_WINNER", "home", null, "A", "B")).toBe("A to win");
    expect(pickText("FOOTBALL_GOALS", "under25", 2.5, "A", "B")).toBe("Under 2.5 goals");
    expect(pickText("FOOTBALL_BTTS", "btts_no", null, "A", "B")).toBe("Both teams to score: No");
    expect(pickText("NBA_TOTAL", "over", 221.5, "A", "B")).toBe("Over 221.5 points");
    expect(pickText("NHL_TOTAL60", "under60", 5.5, "A", "B")).toBe("Under 5.5 goals in regulation");
    expect(pickText("NHL_WINNER_60", "away", null, "A", "B")).toBe("B to win in regulation");
    expect(pickText("NHL_REGULATION", "away60", null, "A", "B")).toBe("B to win in regulation");
    expect(pickText("CS2_HANDICAP_MAPS", "home", -1.5, "A", "B")).toBe("A -1.5 maps");
    expect(pickText("TENNIS_MATCH_SET_SCORE", "2:1", null, "A", "B")).toBeNull();
  });
  it("typ: dane z bazy, angielskie nazwy, po starcie znika", () => {
    const t = buildTip(tip, now)!;
    expect(t.variants[0]).toBe("⚽ Bayern Munich vs Arsenal\nSuper League Greece · Sat 26 Dec, 15:00 UTC\n\nOur pick: Over 2.5 goals @ 1.80\n\nPicks are analysis, not a guarantee. 18+");
    expect(buildTip(tip, Date.parse("2026-12-26T15:00:01Z"))).toBeNull();
  });
  it("wynik: przegrany typ też ma post, z wynikiem i zwycięzcą", () => {
    const r = buildResult(settled)!;
    expect(r.variants[0]).toContain("❌ Lost: Under 22.5 games @ 1.80");
    expect(r.variants[0]).toContain("Ekaterina Alexandrova won 7-6(5) 4-6 6-3");
    expect(buildResult({ ...tip, result: "won", revision: 1, match_result: { status: "final", home: 2, away: 1 } })!.variants[0]).toContain("Final score: Bayern Munich 2-1 Arsenal");
  });
  it("wynik tenisowy zawsze od strony zwycięzcy", () => {
    expect(winnerScore("3-6 4-6")).toBe("6-3 6-4"); expect(winnerScore("6-7(4) 6-2 4-6")).toBe("7-6(4) 2-6 6-4");
    expect(winnerScore("6-4 3-0 ret.")).toBeNull(); expect(winnerScore(null)).toBeNull();
  });
  it("spadek: bez nazwy bukmachera, każdy wariant mieści się na X", () => {
    const d = buildDrop(drop(), now)!;
    expect(d.variants[0]).toContain("Boston Celtics -5.5\n2.10 → 1.80 (-14%)");
    for (const v of d.variants) { expect(v).not.toMatch(/superbet/i); expect(xLength(v)).toBeLessThanOrEqual(280); expect(v).toContain("18+"); }
  });
  it("długość jak na X i skracanie akapitów opcjonalnych", () => {
    expect(xLength("ab🦉→")).toBe(6); expect(xLength("https://owltips.app/x")).toBe(23);
    expect(compose([{ text: "a".repeat(270) }, { text: "opcja opcja", optional: true }, { text: "18+" }])).toBe("a".repeat(270) + "\n\n18+");
  });
  it("zdanie AI: obce liczby, nazwy i obietnice odrzucone", () => {
    const src = "Odds 2.10 to 1.80, down 14%";
    expect(checkHook("The price is down 14% and still sliding.", src)).toBe("The price is down 14% and still sliding.");
    expect(checkHook("The price is down 25% and still sliding.", src)).toBeNull();
    expect(checkHook("Superbet cut the price before the rest.", src)).toBeNull();
    expect(checkHook("This one is a guaranteed winner tonight.", src)).toBeNull();
  });
});

describe("social: trasy", () => {
  const store = new Map<string, string>();
  const bucket = { get: async (k: string) => store.has(k) ? { text: async () => store.get(k)! } : null, put: async (k: string, v: string) => { store.set(k, v); } };
  const generate = vi.fn(async () => ({ ok: true, text: "Money keeps coming for Boston in this spread.", model: "m" }));
  const run = async (method: string, path: string, body?: any, extra: any = {}) => (await handleSocial(new Request("https://x.test" + path, { method }), new URL("https://x.test" + path), (async () => [tip, settled]) as any, {
    json: (b, s = 200) => Response.json(b, { status: s }), error: (s, code) => Response.json({ code }, { status: s }), readJson: async () => body ?? null, bucket, ai: { generate } as any, drops: async () => [drop()], now, ...extra }))!;
  it("opublikowany znika z kolejki i trafia do historii, przywrócony wraca z własnym tekstem", async () => {
    let d: any = await (await run("GET", "/admin/social")).json();
    expect(d.items.map((i: any) => i.kind)).toEqual(["tip", "result", "drop"]);
    const key = d.items[0].key;
    expect((await run("PATCH", "/admin/social", { key, status: "posted", text: "My text 18+" })).status).toBe(200);
    d = await (await run("GET", "/admin/social")).json();
    expect(d.items).toHaveLength(2); expect(d.history[0]).toMatchObject({ key, status: "posted", text: "My text 18+" });
    await run("PATCH", "/admin/social", { key, status: "pending" });
    d = await (await run("GET", "/admin/social")).json();
    expect(d.items[0]).toMatchObject({ key, text: "My text 18+", edited: true });
    expect(store.has(SOCIAL_STATE_KEY)).toBe(true);
  });
  it("brak danych o spadkach nie blokuje typów i wyników", async () => {
    const d: any = await (await run("GET", "/admin/social", undefined, { drops: async () => { throw new Error("x"); } })).json();
    expect(d.drops_ok).toBe(false); expect(d.items).toHaveLength(2);
  });
  it("AI dokłada pierwsze zdanie, dane zostają z bazy; zły klucz i zły status odrzucone", async () => {
    const key = buildDrop(drop(), now)!.key, d: any = await (await run("POST", "/admin/social/ai", { key })).json();
    expect(d.text.startsWith("Money keeps coming for Boston in this spread.\n\n")).toBe(true); expect(d.text).toContain("2.10 → 1.80 (-14%)");
    expect((await run("PATCH", "/admin/social", { key: "nope", status: "posted" })).status).toBe(404);
    expect((await run("PATCH", "/admin/social", { key, status: "zly" })).status).toBe(400);
  });
});
