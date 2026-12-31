import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {}, DurableObject: class { constructor(public ctx: any, public env: any) {} } }));
import { PEOPLE } from "./x";
import { expireSuggestions, NewsClock, newsFeed, NewsRpc } from "./index";
const top = (f: any) => [...f.topics.injury, ...f.topics.transfer, ...f.topics.coach];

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
  if (!(db.prepare("PRAGMA table_info(news_posts)").all() as any[]).some((c) => c.name === "topic")) db.exec("ALTER TABLE news_posts ADD COLUMN topic TEXT NOT NULL DEFAULT 'coach'");
  for (let i = 0; i < posts; i++) db.prepare("INSERT INTO news_posts (id, slug, title, body_md, status, publish_at, published_at, created_at, updated_at) VALUES (?, ?, 't', ?, 'published', ?, ?, ?, ?)").run("p" + i, "wpis-" + i, "slowo ".repeat(500), now - i * step, now - i * step, now, now);
  const rpc = new (NewsRpc as any)(); rpc.env = { DB: { prepare: (q: string) => st(db, q), batch: async (l: any[]) => { for (const x of l) await x.run(); } } }; return { db, rpc };
}
const ids = (l: any[]) => l.map((i) => i.id);

it("archiwum: starsze porcjami do końca, także sprzed miesięcy i przy tej samej godzinie, bez powtórek", async () => {
  for (const step of [2 * 86400e3, 0]) {
    const { db, rpc } = setup(400, step); for (let i = 0; i < 7; i++) await rpc.countRead("wpis-" + (300 + i)); await rpc.countRead("wpis-306");
    const first = await rpc.feed(8), skip = ids([...top(first), ...first.trending]), all = [...skip, ...ids(first.latest)];
    expect(first.trending[0].id).toBe("p306"); expect(first.trending).toHaveLength(5); expect(JSON.stringify(first)).not.toContain("slowo"); expect(first.topics.coach[0].read_min).toBe(3);
    if (step) expect(ids([...top(first), ...first.latest])).toEqual(Array.from({ length: 12 }, (_, i) => "p" + i));
    for (let next = first.next, n = 0; next; n++) { expect(n).toBeLessThan(60); const d = await rpc.feed(8, next, skip); expect(top(d)).toEqual([]); all.push(...ids(d.latest)); next = d.next; }
    expect(all).toHaveLength(400); expect(new Set(all).size).toBe(400); expect((await rpc.slugs()).posts).toHaveLength(400);
    // Usunięcie ostatniego pokazanego newsa nie zatrzymuje listy.
    if (step) { db.exec("DELETE FROM news_posts WHERE id = 'p11'"); expect(ids((await rpc.feed(3, first.next, skip)).latest)).toEqual(["p12", "p13", "p14"]); }
  }
});

it("mało newsów: puste sekcje zostają puste, szkic nie liczy odczytów", async () => {
  const { db, rpc } = setup(2); db.exec("UPDATE news_posts SET status = 'draft' WHERE id = 'p1'");
  expect((await rpc.countRead("wpis-1")).ok).toBe(false); expect((await rpc.countRead("brak")).ok).toBe(false); await rpc.countRead("wpis-0"); expect((await rpc.countRead("wpis-0")).ok).toBe(true);
  expect(db.prepare("SELECT post_id, n FROM news_reads").all().map((r: any) => r.post_id + ":" + r.n)).toEqual(["p0:2"]);
  const f = await rpc.feed(8); expect([ids(top(f)), f.trending, f.latest, f.next]).toEqual([["p0"], [], [], null]); expect(newsFeed([], [], 8, null, []).next).toBeNull();
  expect(ids((await rpc.published(30)).items)).toEqual(["p0"]);
});

it("archiwum: news znika z list, adres i mapa strony zostają; schowany szkic nie jest publiczny; przywrócenie oddaje poprzedni stan", async () => {
  const { db, rpc } = setup(3), id = "p0"; db.exec("UPDATE news_posts SET status = 'draft', publish_at = NULL, published_at = NULL WHERE id = 'p2'");
  const date = (await rpc.getPost(id)).post.publish_at; expect((await rpc.getPost(id)).post.category).toBe("tennis");
  expect((await rpc.archivePost(id, true)).post.status).toBe("archived"); expect((await rpc.archivePost("p2", true)).post.status).toBe("archived");
  expect(ids(top(await rpc.feed(8)))).toEqual(["p1"]); expect((await rpc.publicPost("wpis-0")).ok).toBe(true); expect((await rpc.publicPost("wpis-2")).ok).toBe(false);
  expect((await rpc.slugs()).posts.map((p: any) => p.slug).sort()).toEqual(["wpis-0", "wpis-1"]);
  expect((await rpc.savePost(id, { title: "Nowy tytuł" }, "u")).error).toBe("archived");
  expect((await rpc.archivePost(id, false)).post).toMatchObject({ status: "published", publish_at: date }); expect((await rpc.archivePost("p2", false)).post.status).toBe("draft");
});

