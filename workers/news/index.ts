// predyktor-news — informacje prasowe Owltips (6.B.5).
// Brak publicznego adresu: wszystko przez RPC (NewsRpc) z user-api i bota.
// Kolejka: pending → published (admin, własne streszczenie) | rejected.
import { WorkerEntrypoint } from "cloudflare:workers";
import { cleanPost, checkPublishable, publishPlan, COVER_KEY, type PostInput, CATEGORIES, TOPICS, isTopic, topicOf, type Topic } from "./posts";
import { classify, FEEDS, itemId, matchEvents, rightSport, NEWS_TYPE_LABEL, parseFeed, upcomingFromCatalogue, validateReview, type NewsType, type Sport } from "./lib";

export interface Env { DB: D1Database; PUBLIC_SNAPSHOTS: R2Bucket }

// Sugestie starsze niż 2 dni znikają (decyzja właściciela 23.12.2026). Odrzucone i wykorzystane zostają 10 dni,
// żeby ten sam wpis z kanału nie wrócił do kolejki. Opublikowane zostają.
export const SUGGESTION_DAYS = 2;
const KEEP_REVIEWED_DAYS = 10;
export async function expireSuggestions(db: D1Database, now = Date.now()) {
  const cut = now - SUGGESTION_DAYS * 86400e3;
  await db.batch([
    db.prepare("DELETE FROM news_items WHERE status = 'pending' AND julianday(published_at) < julianday(?)").bind(new Date(cut).toISOString()),
    // Bez daty w kanale liczy się dzień pobrania; ślad zostaje, bo inaczej wpis wróciłby jako nowy.
    db.prepare("UPDATE news_items SET status = 'expired' WHERE status = 'pending' AND julianday(published_at) IS NULL AND fetched_at < ?").bind(cut),
    db.prepare("DELETE FROM news_items WHERE status NOT IN ('published', 'pending') AND fetched_at < ?").bind(now - KEEP_REVIEWED_DAYS * 86400e3),
  ]);
}

// 25.12.2026, 22:03 (decyzja właściciela): opublikowane newsy zostają na stałe, razem ze zdjęciami. Wcześniejsze usuwanie po 14 dniach jest wyłączone.
// Po zmianie filtra czekające sugestie sportów drużynowych przechodzą przez niego jeszcze raz.
export async function refilterPending(db: D1Database) {
  const rows = (await db.prepare("SELECT id, title, description, url, sport, suggested_type FROM news_items WHERE status = 'pending' AND sport <> ?").bind("tennis").all<Row>()).results ?? [];
  let removed = 0;
  for (const r of rows) {
    const type = rightSport(String(r.url), r.sport as Sport) ? classify(String(r.title), String(r.description ?? ""), r.sport as Sport) : "other";
    if (type === "other") { await db.prepare("DELETE FROM news_items WHERE id = ? AND status = 'pending'").bind(r.id).run(); removed++; }
    else if (type !== r.suggested_type) await db.prepare("UPDATE news_items SET suggested_type = ? WHERE id = ?").bind(type, r.id).run();
  }
  return removed;
}
// Dyscyplina sugestii (23.12.2026); dawne wiersze to tenis.
let sportReady = false;
async function ensureSport(db: D1Database) {
  if (sportReady) return;
  const cols = (await db.prepare("PRAGMA table_info(news_items)").all<Row>()).results ?? [];
  if (!cols.some((c) => c.name === "sport")) await db.prepare("ALTER TABLE news_items ADD COLUMN sport TEXT NOT NULL DEFAULT 'tennis'").run();
  sportReady = true;
}

async function upcoming(env: Env) {
  try {
    const m = await env.PUBLIC_SNAPSHOTS.get("current/manifest.json");
    if (!m) return [];
    const key = (JSON.parse(await m.text()) as any)?.files?.catalogue;
    if (!key || !String(key).startsWith("snapshots/")) return [];
    const o = await env.PUBLIC_SNAPSHOTS.get(key);
    if (!o) return [];
    const cat = JSON.parse(await o.text()) as { events?: any[] };
    return upcomingFromCatalogue(Array.isArray(cat.events) ? cat.events : [], Date.now());
  } catch { return []; }
}

