import { describe, expect, it } from "vitest";
import { modelPct, needsOpinion, runTipEditor, tipEditorStats } from "./tip-editor";
import { handleRules } from "./rule-runner";
const now = Date.parse("2026-12-30T10:00:00Z"), id = "33333333-3333-4333-8333-333333333333";
const p = (x: Record<string, any> = {}) => ({ id, sport: "football", rules: ["Piłka 1"], league: "E0", home: "Hull City", away: "Leeds United", match_key: "E0|Hull|Leeds|2027-01-01", start_at: "2027-01-01T15:00:00Z", market_key: "FOOTBALL_1X2", selection_key: "home", line: null, label: "Hull City wygra", odds: 3.4, evidence: [{ rule: "Piłka 1", open: 4, current: 3.4, drop_pct: 15, books: ["sts", "betclic", "superbet"] }], news: null, ai: null, ai_at: null, ...x });
function fake(answers: Array<[RegExp, any[]]>) { const log: { text: string; values: unknown[] }[] = []; const sql: any = async (s: TemplateStringsArray, ...values: unknown[]) => { const text = s.join("?"); log.push({ text, values }); return answers.find(([re]) => re.test(text))?.[1] ?? []; }; return { sql, log }; }
const news = [{ title: "Leeds bez kapitana", url: "https://x/1" }];
describe("opinie GPT przy propozycjach typów", () => {
  it("szansa modelu dla tego samego zakładu", () => {
    const f = [{ home_team: "Hull", away_team: "Leeds", p_home: 0.3159, p_away: 0.42, p_over25: 0.5, p_under25: 0.5 }];
    expect(modelPct(p(), f, [])).toBe(31.6); expect(modelPct(p({ market_key: "FOOTBALL_TOTAL_GOALS", line: 3.5 }), f, [])).toBeNull();
    const us = [{ sport: "nhl", home: "TBL", away: "NSH", start_at: "2026-12-30T00:00:00Z", p_home: 0.6 }];
    expect(modelPct(p({ sport: "nhl", match_key: "TBL|NSH|2026-12-29", market_key: "NHL_WINNER", selection_key: "away", start_at: "2026-12-30T00:30:00Z" }), [], us)).toBe(40);
  });
  it("pyta o nowe, a drugi raz tylko z powodu: nowy news albo ruch kursu", () => {
    expect(needsOpinion(p(), [], now)).toBe(true); expect(needsOpinion(p({ start_at: "2027-01-03T15:00:00Z" }), [], now)).toBe(false);
    const old = p({ odds: 2, ai: { seen: ["https://x/1"], odds: 2, asked: 1 }, ai_at: new Date(now - 8 * 3600e3).toISOString() }), more = [...news, { url: "https://x/2" }];
    expect(needsOpinion(old, news, now)).toBe(false); expect(needsOpinion(old, more, now)).toBe(true); expect(needsOpinion({ ...old, odds: 1.85 }, news, now)).toBe(true); expect(needsOpinion({ ...old, odds: 1.95 }, news, now)).toBe(false);
    expect(needsOpinion({ ...old, ai_at: new Date(now - 3600e3).toISOString() }, more, now)).toBe(false); expect(needsOpinion({ ...old, ai: { ...(old as any).ai, asked: 4 } }, more, now)).toBe(false);
  });
  it("zapisuje newsy i opinię; bez klucza zostają same newsy", async () => {
    const a = fake([[/status = 'pending' AND start_at/, [p()]]]), asked: any[] = [];
    const gpt = { tipNews: async () => ({ [id]: news }), judgeTips: async (t: any[], d: any[]) => { asked.push(t, d); return { verdicts: { [id]: { verdict: "publish", reason: null, sure: 70, why: "Leeds bez kapitana." } } }; } };
    expect(await runTipEditor(a.sql, gpt, now)).toEqual({ pending: 1, judged: 1 });
    expect(asked[0][0]).toMatchObject({ news, signals: [{ rule: "Piłka 1", books: 3, drop_pct: 15 }], same_match: [] });
    const save = JSON.parse(a.log.at(-1)!.values[0] as string)[0]; expect(save).toMatchObject({ news, ai: { verdict: "publish", seen: ["https://x/1"] } }); expect(a.log.at(-1)!.text).toContain("p.status = 'pending'");
    const b = fake([[/status = 'pending' AND start_at/, [p()]]]);
    expect(await runTipEditor(b.sql, { ...gpt, judgeTips: async () => ({ verdicts: {} }) }, now)).toEqual({ pending: 1, judged: 0 }); expect(JSON.parse(b.log.at(-1)!.values[0] as string)[0]).toMatchObject({ news, ai: null });
    expect(await runTipEditor(b.sql, undefined, now)).toEqual({ pending: 0, judged: 0 });
  });
  it("wiele propozycji: porcje po 12, a błąd jednej porcji nie zabiera opinii z pozostałych", async () => {
    const many = Array.from({ length: 30 }, (_, i) => p({ id: "3".repeat(8) + "-3333-4333-8333-" + String(i).padStart(12, "0"), start_at: "2026-12-31T15:00:00Z" })), a = fake([[/status = 'pending' AND start_at/, many]]), sizes: number[] = [];
    const r = await runTipEditor(a.sql, { tipNews: async () => ({}), judgeTips: async (t: any[]) => { sizes.push(t.length); if (sizes.length === 2) throw new TypeError("x"); return { verdicts: Object.fromEntries(t.map((x) => [x.id, { verdict: "publish" }])) }; } }, now);
    expect(sizes).toEqual([12, 12, 6]); expect(r).toEqual({ pending: 30, judged: 18, error: "TypeError" });
  });
  it("odrzucenie z powodem oddaje opinię, lista pokazuje ją przed decyzją", async () => {
    const d = (body: any) => ({ json: (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s }), error: (s: number, code: string) => new Response(JSON.stringify({ code }), { status: s }), readJson: async () => body, userId: id }), url = new URL("https://x/admin/rules/" + id + "/reject"), post = new Request(url, { method: "POST" });
    const a = fake([[/status = 'rejected'/, [{ id, status: "rejected", ai: { verdict: "reject" } }]]]);
    expect(await (await handleRules(post, url, a.sql, d({ reason: "injury" })))!.json()).toMatchObject({ proposal: { ai: { verdict: "reject" } } }); expect(a.log[0]!.values).toContain("injury");
    const late = fake([[/SET review_reason/, [{ id, status: "rejected", ai: null }]]]); expect((await handleRules(post, url, late.sql, d({ reason: "weak" })))!.status).toBe(200); expect(late.log[1]!.text).toContain("review_reason IS NULL AND reviewed_by"); expect((await handleRules(post, url, fake([]).sql, d({})))!.status).toBe(409);
    expect((await handleRules(post, url, a.sql, d({ reason: "toString" })))!.status).toBe(400);
    const list = new URL("https://x/admin/rules"), b = fake([]); await handleRules(new Request(list), list, b.sql, d(null)); expect(b.log[0]!.text).not.toContain("THEN NULL ELSE ai");
    expect(await tipEditorStats(b.sql, { editorStatus: async () => { throw new Error("x"); } })).toMatchObject({ on: false, decided: 0 });
  });
});