it("działy, kategorie i sąsiedzi artykułu: bez powtórek, języki z gotowych tłumaczeń", async () => {
  const { db, rpc } = setup(40); db.exec("CREATE TABLE translations (kind TEXT, ref TEXT, lang TEXT, fields TEXT); INSERT INTO translations VALUES ('post','p0','en','{}'),('post','p0','de',NULL)");
  await rpc.feed(8); db.exec("UPDATE news_posts SET topic = 'injury' WHERE id IN ('p1','p30'); UPDATE news_posts SET topic = 'transfer' WHERE id = 'p39'; UPDATE news_posts SET category = 'football', tags = '[]' WHERE id IN ('p5','p6','p7'); UPDATE news_posts SET tags = '[\"Iga\"]' WHERE id IN ('p0','p35')");
  const f = await rpc.feed(8); expect([ids(f.topics.coach), ids(f.topics.injury), ids(f.topics.transfer)]).toEqual([["p0", "p2", "p3", "p4"], ["p1", "p30"], ["p39"]]); expect(ids(f.latest)).toEqual(["p5", "p6", "p7", "p8", "p9", "p10", "p11", "p12"]);
  expect(ids((await rpc.listPage("football", null, 1)).items)).toEqual(["p5", "p6", "p7"]); expect(ids((await rpc.listPage(null, "injury", 1)).items)).toEqual(["p1", "p30"]);
  const two = await rpc.listPage(null, null, 2); expect([two.items[0].id, two.items.length, two.pages, two.more]).toEqual(["p15", 12, 4, true]);
  const pages = await Promise.all([1, 2, 3, 4, 5].map((n) => rpc.listPage(null, null, n))); expect(pages.map((p) => p.items.length)).toEqual([15, 12, 12, 1, 0]); expect(new Set(pages.flatMap((p) => ids(p.items))).size).toBe(40); expect(pages[3].more).toBe(false);
  const home = await rpc.homePage(1); expect(ids(home.items)).toEqual(ids((await rpc.listPage(null, null, 1)).items).slice(0, 3)); expect(Object.keys(home.boxes)).toEqual(["injury", "transfer", "coach", "tennis", "football", "basketball", "hockey", "f1", "nfl", "esport"]); expect(ids(home.boxes.football!)).toEqual(["p5", "p6", "p7"]); expect(ids(home.boxes.injury!)).toEqual(["p1", "p30"]);
  const later = await Promise.all([2, 3, 4, 5, 6].map((n) => rpc.homePage(n))); expect(later.map((p) => p.items.length)).toEqual([12, 12, 12, 1, 0]); expect(home.pages).toBe(5); expect(new Set([...home.items, ...later.flatMap((p) => p.items)].map((i: any) => i.id)).size).toBe(40);
  db.exec("UPDATE news_posts SET topic = 'coach' WHERE id = 'p8'"); expect(ids((await rpc.listPage(null, "coach", 1)).items).slice(0, 2)).toEqual(["p0", "p2"]); db.exec("UPDATE news_posts SET topic = 'general' WHERE id = 'p2'"); expect((await rpc.getPost("p2")).post.topic).toBeNull(); expect((await rpc.listPage("zla", "zly", -5)).page).toBe(1);
  const near = await rpc.around((await rpc.publicPost("wpis-0")).post); expect(ids(near.latest)).toEqual(["p1", "p2", "p3", "p4", "p5"]); expect(ids(near.related)).toEqual(["p3", "p4", "p5", "p6"]); /* ta sama kategoria, także z „Najnowsze” */ expect(ids((await rpc.around((await rpc.publicPost("wpis-2")).post)).related)).toEqual(["p0", "p1", "p3", "p4"]); /* bez kategorii: ta sama dyscyplina */ expect(ids((await rpc.around((await rpc.publicPost("wpis-1")).post)).related)).toEqual(["p30"]);
  expect(await rpc.postLanguages("p0")).toEqual(["pl", "en"]); expect((await rpc.slugs()).posts[0]).toMatchObject({ slug: "wpis-0", langs: ["pl", "en"] }); expect((await rpc.getPost("p1")).post.topic).toBe("injury");
});

