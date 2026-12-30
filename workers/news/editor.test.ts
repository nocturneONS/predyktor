import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class { env: any; constructor(_c?: any, env?: any) { this.env = env; } }, DurableObject: class { ctx: any; env: any; constructor(ctx: any, env: any) { this.ctx = ctx; this.env = env; } } }));
import { checkBody, examples, judgeBody, line, outputText, parseChecked, parseVerdicts, usageOf, type Decision, type Item } from "./editor";

const item = (o: Partial<Item> = {}): Item => ({ title: "Curry out for two weeks", title_pl: "Curry nie zagra przez dwa tygodnie", lead: "Knee injury", sport: "nba", topic: "injury", trust: "confirmed", sources: ["ESPN", "RealGM"], weight: 3, soon: null, hours: 1.4, ...o });
const st = (db: DatabaseSync, q: string, a: any[] = []): any => ({ bind: (...x: any[]) => st(db, q, x), all: async () => ({ results: db.prepare(q).all(...a) }), first: async () => db.prepare(q).get(...a) ?? null, run: async () => ({ meta: { changes: Number(db.prepare(q).run(...a).changes) } }) });
const reply = (o: unknown, usage = { input_tokens: 2000, input_tokens_details: { cached_tokens: 1000 }, output_tokens: 100 }) => new Response(JSON.stringify({ status: "completed", output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: JSON.stringify(o) }] }], usage }), { status: 200 });
afterEach(() => vi.unstubAllGlobals());

describe("redaktor GPT: pytanie i odpowiedź", () => {
  it("decyzje redakcji są przykładami, po równo z obu stron", () => {
    const d = (i: number, verdict: "publish" | "reject"): Decision => ({ ...item({ title: verdict + i }), verdict, reason: verdict === "reject" ? "minor" : null });
    const all = [...Array.from({ length: 100 }, (_, i) => d(i, "reject")), ...Array.from({ length: 10 }, (_, i) => d(i, "publish"))], ex = examples(all, 40);
    expect([ex.length, ex.filter((x) => x.verdict === "publish").length]).toEqual([40, 10]); expect(examples(all.slice(0, 100), 40)).toHaveLength(40);
    const b = judgeBody([item(), item({ title: "Zażółć" })], all); expect(b.instructions).toContain("REJECT(minor)"); expect(b.instructions.indexOf("Past decisions")).toBeGreaterThan(500); expect(b.input.split("\n")).toHaveLength(2); expect(b.store).toBe(false); expect(b.text.format.strict).toBe(true);
    expect(JSON.parse(line(item({ lead: "x".repeat(900) }))).lead).toHaveLength(200);
  });
  it("odrzuca numery spoza listy, powtórki i nieznane werdykty", () => {
    const v = parseVerdicts(JSON.stringify({ list: [{ i: 0, d: "publish", r: "none", p: 140, w: "gwiazda" }, { i: 0, d: "reject", r: "old", p: 1, w: "" }, { i: 5, d: "publish", r: "none", p: 1, w: "" }, { i: 1, d: "reject", r: "zmyślony", p: 70, w: "x" }] }), 2);
    expect([...v]).toEqual([[0, { verdict: "publish", reason: null, sure: 100, why: "gwiazda" }], [1, { verdict: "reject", reason: "other", sure: 70, why: "x" }]]); expect(parseVerdicts("nie json", 2).size).toBe(0);
  });
  it("sprawdzony tekst: bez nowych liczb i bez urwanej treści", () => {
    const d = { title: "Curry nie zagra", lead: "Lider Warriors odpoczywa.", body_md: "Stephen Curry nie zagra przez 2 tygodnie z powodu urazu kolana. Klub potwierdził tę informację we wtorek po treningu." };
    const ok = (x: object) => parseChecked(JSON.stringify({ ...d, problems: [], ...x }), d, "Curry out 2 weeks");
    expect(ok({ problems: ["Poprawiono odmianę."] })).toMatchObject({ title: d.title, problems: ["Poprawiono odmianę."] }); expect(ok({ body_md: d.body_md + " Opuści 7 meczów." })).toBeNull(); expect(ok({ body_md: "Curry." })).toBeNull(); expect(parseChecked("{", d, "")).toBeNull();
    expect(JSON.parse(checkBody(d, [{ source: "ESPN", title: "t", unconfirmed: true }]).input).sources[0].unconfirmed).toBe(true);
  });
  it("koszt liczy tańszy powtórzony początek", () => {
    expect(usageOf({ usage: { input_tokens: 1_000_000, input_tokens_details: { cached_tokens: 500_000 }, output_tokens: 100_000 } }).usd).toBeCloseTo(0.05 + 0.005 + 0.05); expect(outputText({ status: "incomplete", output: [] })).toBeNull();
  });
});