type Row = Record<string, any>;
const publicView = (r: Row) => ({
  id: r.id, type: r.type, type_label: NEWS_TYPE_LABEL[r.type as NewsType] ?? "Inne", summary: r.summary,
  source: r.source_name, url: r.url, title: r.title, published_at: r.published_at, reviewed_at: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
  event_id: r.event_id, match_label: r.match_label, event_start: r.event_start,
});

export default { async fetch(): Promise<Response> { return new Response("not found", { status: 404 }); } };

const POSTS_DDL = [
  `CREATE TABLE IF NOT EXISTS news_posts (
    id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, lead TEXT NOT NULL DEFAULT '', body_md TEXT NOT NULL DEFAULT '',
    seo_title TEXT NOT NULL DEFAULT '', meta_description TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
    cover_key TEXT, cover_alt TEXT, event_id TEXT, match_label TEXT, source_items TEXT NOT NULL DEFAULT '[]', ai_model TEXT,
    status TEXT NOT NULL DEFAULT 'draft', publish_at INTEGER, published_at INTEGER, created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS news_posts_status ON news_posts(status, publish_at)",
  // Odczyty wpisów (25.12.2026): sama liczba na dzień, bez danych o czytelniku.
  "CREATE TABLE IF NOT EXISTS news_reads (post_id TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (post_id, day))",
];
// Lista newsów (26.12.2026, 22:14): na pierwszej stronie duży news, dwa mniejsze i 12 jednakowych, na następnych po 12.
export const FIRST_PAGE = 15, NEXT_PAGE = 12;
/** Strona Wiadomości (właściciel, 29.12.2026, 9:15): 3 najnowsze, pod nimi kafelki działów i dyscyplin, w każdym 3 najnowsze. Dalsze strony zaczynają się od czwartego newsa, więc nic nie ginie. */
export const HOME_TOP = 3, BOX_SIZE = 3, BOX_TOPICS = ["injury", "transfer", "coach", "odds", "general"] as const;
// Wiadomości (26.12.2026): działy po 4 najnowsze, najczęściej czytane z ostatnich 7 dni i reszta po kawałku.
export const TOPIC_SIZE = 4, TRENDING = 5, TRENDING_DAYS = 7, SHOWN = TOPICS.length * TOPIC_SIZE + TRENDING;
export type Topics = Record<Topic, Row[]>;
const noTopics = (): Topics => ({ general: [], transfer: [], coach: [], odds: [], injury: [] });
const readMinutes = (body: unknown) => Math.max(1, Math.round(String(body ?? "").split(/\s+/).filter(Boolean).length / 200));
const itemTime = (i: Row) => Date.parse(i.reviewed_at || i.published_at || 0) || 0;
const newestFirst = (a: Row, b: Row) => itemTime(b) - itemTime(a) || (String(a.id) < String(b.id) ? 1 : -1);
const feedSize = (limit: number) => Math.min(24, Math.max(1, Math.trunc(limit) || 8));
/**
 * Każdy news jest tylko w jednej sekcji. `items` to newsy od najnowszych (przy następnej porcji: starsze od kursora), `popular` to najczęściej czytane.
 * Następne porcje dostają `skip`: numery z działów i z najczęściej czytanych.
 */
export function newsFeed(items: Row[], popular: Row[], limit: number, before: string | null, skip: string[], top: Topics = noTopics()) {
  const size = feedSize(limit), topics = before ? noTopics() : top, shown = new Set(before ? skip : TOPICS.flatMap((t) => topics[t].map((i) => String(i.id))));
  const trending = before ? [] : popular.filter((i) => !shown.has(String(i.id))).slice(0, TRENDING);
  trending.forEach((i) => shown.add(String(i.id)));
  const rest = items.filter((i) => !shown.has(String(i.id))), latest = rest.slice(0, size), last = latest[latest.length - 1];
  return { topics, trending, latest, next: last && rest.length > size ? itemTime(last) + "_" + last.id : null };
}
const postView = (r: Row, full = true) => ({
  id: r.id, slug: r.slug, title: r.title, lead: r.lead, seo_title: r.seo_title, meta_description: r.meta_description,
  tags: JSON.parse(r.tags || "[]"), cover_key: r.cover_key, cover_alt: r.cover_alt, event_id: r.event_id, match_label: r.match_label,
  source_items: JSON.parse(r.source_items || "[]"), status: r.status, category: r.category ?? null, topic: isTopic(r.topic) ? r.topic : "general", cover_credit: r.cover_credit ? JSON.parse(r.cover_credit) : null,
  publish_at: r.publish_at ? new Date(r.publish_at).toISOString() : null, published_at: r.published_at ? new Date(r.published_at).toISOString() : null,
  updated_at: new Date(r.updated_at).toISOString(), read_min: readMinutes(r.body_md), ...(full ? { body_md: r.body_md, ai_model: r.ai_model } : {}),
});
const postItem = (r: Row): Row => { const p = postView(r, false); return {
  id: p.id, kind: "post", slug: p.slug, type: "post", type_label: "News", title: p.title, summary: p.lead, lead: p.lead,
  cover_key: p.cover_key, cover_alt: p.cover_alt, category: p.category, topic: p.topic, tags: p.tags, read_min: p.read_min, source: p.source_items[0]?.source ?? "Owltips", url: p.source_items[0]?.url ?? null,
  published_at: p.publish_at ?? p.published_at, reviewed_at: p.publish_at ?? p.published_at, event_id: p.event_id, match_label: p.match_label, event_start: null,
}; };
// Zaplanowane wpisy, których czas minął, są opublikowane (sprawdzane przy każdym odczycie — bez osobnego crona).
const VISIBLE = "(status = 'published' OR (status = 'scheduled' AND publish_at <= ?))";

export class NewsRpc extends WorkerEntrypoint<Env> {
  private postsReady = false;
  private async posts() {
    if (this.postsReady) return;
    await this.env.DB.batch(POSTS_DDL.map((q) => this.env.DB.prepare(q)));
    // Kategoria (25.12.2026). Kolumna tylko dochodzi; dwa wcześniejsze wpisy są o tenisie. Cofnięcie: ALTER TABLE news_posts DROP COLUMN category.
    const cols = (await this.env.DB.prepare("PRAGMA table_info(news_posts)").all<Row>()).results ?? [];
    if (!cols.some((c) => c.name === "category")) await this.env.DB.batch([this.env.DB.prepare("ALTER TABLE news_posts ADD COLUMN category TEXT"), this.env.DB.prepare("UPDATE news_posts SET category = 'tennis'")]);
    // Autor i licencja zdjęcia z Wikimedia (26.12.2026). Cofnięcie: ALTER TABLE news_posts DROP COLUMN cover_credit.
    if (!cols.some((c) => c.name === "cover_credit")) await this.env.DB.prepare("ALTER TABLE news_posts ADD COLUMN cover_credit TEXT").run();
    // Dział (26.12.2026). Wcześniejsze wpisy dostają go z rodzaju propozycji, z której powstały. Cofnięcie: ALTER TABLE news_posts DROP COLUMN topic.
    if (!cols.some((c) => c.name === "topic")) {
      await this.env.DB.prepare("ALTER TABLE news_posts ADD COLUMN topic TEXT NOT NULL DEFAULT 'general'").run();
      const rows = (await this.env.DB.prepare("SELECT p.id, i.suggested_type AS type FROM news_posts p JOIN news_items i ON i.id = json_extract(p.source_items, '$[0].id')").all<Row>()).results ?? [];
      for (const r of rows) if (topicOf(r.type) !== "general") await this.env.DB.prepare("UPDATE news_posts SET topic = ? WHERE id = ?").bind(topicOf(r.type), r.id).run();
    }
    this.postsReady = true;
  }

  async itemsByIds(ids: string[]) {
    const list = (Array.isArray(ids) ? ids : []).filter((x) => /^[0-9a-f]{24}$/.test(String(x))).slice(0, 5);
    if (!list.length) return { ok: true, items: [] };
    const rows = (await this.env.DB.prepare(`SELECT * FROM news_items WHERE id IN (${list.map(() => "?").join(",")})`).bind(...list).all<Row>()).results ?? [];
    return { ok: true, items: rows.map((r) => ({ id: r.id, sport: r.sport ?? "tennis", source: r.source_name, url: r.url, title: r.title, description: r.description, published_at: r.published_at, candidates: JSON.parse(r.candidates || "[]") })) };
  }

  async listPosts(status = "all", limit = 50) {
    await this.posts();
    const st = ["draft", "scheduled", "published", "archived"].includes(status) ? status : null;
    const q = st ? this.env.DB.prepare("SELECT * FROM news_posts WHERE status = ? ORDER BY updated_at DESC LIMIT ?").bind(st, Math.min(200, limit))
      : this.env.DB.prepare("SELECT * FROM news_posts ORDER BY updated_at DESC LIMIT ?").bind(Math.min(200, limit));
    return { ok: true, posts: ((await q.all<Row>()).results ?? []).map((r) => postView(r, false)) };
  }

  async getPost(id: string) {
    await this.posts();
    const r = await this.env.DB.prepare("SELECT * FROM news_posts WHERE id = ?").bind(String(id)).first<Row>();
    return r ? { ok: true, post: postView(r) } : { ok: false, error: "not_found" };
  }

  /** Zapis szkicu (nowy albo istniejący). Opublikowany wpis po edycji zostaje opublikowany (data aktualizacji rośnie). */
  async savePost(id: string | null, input: PostInput, actor: string) {
    await this.posts();
    const v = cleanPost(input);
    if (!v.ok) return v;
    const p = v.post, now = Date.now();
    const taken = await this.env.DB.prepare("SELECT id FROM news_posts WHERE slug = ? AND id <> ?").bind(p.slug, id ?? "").first<Row>();
    if (taken) return { ok: false, error: "slug_taken" };
    if (id) {
      const ex = await this.env.DB.prepare("SELECT * FROM news_posts WHERE id = ?").bind(id).first<Row>();
      if (!ex) return { ok: false, error: "not_found" };
      // Wpis na stronie albo zaplanowany musi zostać kompletny, a adres raz pokazanego wpisu się nie zmienia (linki i wyszukiwarki).
      if (ex.status === "archived") return { ok: false, error: "archived" };
      if (ex.status !== "draft") { const missing = checkPublishable({ ...p, cover_key: ex.cover_key }); if (missing.length) return { ok: false, error: "incomplete", missing }; }
      if (ex.published_at && Number(ex.published_at) <= now) p.slug = String(ex.slug);
      await this.env.DB.prepare(`UPDATE news_posts SET slug=?, title=?, lead=?, body_md=?, seo_title=?, meta_description=?, tags=?, cover_alt=?, event_id=?, match_label=?, source_items=?, ai_model=COALESCE(?, ai_model), category=?, topic=?, cover_credit=?, updated_at=? WHERE id=?`)
        .bind(p.slug, p.title, p.lead, p.body_md, p.seo_title, p.meta_description, JSON.stringify(p.tags), p.cover_alt, p.event_id, p.match_label, JSON.stringify(p.source_items), p.ai_model, p.category, p.topic, p.cover_credit && JSON.stringify(p.cover_credit), now, id).run();
    } else {
      id = crypto.randomUUID();
      await this.env.DB.prepare(`INSERT INTO news_posts (id, slug, title, lead, body_md, seo_title, meta_description, tags, cover_alt, event_id, match_label, source_items, ai_model, category, topic, cover_credit, status, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`)
        .bind(id, p.slug, p.title, p.lead, p.body_md, p.seo_title, p.meta_description, JSON.stringify(p.tags), p.cover_alt, p.event_id, p.match_label, JSON.stringify(p.source_items), p.ai_model, p.category, p.topic, p.cover_credit && JSON.stringify(p.cover_credit), actor, now, now).run();
      // Źródła wykorzystane we wpisie znikają z kolejki („used”).
      const ids = p.source_items.map((s) => s.id).filter((x) => /^[0-9a-f]{24}$/.test(x));
      if (ids.length) await this.env.DB.prepare(`UPDATE news_items SET status = 'used', reviewed_by = ?, reviewed_at = ? WHERE status = 'pending' AND id IN (${ids.map(() => "?").join(",")})`).bind(actor, now, ...ids).run();
    }
    return this.getPost(id!);
  }

  async setCover(id: string, key: string) {
    await this.posts();
    if (!COVER_KEY.test(String(key))) return { ok: false, error: "invalid_cover" };
    const r = await this.env.DB.prepare("UPDATE news_posts SET cover_key = ?, updated_at = ? WHERE id = ?").bind(key, Date.now(), String(id)).run();
    return r.meta?.changes ? this.getPost(id) : { ok: false, error: "not_found" };
  }

  async publishPost(id: string, publishAt: string | null) {
    await this.posts();
    const r = await this.env.DB.prepare("SELECT * FROM news_posts WHERE id = ?").bind(String(id)).first<Row>();
    if (!r) return { ok: false, error: "not_found" };
    const missing = checkPublishable(r);
    if (missing.length) return { ok: false, error: "incomplete", missing };
    const st = publishPlan(r, publishAt);
    if (!st) return { ok: false, error: "invalid_date" };
    await this.env.DB.prepare("UPDATE news_posts SET status = ?, publish_at = ?, published_at = ?, updated_at = ? WHERE id = ?")
      .bind(st.status, st.at, st.first, Date.now(), id).run();
    const out = await this.getPost(id);
    return { ...out, published_now: st.fresh };
  }

  async unpublishPost(id: string) {
    await this.posts();
    const r = await this.env.DB.prepare("UPDATE news_posts SET status = 'draft', publish_at = NULL, updated_at = ? WHERE id = ?").bind(Date.now(), String(id)).run();
    return r.meta?.changes ? this.getPost(id) : { ok: false, error: "not_found" };
  }

  /** Archiwum (25.12.2026): news znika z list, a jego adres dalej działa. Szkic też można schować; nigdzie wtedy nie jest widoczny. */
  async archivePost(id: string, on: boolean) {
    await this.posts();
    const r = await this.env.DB.prepare("SELECT * FROM news_posts WHERE id = ?").bind(String(id)).first<Row>();
    if (!r) return { ok: false, error: "not_found" };
    if (on === (r.status === "archived")) return this.getPost(id);
    const now = Date.now(), seen = Number(r.published_at) > 0 && Number(r.published_at) <= now;
    // Zaplanowany, który jeszcze nie wyszedł, traci termin: po przywróceniu jest szkicem.
    const status = on ? "archived" : seen ? "published" : "draft";
    await this.env.DB.prepare("UPDATE news_posts SET status = ?, publish_at = ?, published_at = ? WHERE id = ?").bind(status, seen ? r.publish_at ?? r.published_at : null, seen ? r.published_at : null, String(id)).run();
    return this.getPost(id);
  }

  /** Publiczny odczyt wpisu po adresie (slug). */
  async publicPost(slug: string) {
    await this.posts();
    const r = await this.env.DB.prepare(`SELECT * FROM news_posts WHERE slug = ? AND (${VISIBLE} OR (status = 'archived' AND published_at <= ?))`).bind(String(slug).slice(0, 90), Date.now(), Date.now()).first<Row>();
    return r ? { ok: true, post: { ...postView(r), ai_model: undefined } } : { ok: false, error: "not_found" };
  }

  async publicPosts(limit = 30, eventId: string | null = null) { return (await this.visibleRows(Math.min(100, Math.max(1, Number(limit) || 30)), eventId)).map((r) => postView(r, false)); }
  private async countVisible(only: { category?: string | null; topic?: string | null }): Promise<number> {
    await this.posts(); const where = [VISIBLE], args: unknown[] = [Date.now()];
    if (only.category) { where.push("category = ?"); args.push(only.category); }
    if (only.topic) { where.push("topic = ?"); args.push(only.topic); }
    return Number((await this.env.DB.prepare(`SELECT COUNT(*) AS n FROM news_posts WHERE ${where.join(" AND ")}`).bind(...args).first<Row>())?.n ?? 0);
  }
  private async visibleRows(lim: number, eventId: string | null, before: { t: number; id: string } | null = null, only: { category?: string | null; topic?: string | null; not?: string } = {}, offset = 0): Promise<Row[]> {
    await this.posts();
    const at = "COALESCE(publish_at, published_at)", where = [VISIBLE], args: unknown[] = [Date.now()];
    if (eventId) { where.push("event_id = ?"); args.push(eventId); }
    if (before) { where.push(`(${at} < ? OR (${at} = ? AND id < ?))`); args.push(before.t, before.t, before.id); }
    if (only.category) { where.push("category = ?"); args.push(only.category); }
    if (only.topic) { where.push("topic = ?"); args.push(only.topic); }
    if (only.not) { where.push("id <> ?"); args.push(only.not); }
    return (await this.env.DB.prepare(`SELECT * FROM news_posts WHERE ${where.join(" AND ")} ORDER BY ${at} DESC, id DESC LIMIT ? OFFSET ?`).bind(...args, lim, offset).all<Row>()).results ?? [];
  }

  /** Języki, w których wpis ma gotowe tłumaczenie (tabela Workera predyktor-ai w tej samej bazie). Brak tabeli = tylko polski. */
  private async languages(id: string | null = null): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    try {
      const rows = (await this.env.DB.prepare("SELECT ref, lang FROM translations WHERE kind = 'post' AND fields IS NOT NULL AND (? IS NULL OR ref = ?) ORDER BY lang").bind(id, id).all<Row>()).results ?? [];
      for (const r of rows) out.set(String(r.ref), [...(out.get(String(r.ref)) ?? []), String(r.lang)]);
    } catch (e) { console.warn("news_languages_failed", String(e)); }
    return out;
  }
  async postLanguages(id: string) { return ["pl", ...((await this.languages(String(id))).get(String(id)) ?? [])]; }

  /** Adresy wszystkich opublikowanych wpisów do mapy strony. */
  async slugs() {
    await this.posts();
    const [found, langs] = await Promise.all([this.env.DB.prepare(`SELECT id, slug, category, topic, COALESCE(publish_at, published_at) AS at, updated_at FROM news_posts WHERE ${VISIBLE} OR (status = 'archived' AND published_at <= ?) ORDER BY at DESC LIMIT 20000`).bind(Date.now(), Date.now()).all<Row>(), this.languages()]);
    return { ok: true, posts: (found.results ?? []).map((r) => ({ slug: r.slug, category: r.category ?? null, topic: r.topic, published_at: new Date(r.at).toISOString(), updated_at: new Date(Math.max(Number(r.at), Number(r.updated_at))).toISOString(), langs: ["pl", ...(langs.get(String(r.id)) ?? [])] })) };
  }

  /** Pobiera kanały i dodaje nowe wpisy do kolejki. Wywoływane przez bota po każdej partii kursów i przez admina. */
  async collect() {
    const env = this.env;
    await this.posts(); await ensureSport(env.DB);
    const events = await upcoming(env);
    const summary: Record<string, unknown> = { feeds: 0, items: 0, new: 0, matched: 0, errors: [] as string[] };
    for (const feed of FEEDS) {
      try {
        const r = await fetch(feed.url, { headers: { accept: "application/rss+xml, application/xml, text/xml", "user-agent": "OwltipsNews/1 (+https://owltips.app)" }, cf: { cacheTtl: 300 } } as RequestInit);
        if (!r.ok) { (summary.errors as string[]).push(`${feed.id}:${r.status}`); continue; }
        const items = parseFeed(await r.text());
        summary.feeds = Number(summary.feeds) + 1;
        summary.items = Number(summary.items) + items.length;
        const stmts: D1PreparedStatement[] = [];
        for (const it of items) {
          if (it.published_at && Date.parse(it.published_at) < Date.now() - SUGGESTION_DAYS * 86400e3) continue;
          if (!rightSport(it.link, feed.sport)) continue;
          const candidates = feed.sport === "tennis" ? matchEvents(it, events) : [];
          // Do kolejki trafia tylko to, co dotyczy meczów z naszej oferty albo ma typ istotny dla meczu.
          const type = classify(it.title, it.description, feed.sport);
          if (!candidates.length && type === "other") continue;
          if (candidates.length) summary.matched = Number(summary.matched) + 1;
          const id = await itemId(it.link);
          stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO news_items (id, source_id, source_name, url, title, description, published_at, fetched_at, status, suggested_type, candidates, sport)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`).bind(id, feed.id, feed.name, it.link, it.title, it.description, it.published_at, Date.now(), type, JSON.stringify(candidates), feed.sport));
        }
        if (stmts.length) {
          const res = await env.DB.batch(stmts);
          summary.new = Number(summary.new) + res.reduce((n, x) => n + (x.meta?.changes ?? 0), 0);
        }
      } catch (e) { (summary.errors as string[]).push(`${feed.id}:${String((e as Error)?.message ?? e).slice(0, 60)}`); }
    }
    await expireSuggestions(env.DB);
    try { summary.refiltered = await refilterPending(env.DB); }
    catch (e) { (summary.errors as string[]).push("filter:" + String((e as Error)?.message ?? e).slice(0, 60)); }
    await env.DB.prepare("DELETE FROM news_reads WHERE day < ?").bind(new Date(Date.now() - 60 * 86400e3).toISOString().slice(0, 10)).run();
    console.log(JSON.stringify({ event: "news_collected", ...summary }));
    return summary;
  }

  async listQueue(status = "pending", limit = 50, sport: string | null = null) {
    const st = ["pending", "published", "rejected"].includes(status) ? status : "pending";
    await ensureSport(this.env.DB);
    if (st === "pending") await expireSuggestions(this.env.DB);
    const only = (["tennis", "football", "nba", "nhl"] as Sport[]).find((x) => x === sport) ?? null;
    const rows = (await this.env.DB.prepare(`SELECT * FROM news_items WHERE status = ? AND (? IS NULL OR sport = ?) ORDER BY COALESCE(published_at, '') DESC, fetched_at DESC LIMIT ?`).bind(st, only, only, Math.min(200, Math.max(1, limit))).all<Row>()).results ?? [];
    const counts = Object.fromEntries(((await this.env.DB.prepare("SELECT sport, COUNT(*) AS n FROM news_items WHERE status = ? GROUP BY sport").bind(st).all<Row>()).results ?? []).map((r) => [r.sport, r.n]));
    return { ok: true, counts, items: rows.map((r) => ({ ...publicView(r), sport: r.sport ?? "tennis", status: r.status, description: r.description, suggested_type: r.suggested_type, topic: topicOf(r.suggested_type), candidates: JSON.parse(r.candidates || "[]") })) };
  }

  async review(id: string, input: Record<string, any>, reviewer: string) {
    const v = validateReview(input);
    if (!v.ok) return v;
    const row = await this.env.DB.prepare("SELECT * FROM news_items WHERE id = ?").bind(id).first<Row>();
    if (!row) return { ok: false, error: "not_found" };
    const candidates = JSON.parse(row.candidates || "[]") as Array<{ event_id: string; label: string; event_start: string | null }>;
    const chosen = v.event_id ? candidates.find((c) => c.event_id === v.event_id) ?? { event_id: v.event_id, label: String(input.match_label ?? "").slice(0, 160) || null, event_start: null } : null;
    await this.env.DB.prepare(`UPDATE news_items SET status = ?, type = ?, summary = ?, event_id = ?, match_label = ?, event_start = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`)
      .bind(v.decision === "publish" ? "published" : "rejected", v.type, v.decision === "publish" ? v.summary : null,
        chosen?.event_id ?? null, chosen?.label ?? null, chosen?.event_start ?? null, reviewer, Date.now(), id).run();
    const updated = await this.env.DB.prepare("SELECT * FROM news_items WHERE id = ?").bind(id).first<Row>();
    return { ok: true, item: updated ? publicView(updated) : null, published: v.decision === "publish" };
  }

  /** Jeden odczyt wpisu, który widać publicznie. Powtórki z tej samej przeglądarki i adresu odsiewa strona i User API. */
  async countRead(slug: string) {
    await this.posts();
    const r = await this.env.DB.prepare(`INSERT INTO news_reads (post_id, day, n) SELECT id, ?, 1 FROM news_posts WHERE slug = ? AND ${VISIBLE} ON CONFLICT(post_id, day) DO UPDATE SET n = n + 1`)
      .bind(new Date().toISOString().slice(0, 10), String(slug).slice(0, 90), Date.now()).run();
    return { ok: Boolean(r.meta?.changes) };
  }

  /** Wiadomości: { topics, trending, latest, next }. */
  async feed(limit = 8, before: string | null = null, skip: string[] = []) {
    await this.posts(); const size = feedSize(limit);
    if (before) { const cut = before.indexOf("_"); return { ok: true, ...newsFeed(await this.list(size + skip.length + 1, null, { t: Number(before.slice(0, cut)), id: before.slice(cut + 1) }), [], limit, before, skip) }; }
    // Najczęściej czytane i działy mogą być starsze niż pierwsza porcja, dlatego idą osobnymi zapytaniami.
    const since = new Date(Date.now() - TRENDING_DAYS * 86400e3).toISOString().slice(0, 10);
    const [items, popular, ...tops] = await Promise.all([this.list(SHOWN + size + 1, null), this.env.DB.prepare(`SELECT p.* FROM news_posts p JOIN (SELECT post_id, SUM(n) AS n FROM news_reads WHERE day >= ? GROUP BY post_id) r ON r.post_id = p.id
      WHERE ${VISIBLE} ORDER BY r.n DESC, COALESCE(p.publish_at, p.published_at) DESC LIMIT ?`).bind(since, Date.now(), SHOWN).all<Row>(), ...TOPICS.map((topic) => this.visibleRows(TOPIC_SIZE, null, null, { topic }))]);
    const topics = Object.fromEntries(TOPICS.map((t, i) => [t, (tops[i] ?? []).map(postItem)])) as Topics;
    return { ok: true, ...newsFeed(items, (popular.results ?? []).map(postItem), limit, null, [], topics) };
  }

  /** Strona kategorii, działu albo wszystkich newsów (adresy dla wyszukiwarek): `page` od 1, `pages` to liczba stron. */
  async listPage(category: string | null, topic: string | null, page: number) {
    const cat = CATEGORIES.includes(category as any) ? category : null, top = isTopic(topic) ? topic : null, n = Math.min(500, Math.max(1, Math.trunc(page) || 1));
    const only = { category: cat, topic: top }, [rows, total] = await Promise.all([n === 1 ? this.visibleRows(FIRST_PAGE, null, null, only) : this.visibleRows(NEXT_PAGE, null, null, only, FIRST_PAGE + (n - 2) * NEXT_PAGE), this.countVisible(only)]);
    const pages = 1 + Math.ceil(Math.max(0, total - FIRST_PAGE) / NEXT_PAGE);
    return { ok: true, items: rows.map(postItem), page: n, pages, more: n < pages };
  }

  async homePage(page: number) {
    const n = Math.min(500, Math.max(1, Math.trunc(page) || 1)), total = this.countVisible({}), pages = async () => 1 + Math.ceil(Math.max(0, (await total) - HOME_TOP) / NEXT_PAGE);
    if (n > 1) { const rows = await this.visibleRows(NEXT_PAGE, null, null, {}, HOME_TOP + (n - 2) * NEXT_PAGE); return { ok: true, items: rows.map(postItem), boxes: {} as Record<string, Row[]>, page: n, pages: await pages() }; }
    const keys = [...BOX_TOPICS, ...CATEGORIES], [top, ...boxes] = await Promise.all([this.visibleRows(HOME_TOP, null), ...keys.map((k) => this.visibleRows(BOX_SIZE, null, null, isTopic(k) ? { topic: k } : { category: k }))]);
    return { ok: true, items: (top ?? []).map(postItem), boxes: Object.fromEntries(keys.map((k, i) => [k, (boxes[i] ?? []).map(postItem)])) as Record<string, Row[]>, page: n, pages: await pages() };
  }

  /** Pod artykułem: „Najnowsze” (5) i „Zobacz też” (4): najpierw wspólne tagi, potem ta sama kategoria. Bez powtórek. */
  async around(post: { id: string; category?: string | null; tags?: string[] }) {
    const [last, same] = await Promise.all([this.visibleRows(5, null, null, { not: post.id }), this.visibleRows(60, null, null, { not: post.id, category: post.category ?? null })]);
    const shown = new Set(last.map((r) => r.id)), tags = new Set((post.tags ?? []).map((t) => t.toLowerCase()));
    const score = (r: Row) => (JSON.parse(r.tags || "[]") as string[]).filter((t) => tags.has(t.toLowerCase())).length;
    const related = same.filter((r) => !shown.has(r.id)).map((r, i) => ({ r, s: score(r), i })).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, 4).map((x) => postItem(x.r));
    return { latest: last.map(postItem), related };
  }

  async published(limit = 30, eventId: string | null = null) { return { ok: true, items: await this.list(Math.min(100, Math.max(1, Number(limit) || 30)), eventId) }; }
  private async list(lim: number, eventId: string | null, before: { t: number; id: string } | null = null): Promise<Row[]> {
    const where = ["status = 'published'"], args: unknown[] = [];
    if (eventId) { where.push("event_id = ?"); args.push(eventId); }
    if (before) { where.push("(reviewed_at < ? OR (reviewed_at = ? AND id < ?))"); args.push(before.t, before.t, before.id); }
    const rows = (await this.env.DB.prepare(`SELECT * FROM news_items WHERE ${where.join(" AND ")} ORDER BY reviewed_at DESC, id DESC LIMIT ?`).bind(...args, lim).all<Row>()).results ?? [];
    // Wpisy blogowe (22.12.2026) razem z dawnymi streszczeniami, od najnowszych.
    return [...(await this.visibleRows(lim, eventId, before)).map(postItem), ...rows.map(publicView)].sort(newestFirst).slice(0, lim);
  }
}
