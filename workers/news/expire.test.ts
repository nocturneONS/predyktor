import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
import { expireSuggestions, purgeOldNews } from "./index";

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