it("zegar sieci: czyta kanał, łączy tę samą wiadomość z dwóch źródeł, a odrzucona nie wraca", async () => {
  const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/news/schema.sql", "utf8")); const kv = new Map<string, any>(), at = (h: number) => new Date(Date.now() - h * 3600e3).toUTCString();
  const item = (n: string, title: string, h = 1) => `<item><title>${title}</title><link>https://news.test/${n}</link><pubDate>${at(h)}</pubDate><description>x</description></item>`, feeds: Record<string, string> = {}; let alarm: number | null = null, prompts = 0, broken = false;
  vi.stubGlobal("fetch", async (url: string) => { const xml = feeds[url]; return xml === undefined ? new Response("", { status: 403 }) : new Response("<rss>" + xml + "</rss>", { status: 200, headers: { etag: "e1" } }); });
  const ai = async (i: any) => { prompts++; if (broken) return { ok: false, error: "task_limit" }; const rows = i.user.split("\n").map((x: string) => JSON.parse(x)); return { ok: true, text: JSON.stringify(rows.map((r: any) => /Curry/.test(r.title) ? { i: r.i, k: "player", s: "nba", w: "Stephen Curry", t: "Warriors", c: "media", by: "", p: 3, pl: "Stephen Curry nie zagra z Utah" } : /Farke/.test(r.title) ? { i: r.i, k: "coach", s: "football", w: "Daniel Farke", t: "Leeds", c: "rumour", by: "", p: 2, pl: "Media: Daniel Farke może stracić pracę" } : { i: r.i, k: "none", s: "none", p: 0 })) }; };
  const env = { DB: { prepare: (q: string) => st(db, q), batch: async (l: any[]) => { const out = []; for (const x of l) out.push(await x.run()); return out; } }, AI: { generate: ai }, PUBLIC_SNAPSHOTS: { get: async (k: string) => k === "news/upcoming.json" ? { text: async () => JSON.stringify({ items: [{ sport: "nba", home: "Golden State Warriors", away: "Utah Jazz", start_at: new Date(Date.now() + 5 * 3600e3).toISOString() }] }) } : null } };
  const clock = new (NewsClock as any)({ storage: { get: async (k: string) => structuredClone(kv.get(k)), put: async (k: string, v: any) => { kv.set(k, structuredClone(v)); }, getAlarm: async () => alarm, setAlarm: async (t: number) => { alarm = t; } } }, env), rpc = new (NewsRpc as any)(); rpc.env = env;
  const espn = "https://basketball.realgm.com/rss/wiretap/0/0.xml", hoops = "https://www.hoopsrumors.com/feed", sky = "https://www.skysports.com/rss/11095", again = () => { for (const s of Object.values(kv.get("feeds") as any)) (s as any).next = 0; };
  feeds[espn] = item("1", "Curry out with knee injury"); feeds[hoops] = item("2", "Warriors star Stephen Curry to miss Utah game") + item("3", "Ten best dunks of this week"); feeds[sky] = item("4", "Farke fighting to save Leeds job");
  const r = await clock.pull(); expect(alarm).not.toBeNull(); expect([r.new, r.kept, r.merged]).toEqual([4, 2, 1]); expect(prompts).toBe(1); expect(r.errors.length).toBeGreaterThan(20);
  // Tytuł daje źródło, które odpowie pierwsze, a kanały czytamy naraz: jedno pisze „Curry”, drugie „Stephen Curry”.
  const q = (await rpc.listQueue("pending", 50)).items; expect(q.map((x: any) => [x.title_pl, x.trust, x.mentions.length, x.topic, x.soon?.away ?? null])).toEqual([[expect.stringMatching(/^(Stephen )?Curry nie zagra z Utah$/), "confirmed", 2, "injury", "Utah Jazz"], ["Media: Farke może stracić pracę", "unconfirmed", 1, "coach", null]]);
  expect((await rpc.itemsByIds([q[0].id])).items[0].mentions).toHaveLength(2);
  // Ten sam kanał bez zmian niczego nie dodaje; odrzucona wiadomość nie wraca z innego źródła.
  again(); expect((await clock.pull()).new).toBe(0); await rpc.review(q[0].id, { decision: "reject" }, "u"); feeds["https://basketball.realgm.com/rss/wiretap/0/0.xml"] = item("5", "Curry sidelined with sore knee"); again(); await clock.pull(); expect((await rpc.listQueue("pending", 50)).items).toHaveLength(1);
  // AI bez limitu na dziś: nagłówek czeka, a po 20 minutach działają dawne reguły.
  broken = true; feeds[espn] += item("6", "Lakers guard ruled out for a month with ankle sprain"); again(); await clock.pull(); expect((await rpc.listQueue("pending", 50)).items).toHaveLength(1);
  db.exec("UPDATE news_items SET fetched_at = fetched_at - 1500000 WHERE status = 'new'"); await clock.pull(); expect((await rpc.listQueue("pending", 50)).items.map((x: any) => x.title)).toContain("Lakers guard ruled out for a month with ankle sprain");
  vi.unstubAllGlobals();
});

