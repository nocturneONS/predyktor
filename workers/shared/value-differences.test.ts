import { describe, expect, it } from "vitest";
import { DIFFERENCES_KEY, fairProbs, footballDifferences, readDifferences, refreshDifferences, tennisDifferences, usDifferences } from "./value-differences";

const NOW = Date.parse("2026-12-23T12:00:00Z"), at = "2026-12-26T12:30:00Z";
const game = (provider: string, odds: Record<string, number>, over = {}) => ({ id: provider + "1", provider, league: "E1", start_at: at, home: "Bolton", away: "Burnley", home_team: "Bolton", away_team: "Burnley",
  p_home: 0.65, p_away: 0.15, p_over25: 0.52, p_under25: 0.48, p_btts_yes: 0.4, p_btts_no: 0.6, odds, ...over });

describe("rozbieżności model–bukmacher", () => {
  it("usuwa marżę i odrzuca niepełne kursy", () => {
    expect(fairProbs([2, 2])!.map((v) => v.toFixed(3))).toEqual(["0.500", "0.500"]);
    expect(fairProbs([1.9, 1.9])!.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(fairProbs([2, undefined, 3])).toBeNull(); expect(fairProbs([1.2, 1.2])).toBeNull();
  });
  it("plus: model wyżej, minus: bukmacher wyżej, zgodne rynki pominięte, jeden wpis z kilku bukmacherów", () => {
    const d = footballDifferences([game("superbet", { home: 2.1, draw: 3.6, away: 3.5, over25: 1.9, under25: 1.9, btts_yes: 3.6, btts_no: 1.28 }), game("sts", { home: 2.2, draw: 3.5, away: 3.4 })], NOW);
    expect(d.map((x) => [x.market, x.selection, x.diff_pp > 0, x.books])).toEqual([["winner", "home", true, 2], ["btts", "btts_no", false, 1]]);
    expect(d[0]).toMatchObject({ odds: 2.2, provider: "sts", model_pct: 65, event_id: "superbet1" });
    expect(d[0].diff_pp).toBeCloseTo(d[0].model_pct - d[0].market_pct, 1);
  });
  it("bez kursu na remis nie zawyża szans; mecze rozpoczęte i remis nie są typem", () => {
    expect(footballDifferences([game("sts", { home: 2.1, away: 3.5 })], NOW)).toEqual([]);
    expect(footballDifferences([game("sts", { home: 2.1, draw: 3.6, away: 3.5 }, { start_at: "2026-12-23T11:00:00Z" })], NOW)).toEqual([]);
    expect(footballDifferences([game("sts", { home: 1.5, draw: 9, away: 6 }, { p_home: 0.6, p_away: 0.15 })], NOW).every((x) => x.selection !== "draw")).toBe(true);
  });
  const t = { event_id: "e", start_at: at, home: "A", away: "B", tournament: "T", model: { p_a: 0.35 }, market: { p_a: 0.55, quotes: [{ provider: "sts", odds_a: 1.7, odds_b: 2.1 }, { provider: "lvbet", odds_a: 1.72, odds_b: 2.05 }] }, checks: [{ id: "segment_enabled", ok: false }] };
  it("tenis: typ modelu i najlepszy kurs; nieświeża prognoza pominięta", () => {
    expect(tennisDifferences([t], NOW)[0]).toMatchObject({ selection: "player_b", model_pct: 65, market_pct: 45, diff_pp: 20, odds: 2.1, provider: "sts", books: 2 });
    const quotes = tennisDifferences([t], NOW)[0]!.quotes; expect(quotes.length).toBe(2); expect(quotes[0]).toMatchObject({ provider: "sts", odds: 2.1 }); expect(quotes[0]!.fair_pct).toBeLessThan(100 / 2.1);
    expect(tennisDifferences([{ ...t, checks: [{ id: "prediction_fresh", ok: false }] }], NOW)).toEqual([]);
  });
  it("kurs otwarcia trafia do kursów bukmacherów, a gdy go nie ma, pole znika", () => {
    const f = footballDifferences([game("sts", { home: 2.2, draw: 3.5, away: 3.4 }, { opens: { home: 2.05, away: 3.6 } }), game("lvbet", { home: 2.1, draw: 3.5, away: 3.5 })], NOW)[0]!;
    const q = Object.fromEntries(f.quotes.map((x) => [x.provider, x])); expect(q.sts!.open).toBe(f.selection === "home" ? 2.05 : 3.6); expect(q.lvbet).not.toHaveProperty("open");
    const g = tennisDifferences([{ ...t, opens: [{ provider: "sts", side: "PARTICIPANT_B", open: 1.95 }, { provider: "sts", side: "PARTICIPANT_A", open: 1.8 }] }], NOW)[0]!;
    expect(g.quotes.map((x) => x.open)).toEqual([1.95, undefined]);
  });
  const hou = (provider: string, home: number, away: number, over = {}) => ({ sport: "nba" as const, id: "1", provider, start_at: "2026-12-28T02:00:00Z", home: "HOU", away: "OKC", p_home: 0.658, odds: { home, away }, opens: { home: 1.35, away: 3.2 }, ...over });
  it("NBA i NHL: zwycięzca meczu, minus po reakcji bukmacherów, jeden mecz mimo różnych godzin", () => {
    const d = usDifferences([hou("superbet", 1.06, 7.9), hou("lvbet", 1.09, 7.5, { start_at: "2026-12-28T02:07:00Z" })], NOW); expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ sport: "nba", event_id: "nba:superbet:1", home: "Houston Rockets", away: "Oklahoma City Thunder", competition: "NBA", market: "winner", selection: "home", model_pct: 65.8, odds: 1.09, provider: "lvbet", books: 2 }); expect(d[0]!.diff_pp).toBeLessThan(-20); expect(d[0]!.quotes[0]!.open).toBe(1.35);
    expect(usDifferences([hou("sts", 1.5, 2.6)], NOW)).toEqual([]); expect(usDifferences([hou("sts", 1.07, 8, { start_at: "2026-12-23T11:00:00Z" })], NOW)).toEqual([]);
  });
  it("błąd w NBA i NHL nie zabiera piłki i tenisa", async () => {
    let saved = ""; const sql = async (q: TemplateStringsArray) => { const text = q.join(""); if (text.includes("us_predictions")) throw new Error("brak tabeli"); return text.includes("max(predicted_at)") ? [{}] : text.includes("football_predictions") ? [game("sts", { home: 2.2, draw: 3.5, away: 3.4 })] : [t]; };
    expect(await refreshDifferences(sql, { get: async () => null, put: async (_k, v) => { saved = v; } }, new Date(NOW))).toMatchObject({ football: 1, tennis: 1, us: 0 }); expect(JSON.parse(saved).items).toHaveLength(2);
  });
  it("różnica poniżej 5 pp nie jest pokazywana, w obie strony", async () => {
    const m = (p_a: number) => tennisDifferences([{ ...t, model: { p_a }, market: { ...t.market, p_a: 0.55 } }], NOW).length;
    expect([0.592, 0.508, 0.61, 0.49].map(m)).toEqual([0, 0, 1, 1]);
    const item = { event_start: at, diff_pp: 4.9 }, file = JSON.stringify({ generated_at: new Date(NOW).toISOString(), min_diff_pp: 3, items: [item, { ...item, diff_pp: -4.9 }, { ...item, diff_pp: -5 }] });
    expect((await readDifferences({ get: async () => ({ text: async () => file }) }, NOW)).items.map((i) => i.diff_pp)).toEqual([-5]);
  });
  it("zapis i odczyt; stary plik nie jest pokazywany", async () => {
    const files = new Map<string, string>(); const bucket = { get: async (k: string) => files.has(k) ? { text: async () => files.get(k)! } : null, put: async (k: string, v: string) => { files.set(k, v); } };
    const sql = async (s: TemplateStringsArray) => s.join("").includes("max(predicted_at)") ? [{ football: at, tennis: null }] : s.join("").includes("us_predictions") ? [hou("sts", 1.07, 8)] : s.join("").includes("football_predictions") ? [game("sts", { home: 2.2, draw: 3.5, away: 3.4 })] : [t];
    expect((await readDifferences(bucket, NOW)).items).toEqual([]);
    expect(await refreshDifferences(sql, bucket, new Date(NOW))).toMatchObject({ football: 1, tennis: 1, us: 1 });
    expect([...files.keys()]).toEqual([DIFFERENCES_KEY]);
    expect((await readDifferences(bucket, NOW)).items).toHaveLength(3);
    expect((await readDifferences(bucket, NOW + 13 * 3600e3)).items).toEqual([]);
  });
});
