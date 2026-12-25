import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
import { expireSuggestions, newsFeed, NewsRpc, purgeOldNews } from "./index";

it("usuwa sugestie starsze niż 2 dni, zostawia świeże, opublikowane i ślad po odrzuconych", async () => {
  const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/news/schema.sql", "utf8"));
  const now = Date.parse("2026-12-23T12:00:00Z"), day = 86400e3;
  const add = (id: string, status: string, published: string | null, fetched: number) => db.prepare("INSERT INTO news_items (id, source_id, source_name, url, title, description, published_at, fetched_at, status, suggested_type, candidates) VALUES (?, 's', 's', ?, 't', 'd', ?, ?, ?, 'other', '[]')").run(id, id, published, fetched, status);
  add("fresh", "pending", "2026-12-21T13:00:00.000Z", now); add("old", "pending", "2026-12-21T11:00:00.000Z", now - day);
  add("undated-old", "pending", null, now - 3 * day); add("undated-new", "pending", null, now - day);
  add("pub", "published", "2026-11-01T00:00:00.000Z", now - 40 * day); add("rej", "rejected", "2026-12-18T00:00:00.000Z", now - 5 * day); add("rej-old", "rejected", null, now - 11 * day);
  const d1 = { prepare: (q: string) => ({ bind: (...a: any[]) => () => db.prepare(q).run(...a) }), batch: async (l: any[]) => l.forEach((f) => f()) };
  await expireSuggestions(d1 as any, now);
  expect((db.prepare("SELECT id, status FROM news_items ORDER BY id").all() as any[]).map((r) => r.id + ":" + r.status)).toEqual(["fresh:pending", "pub:published", "rej:rejected", "undated-new:pending", "undated-old:expired"]);
});

it("po 14 dniach usuwa opublikowany wpis z jego zdjęciami, zostawia nowsze, szkice i cudze zdjęcia", async () => {
  const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/news/schema.sql", "utf8")); const now = Date.parse("2026-12-23T12:00:00Z"), day = 86400e3;
  const post = (slug: string, status: string, at: number | null, cover: string | null) => db.prepare("INSERT INTO news_posts (id, slug, title, status, publish_at, published_at, cover_key, created_at, updated_at) VALUES (?, ?, 't', ?, ?, ?, ?, 0, 0)").run(slug, slug, status, at, at, cover);
  post("old", "published", now - 15 * day, "news/covers/old-1700000000002.webp"); post("old-new", "published", now - 13 * day, "news/covers/old-new-1700000000003.webp"); post("draft", "draft", null, null); post("sched-old", "scheduled", now - 20 * day, null);
  const files = new Set(["news/covers/old-1700000000001.webp", "news/covers/old-1700000000002.webp", "news/covers/old-new-1700000000003.webp"]);
  const bucket = { list: async ({ prefix }: any) => ({ objects: [...files].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }), delete: async (k: string[]) => { k.forEach((x) => files.delete(x)); } };
  const d1 = { prepare: (q: string) => ({ bind: (...a: any[]) => ({ all: async () => ({ results: db.prepare(q).all(...a) }), run: async () => ({ meta: { changes: Number(db.prepare(q).run(...a).changes) } }) }) }) };
  expect(await purgeOldNews(d1 as any, bucket as any, now)).toEqual({ posts: 2, covers: 2, items: 0 });
  expect((db.prepare("SELECT slug FROM news_posts ORDER BY slug").all() as any[]).map((r) => r.slug)).toEqual(["draft", "old-new"]); expect([...files]).toEqual(["news/covers/old-new-1700000000003.webp"]);
});

it("strona główna: trzy najnowsze, potem najczęściej czytane, reszta porcjami bez powtórek", () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ id: "n" + i, reviewed_at: new Date(1_800_000_000_000 - i * 3600e3).toISOString() }));
  const reads = new Map([["n0", 99], ["n9", 5], ["n4", 7]]), first = newsFeed(items, reads, 6, null, []), ids = (l: any[]) => l.map((i) => i.id);
  expect(ids(first.hero)).toEqual(["n0", "n1", "n2"]); expect(ids(first.trending)).toEqual(["n4", "n9"]); expect(ids(first.latest)).toEqual(["n3", "n5", "n6", "n7", "n8", "n10"]);
  const skip = ids([...first.hero, ...first.trending]), second = newsFeed(items, new Map(), 6, first.next, skip), third = newsFeed(items, new Map(), 6, second.next, skip);
  expect(second.hero).toEqual([]); expect(third.next).toBeNull();
  const all = ids([...first.hero, ...first.trending, ...first.latest, ...second.latest, ...third.latest]);
  expect(all).toHaveLength(20); expect(new Set(all).size).toBe(20);
  // Ostatni pokazany news usunięto w międzyczasie: porcja zaczyna się od starszych.
  expect(ids(newsFeed(items.filter((i) => i.id !== "n10"), new Map(), 3, first.next, skip).latest)).toEqual(["n11", "n12", "n13"]);
});

it("liczy odczyty tylko widocznych wpisów i układa z nich sekcję", async () => {
  const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/news/schema.sql", "utf8")); const now = Date.now();
  if (!(db.prepare("PRAGMA table_info(news_items)").all() as any[]).some((c) => c.name === "sport")) db.exec("ALTER TABLE news_items ADD COLUMN sport TEXT");
  for (let i = 0; i < 6; i++) db.prepare("INSERT INTO news_posts (id, slug, title, body_md, status, publish_at, published_at, created_at, updated_at) VALUES (?, ?, 't', ?, ?, ?, ?, ?, ?)").run("p" + i, "wpis-" + i, "slowo ".repeat(500), i === 5 ? "draft" : "published", now - i * 1000, now - i * 1000, now, now);
  const st = (q: string, a: any[] = []) => ({ bind: (...b: any[]) => st(q, b), all: async () => ({ results: db.prepare(q).all(...a) }), run: async () => ({ meta: { changes: Number(db.prepare(q).run(...a).changes) } }) });
  const rpc = new (NewsRpc as any)(); rpc.env = { DB: { prepare: (q: string) => st(q), batch: async (l: any[]) => { for (const x of l) await x.run(); } } };
  expect((await rpc.countRead("wpis-4")).ok).toBe(true); await rpc.countRead("wpis-4"); expect((await rpc.countRead("wpis-5")).ok).toBe(false); expect((await rpc.countRead("brak")).ok).toBe(false);
  expect(db.prepare("SELECT post_id, n FROM news_reads").all().map((r: any) => r.post_id + ":" + r.n)).toEqual(["p4:2"]);
  const f = await rpc.feed(8); expect([f.hero.map((i: any) => i.id), f.trending.map((i: any) => i.id), f.latest.map((i: any) => i.id), f.next]).toEqual([["p0", "p1", "p2"], ["p4"], ["p3"], null]);
  expect(f.hero[0].read_min).toBe(3); expect(JSON.stringify(f)).not.toContain("slowo");
});