describe("zapis decyzji i ocena na sucho", () => {
  const setup = async (key?: string) => {
    vi.resetModules(); const { NewsRpc, judge } = await import("./index"); // kolumny są dopisywane raz na uruchomienie modułu
    const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/news/schema.sql", "utf8")); const id = (n: number) => String(n).padStart(24, "0"), at = new Date(Date.now() - 3600e3).toISOString();
    const env: any = { OPENAI_API_KEY: key, DB: { prepare: (q: string) => st(db, q), batch: async (l: any[]) => { const o = []; for (const x of l) o.push(await x.run()); return o; } } }, rpc = new (NewsRpc as any)(null, env); rpc.env = env;
    for (let i = 1; i <= 6; i++) db.prepare("INSERT INTO news_items (id, source_id, source_name, url, title, description, published_at, fetched_at, status, suggested_type, sport) VALUES (?, 's', 'ESPN', ?, ?, 'x', ?, ?, 'pending', 'injury', 'nba')").run(id(i), "https://x.com/" + i, "Headline " + i, at, Date.now() - 1000 * i);
    return { db, env, rpc, id, judge };
  };
  it("bez klucza: decyzje się zapisują, GPT nikt nie pyta", async () => {
    const { db, env, rpc, id, judge } = await setup(), net = vi.fn(); vi.stubGlobal("fetch", net); const q = await rpc.listQueue("pending", 50); expect(q.items).toHaveLength(6); expect(q.editor).toMatchObject({ on: false, decisions: 0 }); expect(await judge(env)).toEqual({ judged: 0 });
    expect((await rpc.review(id(1), { decision: "reject", reason: "minor" }, "u")).editor).toMatchObject({ decisions: 1, publish: 0 }); expect((await rpc.review(id(2), { decision: "choose" }, "u")).chosen).toBe(true);
    const items = (await rpc.listQueue("pending", 50)).items; expect([items.length, items[0].title, items[0].chosen]).toEqual([5, "Headline 2", true]);
    expect(db.prepare("SELECT verdict, reason FROM news_decisions ORDER BY item_id").all().map((r: any) => ({ ...r }))).toEqual([{ verdict: "reject", reason: "minor" }, { verdict: "publish", reason: null }]);
    expect((await rpc.review(id(2), { decision: "unchoose" }, "u")).editor.decisions).toBe(1); expect((await rpc.review(id(3), { decision: "reject", reason: "<b>" }, "u")).ok).toBe(true); expect((db.prepare("SELECT reason FROM news_decisions WHERE item_id = ?").get(id(3)) as any).reason).toBeNull(); expect(net).not.toHaveBeenCalled();
    expect((await rpc.checkText({ title: "t", lead: "", body_md: "x" }, [{ source: "a", title: "b" }])).error).toBe("off");
  });
  it("napisany news to decyzja „publikuj”, a szkic schowany bez publikacji przestaje nią być", async () => {
    const { db, rpc, id } = await setup(); await rpc.listQueue("pending", 50); const p = await rpc.savePost(null, { title: "Tytuł newsa", slug: "tytul", body_md: "Treść", source_items: [{ id: id(4), source: "ESPN", url: "https://x.com/4", title: "Headline 4" }] }, "u");
    expect(p.ok).toBe(true); const n = () => (db.prepare("SELECT COUNT(*) AS n FROM news_decisions WHERE verdict = 'publish'").get() as any).n; expect(n()).toBe(1); await rpc.archivePost(p.post.id, true); expect(n()).toBe(0);
  });
  it("z kluczem: ocena zapisuje się przy propozycjach, panel widzi ją dopiero po decyzji, a koszt ma miesięczny limit", async () => {
    const { db, env, rpc, id, judge } = await setup("k"); await rpc.listQueue("pending", 50); let asked: any = null;
    vi.stubGlobal("fetch", async (_u: string, o: any) => { asked = JSON.parse(o.body); return reply({ list: asked.input.split("\n").map((_: string, i: number) => ({ i, d: i ? "reject" : "publish", r: i ? "minor" : "none", p: 80, w: "powód" })) }); });
    expect(await judge(env)).toEqual({ judged: 6 }); expect(await judge(env)).toEqual({ judged: 0 }); const q = await rpc.listQueue("pending", 50); expect(JSON.stringify(q.items)).not.toContain("powód"); expect(q.editor.usd).toBeGreaterThan(0);
    const r = await rpc.review(id(6), { decision: "reject", reason: "old" }, "u"); expect(r.ai.verdict).toBe("publish"); expect((await rpc.review(id(5), { decision: "reject", reason: "minor" }, "u")).editor).toMatchObject({ judged: 2, agree: 1, ai_publish: 1, both: 0 });
    db.exec("UPDATE news_items SET ai = NULL; UPDATE news_editor_usage SET usd = 5"); expect((await judge(env, Date.now() + 20 * 60e3)).error).toBe("gpt:month_limit");
    db.exec("UPDATE news_editor_usage SET usd = 0"); vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { code: "invalid_api_key" } }), { status: 401 })); expect((await judge(env, Date.now() + 20 * 60e3)).error).toBe("gpt:401:invalid_api_key");
  });
});