it("insiderzy na X: najpierw sprawdzenie kont, potem same konkrety; plotka odpada, a treść posta nie zostaje na stałe", async () => {
  vi.resetModules(); const { expireSuggestions, NewsClock, NewsRpc } = await import("./index"); const db = new DatabaseSync(":memory:"); db.exec(readFileSync("workers/news/schema.sql", "utf8")); const kv = new Map<string, any>(), calls: string[] = [];
  const post = (id: string, author_id: string, text: string) => ({ id, author_id, text, created_at: new Date().toISOString() }); let posts: any[] = [];
  vi.stubGlobal("fetch", async (url: string) => { if (!url.startsWith("https://api.x.com/")) return new Response("", { status: 403 }); calls.push(url); const q = new URL(url).searchParams.get("query") ?? "";
    return new Response(JSON.stringify(url.includes("users/by") ? { data: PEOPLE.map((p, i) => ({ id: String(i), username: p.user, name: p.name, public_metrics: { followers_count: 1e6 } })) } : url.includes("counts") ? { meta: { total_tweet_count: 3 } } : { data: q.startsWith("from:FabrizioRomano") ? posts : [] })); });
  const ai = async (i: any) => ({ ok: true, text: JSON.stringify(i.user.split("\n").map((x: string) => JSON.parse(x)).map((r: any) => ({ i: r.i, k: "transfer", s: "football", w: /Richarlison/.test(r.title) ? "Richarlison" : "Jackson", t: "", c: "rumour", by: "", p: 2, pl: /Richarlison/.test(r.title) ? "Richarlison przechodzi do Trabzonsporu" : "Jackson może odejść z klubu" }))) });
  const env: any = { DB: { prepare: (q: string) => st(db, q), batch: async (l: any[]) => { const out = []; for (const x of l) out.push(await x.run()); return out; } }, AI: { generate: ai }, PUBLIC_SNAPSHOTS: { get: async () => null } };
  const clock = new (NewsClock as any)({ storage: { get: async (k: string) => structuredClone(kv.get(k)), put: async (k: string, v: any) => { kv.set(k, structuredClone(v)); }, getAlarm: async () => 1, setAlarm: async () => {} } }, env), rpc = new (NewsRpc as any)(); rpc.env = env;
  await clock.pull(); expect(calls).toHaveLength(0); expect(await clock.xStatus()).toBeNull(); // bez klucza ani jednego zapytania
  env.X_BEARER_TOKEN = "t"; env.X_PAUSED = "1"; await clock.pull(); expect(calls).toHaveLength(0); expect(await clock.xStatus()).toBeNull(); delete env.X_PAUSED; // pauza przy zachowanym kluczu (31.12.2026)
  await clock.pull(); expect(calls).toHaveLength(13); expect((await clock.xStatus()).week).toHaveLength(12);
  posts = [post("1", "0", "🚨 BREAKING: Richarlison to Trabzonspor, here we go! Medical booked."), post("2", "0", "Chelsea are monitoring Jackson as talks continue."), post("3", "0", "🚨 Jackson has signed his new boots contract, done.")];
  await clock.pull(); const q = (await rpc.listQueue("pending", 50)).items; expect(calls).toHaveLength(17);
  expect(q.filter((x: any) => /Richarlison/.test(x.title)).map((x: any) => [x.source, x.trust, x.mentions[0].by, x.mentions[0].title, x.url])).toEqual([["Fabrizio Romano (X)", "single", "Fabrizio Romano", "Richarlison przechodzi do Trabzonsporu", "https://x.com/FabrizioRomano/status/1"]]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM news_items WHERE url LIKE '%/2'").get()).toEqual({ n: 0 }); expect(await clock.xStatus()).toMatchObject({ posts: 3, kept: 2, usd: 0.195, error: null });
  await clock.pull(); expect(calls).toHaveLength(17); // następny odczyt dopiero za 5 minut
  await rpc.review(q.find((x: any) => /Richarlison/.test(x.title)).id, { decision: "reject", reason: "minor" }, "u"); expect((db.prepare("SELECT title, lead FROM news_decisions").get() as any)).toEqual({ title: "Richarlison przechodzi do Trabzonsporu", lead: null });
  db.exec("UPDATE news_items SET fetched_at = fetched_at - 432000000"); await expireSuggestions(env.DB, Date.now()); expect((db.prepare("SELECT title FROM news_items WHERE url LIKE '%/1'").get() as any).title).toBe("Richarlison przechodzi do Trabzonsporu");
  vi.unstubAllGlobals();
});

it("ten sam trener z trzech serwisów z różnym zapisem klubu to jedna propozycja, inny trener zostaje osobno", async () => {
  const { db, rpc } = setup(0), now = Date.now(), clock: any = new (NewsClock as any)({}, rpc.env), out = { merged: 0, kept: 0 };
  const cols = (db.prepare("PRAGMA table_info(news_items)").all() as any[]).map((c) => c.name); for (const [name, type] of [["sport", "TEXT"], ["title_pl", "TEXT"], ["weight", "INTEGER DEFAULT 1"], ["story", "TEXT"], ["mentions", "TEXT DEFAULT '[]'"], ["soon", "TEXT"], ["score", "INTEGER DEFAULT 0"], ["chosen", "INTEGER DEFAULT 0"], ["ai", "TEXT"]]) if (!cols.includes(name)) db.exec(`ALTER TABLE news_items ADD COLUMN ${name} ${type}`);
  const add = async (id: string, title: string, who: string, team: string) => { db.prepare("INSERT INTO news_items (id, source_id, source_name, url, title, published_at, fetched_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'new')").run(id, id, id, "https://x/" + id, title, new Date(now).toISOString(), now); await clock.place({ id, type: "coach", sport: "football", who, team, certainty: "media", by: "", weight: 2, title_pl: null }, db.prepare("SELECT * FROM news_items WHERE id = ?").get(id), [], [], out, now); };
  await add("BBC Sport", "Farke signs new Leeds deal until 2029", "Daniel Farke", "Leeds United"); await add("Sky Sports", "Farke signs new Leeds contract", "Daniel Farke", ""); await add("Foot Mercato", "Daniel Farke prolonge à Leeds", "Daniel Farke", "Leeds"); await add("AS", "Simeone renueva con el Atlético", "Diego Simeone", "Atletico Madrid");
  const rows = db.prepare("SELECT id, mentions FROM news_items WHERE status = 'pending' ORDER BY id").all() as any[]; expect(rows.map((r) => [r.id, JSON.parse(r.mentions).length])).toEqual([["AS", 1], ["BBC Sport", 3]]); expect(out).toEqual({ merged: 2, kept: 2 });
});

it("terminy i decyzje lig nie idą do Redakcji, ale zostają jako news o meczu", async () => {
  const { db, rpc } = setup(0), now = Date.now(), clock: any = new (NewsClock as any)({}, rpc.env);
  const cols = (db.prepare("PRAGMA table_info(news_items)").all() as any[]).map((c) => c.name); for (const [name, type] of [["sport", "TEXT"], ["title_pl", "TEXT"], ["weight", "INTEGER DEFAULT 1"], ["story", "TEXT"], ["mentions", "TEXT DEFAULT '[]'"], ["soon", "TEXT"], ["score", "INTEGER DEFAULT 0"], ["chosen", "INTEGER DEFAULT 0"], ["ai", "TEXT"]]) if (!cols.includes(name)) db.exec(`ALTER TABLE news_items ADD COLUMN ${name} ${type}`);
  for (const [id, type] of [["a", "schedule"], ["b", "organizer"], ["c", "transfer"]] as const) { db.prepare("INSERT INTO news_items (id, source_id, source_name, url, title, published_at, fetched_at, status) VALUES (?, 's', 's', ?, 'Tytuł', ?, ?, 'new')").run(id, "https://x/" + id, new Date(now).toISOString(), now); await clock.place({ id, type, sport: "football", who: "Osoba" + id, team: "", certainty: "media", by: "", weight: 2, title_pl: null }, db.prepare("SELECT * FROM news_items WHERE id = ?").get(id), [], [], { merged: 0, kept: 0 }, now); }
  expect((db.prepare("SELECT id, status, story IS NOT NULL AS s FROM news_items ORDER BY id").all() as any[]).map((r) => r.id + r.status + r.s)).toEqual(["askip1", "bskip1", "cpending1"]);
});
