import { describe, expect, it } from "vitest";
import { buildTennisOffers, handleRules, isRuleRoute, runDropRules, type TennisRow } from "./rule-runner";
import { evaluateOffer } from "../shared/drop-rules";

const ev = "11111111-1111-4111-8111-111111111111", start = new Date(Date.now() + 86400e3).toISOString();
const row = (provider: string, market: string, selection: string, odds: number, open: number, x: Partial<TennisRow> = {}): TennisRow => ({ event_id: ev, start_at: start, league: "Hopman", player_a: "Jan Nowak", player_b: "Adam Lis", player_a_id: "a", provider, market, line: null, selection, value: null, subject: null, odds, open, ...x });
const three = ["sts", "betclic", "superbet"];
const rows = three.flatMap((p) => [row(p, "TENNIS_MATCH_WINNER", "PARTICIPANT_A", 1.98, 2.1), row(p, "TENNIS_MATCH_WINNER", "PARTICIPANT_B", 1.8, 1.7),
  row(p, "TENNIS_MATCH_SET_HANDICAP", "PLAYER_SET_HANDICAP", 1.35, 1.4, { subject: "a", line: 1.5 }), row(p, "TENNIS_MATCH_SET_HANDICAP", "PLAYER_SET_HANDICAP", 3, 2.9, { subject: "b", line: -1.5 }),
  row(p, "TENNIS_MATCH_SET_SCORE", "EXACT_SCORE", 3.1, 3.1, { value: "2-0" })]);

/** Fałszywa baza: zapamiętuje zapytania, odpowiada według fragmentu treści. */
function fakeSql(answers: Array<[RegExp, any[]]>) {
  const log: Array<{ text: string; values: unknown[] }> = [];
  const sql = async (s: TemplateStringsArray, ...values: unknown[]) => { const text = s.join("?"); log.push({ text, values }); return answers.find(([re]) => re.test(text))?.[1] ?? []; };
  return { sql: sql as any, log };
}
const deps = (body: any) => ({ json: (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s }), error: (s: number, code: string) => new Response(JSON.stringify({ code }), { status: s }), readJson: async () => body, userId: "22222222-2222-4222-8222-222222222222" });
const id = "33333333-3333-4333-8333-333333333333", post = (path: string, body: any, sql: any) => handleRules(new Request("https://x" + path, { method: "POST" }), new URL("https://x" + path), sql, deps(body));

describe("poczekalnia reguł", () => {
  it("rynki tenisowe: strony, linie i nazwy zakładów", () => {
    const [o] = buildTennisOffers(rows);
    expect(o!.markets.map((m) => [m.market_key, m.line, m.selections.map((s) => s.label)])).toEqual([
      ["TENNIS_MATCH_WINNER", null, ["Jan Nowak wygra", "Adam Lis wygra"]], ["TENNIS_MATCH_SET_HANDICAP", 1.5, ["Jan Nowak +1,5 seta", "Adam Lis −1,5 seta"]], ["TENNIS_MATCH_SET_SCORE", null, ["Dokładny wynik 2:0 (Jan Nowak – Adam Lis)"]]]);
    expect(evaluateOffer(o!).map((p) => p.bet_key)).toEqual([`tennis:${ev}:TENNIS_MATCH_SET_HANDICAP:player_a:1.5`]);
  });
  it("przebieg zapisuje propozycje, a mecz bez odczytu niczego nie wygasza", async () => {
    const { sql, log } = fakeSql([[/FROM public\.tennis_events/, rows], [/INSERT INTO app_private\.rule_proposals/, [{ inserted: true }]]]);
    expect(await runDropRules(sql)).toMatchObject({ ok: true, matches: 1, proposals: 1, created: 1, by_rule: { "Tenis 2": 1 } });
    const expire = log.filter((q) => /status = 'expired', last_seen_at/.test(q.text));
    expect(expire).toHaveLength(5); expect(JSON.stringify(expire[0]!.values)).toContain(ev); expect(expire[1]!.values).toContain("[]");
    expect(log.some((q) => /published_tips/.test(q.text) && /INSERT/.test(q.text))).toBe(false);
  });
  it("zatwierdzenie publikuje z aktualnym kursem; gdy warunki minęły, typ nie powstaje", async () => {
    const pending = [{ bet_key: `tennis:${ev}:TENNIS_MATCH_SET_HANDICAP:player_a:1.5`, sport: "tennis", start_at: start }];
    const a = fakeSql([[/SELECT bet_key, sport/, pending], [/FROM public\.tennis_events/, rows], [/INSERT INTO public\.published_tips/, [{ id: "t1", status: "published" }]]]);
    const r = await post(`/admin/rules/${id}/approve`, { access_tier: "free" }, a.sql);
    expect(r!.status).toBe(201); expect(await r!.json()).toMatchObject({ tip: { id: "t1" }, label: "Jan Nowak +1,5 seta", odds: 1.35 });
    const snap = JSON.parse(a.log.find((q) => /INSERT INTO public\.published_tips/.test(q.text))!.values.find((v) => String(v).startsWith("{\"odds\"")) as string);
    expect(snap).toMatchObject({ odds: 1.35, source: "drop_rules", canonical_market_id: "TENNIS_MATCH_SET_HANDICAP" }); expect(snap.books).toHaveLength(3);
    expect(a.log.at(-1)!.text).toContain("status = 'approved'");
    const gone = fakeSql([[/SELECT bet_key, sport/, pending], [/FROM public\.tennis_events/, rows.map((x) => ({ ...x, odds: x.open }))]]);
    const g = await post(`/admin/rules/${id}/approve`, { access_tier: "free" }, gone.sql);
    expect(g!.status).toBe(409); expect(await g!.json()).toEqual({ code: "conditions_not_met" }); expect(gone.log.some((q) => /INSERT/.test(q.text))).toBe(false);
  });
  it("odrzucenie bez powodu działa, a trasa i dane są sprawdzane", async () => {
    const a = fakeSql([[/status = 'rejected'/, [{ id, status: "rejected" }]]]);
    expect((await post(`/admin/rules/${id}/reject`, {}, a.sql))!.status).toBe(200);
    expect((await post(`/admin/rules/${id}/approve`, { access_tier: "vip" }, a.sql))!.status).toBe(400);
    expect((await post(`/admin/rules/${id}/approve`, { access_tier: "free" }, a.sql))!.status).toBe(409);
    expect([isRuleRoute("/admin/rules"), isRuleRoute(`/admin/rules/${id}/approve`), isRuleRoute("/admin/rules/x/approve"), isRuleRoute("/rules")]).toEqual([true, true, false, false]);
  });
});
