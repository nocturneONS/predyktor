import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
import { expireSuggestions, newsFeed, NewsRpc } from "./index";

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

const st = (db: DatabaseSync, q: string, a: any[] = []): any => ({ bind: (...b: any[]) => st(db, q, b), all: async () => ({ results: db.prepare(q).all(...a) }), first: async () => db.prepare(q).get(...a) ?? null, run: async () => ({ meta: { changes: Number(db.prepare(q).run(...a).changes) } }) });
function setup(posts: number, step = 3600e3) {
  const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/news/schema.sql", "utf8")); const now = Date.now();
  for (let i = 0; i < posts; i++) db.prepare("INSERT INTO news_posts (id, slug, title, body_md, status, publish_at, published_at, created_at, updated_at) VALUES (?, ?, 't', ?, 'published', ?, ?, ?, ?)").run("p" + i, "wpis-" + i, "slowo ".repeat(500), now - i * step, now - i * step, now, now);
  const rpc = new (NewsRpc as any)(); rpc.env = { DB: { prepare: (q: string) => st(db, q), batch: async (l: any[]) => { for (const x of l) await x.run(); } } }; return { db, rpc };
}
const ids = (l: any[]) => l.map((i) => i.id);

it("archiwum: starsze porcjami do końca, także sprzed miesięcy i przy tej samej godzinie, bez powtórek", async () => {
  for (const step of [2 * 86400e3, 0]) {
    const { db, rpc } = setup(400, step); for (let i = 0; i < 7; i++) await rpc.countRead("wpis-" + (300 + i)); await rpc.countRead("wpis-306");
    const first = await rpc.feed(8), skip = ids([...first.hero, ...first.trending]), all = [...skip, ...ids(first.latest)];
    expect(first.trending[0].id).toBe("p306"); expect(first.trending).toHaveLength(5); expect(JSON.stringify(first)).not.toContain("slowo"); expect(first.hero[0].read_min).toBe(3);
    if (step) expect(ids([...first.hero, ...first.latest])).toEqual(Array.from({ length: 11 }, (_, i) => "p" + i));
    for (let next = first.next, n = 0; next; n++) { expect(n).toBeLessThan(60); const d = await rpc.feed(8, next, skip); expect(d.hero).toEqual([]); all.push(...ids(d.latest)); next = d.next; }
    expect(all).toHaveLength(400); expect(new Set(all).size).toBe(400); expect((await rpc.slugs()).posts).toHaveLength(400);
    // Usunięcie ostatniego pokazanego newsa nie zatrzymuje listy.
    if (step) { db.exec("DELETE FROM news_posts WHERE id = 'p10'"); expect(ids((await rpc.feed(3, first.next, skip)).latest)).toEqual(["p11", "p12", "p13"]); }
  }
});

it("mało newsów: puste sekcje zostają puste, szkic nie liczy odczytów", async () => {
  const { db, rpc } = setup(2); db.exec("UPDATE news_posts SET status = 'draft' WHERE id = 'p1'");
  expect((await rpc.countRead("wpis-1")).ok).toBe(false); expect((await rpc.countRead("brak")).ok).toBe(false); await rpc.countRead("wpis-0"); expect((await rpc.countRead("wpis-0")).ok).toBe(true);
  expect(db.prepare("SELECT post_id, n FROM news_reads").all().map((r: any) => r.post_id + ":" + r.n)).toEqual(["p0:2"]);
  const f = await rpc.feed(8); expect([ids(f.hero), f.trending, f.latest, f.next]).toEqual([["p0"], [], [], null]); expect(newsFeed([], [], 8, null, []).next).toBeNull();
  expect(ids((await rpc.published(30)).items)).toEqual(["p0"]);
});

it("archiwum: news znika z list, adres i mapa strony zostają; schowany szkic nie jest publiczny; przywrócenie oddaje poprzedni stan", async () => {
  const { db, rpc } = setup(3), id = "p0"; db.exec("UPDATE news_posts SET status = 'draft', publish_at = NULL, published_at = NULL WHERE id = 'p2'");
  const date = (await rpc.getPost(id)).post.publish_at; expect((await rpc.getPost(id)).post.category).toBe("tennis");
  expect((await rpc.archivePost(id, true)).post.status).toBe("archived"); expect((await rpc.archivePost("p2", true)).post.status).toBe("archived");
  expect(ids((await rpc.feed(8)).hero)).toEqual(["p1"]); expect((await rpc.publicPost("wpis-0")).ok).toBe(true); expect((await rpc.publicPost("wpis-2")).ok).toBe(false);
  expect((await rpc.slugs()).posts.map((p: any) => p.slug).sort()).toEqual(["wpis-0", "wpis-1"]);
  expect((await rpc.savePost(id, { title: "Nowy tytuł" }, "u")).error).toBe("archived");
  expect((await rpc.archivePost(id, false)).post).toMatchObject({ status: "published", publish_at: date }); expect((await rpc.archivePost("p2", false)).post.status).toBe("draft");
});
