import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class { env: any; constructor(_c?: any, env?: any) { this.env = env; } }, DurableObject: class { ctx: any; env: any; constructor(ctx: any, env: any) { this.ctx = ctx; this.env = env; } } }));

const st = (db: DatabaseSync, q: string, a: any[] = []): any => ({ bind: (...x: any[]) => st(db, q, x), all: async () => ({ results: db.prepare(q).all(...a) }), first: async () => db.prepare(q).get(...a) ?? null, run: async () => ({ meta: { changes: Number(db.prepare(q).run(...a).changes) } }) });
afterEach(() => vi.unstubAllGlobals());

describe("zapis decyzji redakcji przy newsach", () => {
  const setup = async () => {
    vi.resetModules(); const { NewsRpc } = await import("./index"); // kolumny są dopisywane raz na uruchomienie modułu
    const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/news/schema.sql", "utf8")); const id = (n: number) => String(n).padStart(24, "0"), at = new Date(Date.now() - 3600e3).toISOString();
    const env: any = { GEMINI_API_KEY: "k", DB: { prepare: (q: string) => st(db, q), batch: async (l: any[]) => { const o = []; for (const x of l) o.push(await x.run()); return o; } } }, rpc = new (NewsRpc as any)(null, env); rpc.env = env;
    for (let i = 1; i <= 6; i++) db.prepare("INSERT INTO news_items (id, source_id, source_name, url, title, description, published_at, fetched_at, status, suggested_type, sport) VALUES (?, 's', 'ESPN', ?, ?, 'x', ?, ?, 'pending', 'injury', 'nba')").run(id(i), "https://x.com/" + i, "Headline " + i, at, Date.now() - 1000 * i);
    return { db, rpc, id };
  };
  it("decyzje się zapisują, a przy newsach nikt nie pyta AI, nawet z kluczem", async () => {
    const { db, rpc, id } = await setup(), net = vi.fn(); vi.stubGlobal("fetch", net); const q = await rpc.listQueue("pending", 50); expect(q.items).toHaveLength(6);
    expect((await rpc.review(id(1), { decision: "reject", reason: "minor" }, "u")).ok).toBe(true); expect((await rpc.review(id(2), { decision: "choose" }, "u")).chosen).toBe(true);
    const items = (await rpc.listQueue("pending", 50)).items; expect([items.length, items[0].title, items[0].chosen]).toEqual([5, "Headline 2", true]);
    expect(db.prepare("SELECT verdict, reason FROM news_decisions ORDER BY item_id").all().map((r: any) => ({ ...r }))).toEqual([{ verdict: "reject", reason: "minor" }, { verdict: "publish", reason: null }]);
    expect((await rpc.review(id(2), { decision: "unchoose" }, "u")).chosen).toBe(false); expect((db.prepare("SELECT COUNT(*) AS n FROM news_decisions").get() as any).n).toBe(1); expect((await rpc.review(id(3), { decision: "reject", reason: "<b>" }, "u")).ok).toBe(true); expect((db.prepare("SELECT reason FROM news_decisions WHERE item_id = ?").get(id(3)) as any).reason).toBeNull(); expect(net).not.toHaveBeenCalled();
  });
  it("napisany news to decyzja „publikuj”, a szkic schowany bez publikacji przestaje nią być", async () => {
    const { db, rpc, id } = await setup(); await rpc.listQueue("pending", 50); const p = await rpc.savePost(null, { title: "Tytuł newsa", slug: "tytul", body_md: "Treść", source_items: [{ id: id(4), source: "ESPN", url: "https://x.com/4", title: "Headline 4" }] }, "u");
    expect(p.ok).toBe(true); const n = () => (db.prepare("SELECT COUNT(*) AS n FROM news_decisions WHERE verdict = 'publish'").get() as any).n; expect(n()).toBe(1); await rpc.archivePost(p.post.id, true); expect(n()).toBe(0);
  });
  it("opinia o typach: miesięczny limit kosztu i zapis zużycia", async () => {
    const { db, rpc } = await setup(), tip = { id: "a", sport: "nba", home: "Utah Jazz", away: "Miami Heat", league: "NBA", label: "Utah Jazz wygra", start_at: "2027-01-02T00:00:00Z", odds: 2, hours_to_start: 20, signals: [], model_pct: null, same_match: [] };
    vi.stubGlobal("fetch", async () => Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ list: [{ i: 0, d: "check", r: "news", p: 60, w: "Sprawdź skład." }] }) }] } }], usageMetadata: { promptTokenCount: 4000, candidatesTokenCount: 100, thoughtsTokenCount: 400 } }));
    expect((await rpc.judgeTips([tip], [])).verdicts.a).toMatchObject({ verdict: "check", model: "Gemini 3.8 Flash" }); const s = await rpc.editorStatus(); expect(s).toMatchObject({ on: true, usd_cap: 10 }); expect(s.usd).toBeGreaterThan(0);
    db.exec("UPDATE news_editor_usage SET usd = 10"); expect((await rpc.judgeTips([tip], [])).error).toBe("month_limit");
  });
});
