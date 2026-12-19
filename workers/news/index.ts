// predyktor-news — informacje prasowe OwlTips (6.B.5).
// Brak publicznego adresu: wszystko przez RPC (NewsRpc) z user-api i bota.
// Kolejka: pending → published (admin, własne streszczenie) | rejected.
import { WorkerEntrypoint } from "cloudflare:workers";
import { classify, FEEDS, itemId, matchEvents, NEWS_TYPE_LABEL, parseFeed, upcomingFromCatalogue, validateReview, type NewsType } from "./lib";

export interface Env { DB: D1Database; PUBLIC_SNAPSHOTS: R2Bucket }

const KEEP_PENDING_DAYS = 10;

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

export class NewsRpc extends WorkerEntrypoint<Env> {
  /** Pobiera kanały i dodaje nowe wpisy do kolejki. Wywoływane przez bota po każdej partii kursów i przez admina. */
  async collect() {
    const env = this.env;
    const events = await upcoming(env);
    const summary: Record<string, unknown> = { feeds: 0, items: 0, new: 0, matched: 0, errors: [] as string[] };
    for (const feed of FEEDS) {
      try {
        const r = await fetch(feed.url, { headers: { accept: "application/rss+xml, application/xml, text/xml", "user-agent": "OwlTipsNews/1 (+https://owltips.app)" }, cf: { cacheTtl: 300 } } as RequestInit);
        if (!r.ok) { (summary.errors as string[]).push(`${feed.id}:${r.status}`); continue; }
        const items = parseFeed(await r.text());
        summary.feeds = Number(summary.feeds) + 1;
        summary.items = Number(summary.items) + items.length;
        const stmts: D1PreparedStatement[] = [];
        for (const it of items) {
          if (it.published_at && Date.parse(it.published_at) < Date.now() - 3 * 86400e3) continue;
          const candidates = matchEvents(it, events);
          // Do kolejki trafia tylko to, co dotyczy meczów z naszej oferty albo ma typ istotny dla meczu.
          const type = classify(it.title, it.description);
          if (!candidates.length && type === "other") continue;
          if (candidates.length) summary.matched = Number(summary.matched) + 1;
          const id = await itemId(it.link);
          stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO news_items (id, source_id, source_name, url, title, description, published_at, fetched_at, status, suggested_type, candidates)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).bind(id, feed.id, feed.name, it.link, it.title, it.description, it.published_at, Date.now(), type, JSON.stringify(candidates)));
        }
        if (stmts.length) {
          const res = await env.DB.batch(stmts);
          summary.new = Number(summary.new) + res.reduce((n, x) => n + (x.meta?.changes ?? 0), 0);
        }
      } catch (e) { (summary.errors as string[]).push(`${feed.id}:${String((e as Error)?.message ?? e).slice(0, 60)}`); }
    }
    await env.DB.prepare("DELETE FROM news_items WHERE status <> 'published' AND fetched_at < ?").bind(Date.now() - KEEP_PENDING_DAYS * 86400e3).run();
    console.log(JSON.stringify({ event: "news_collected", ...summary }));
    return summary;
  }

  async listQueue(status = "pending", limit = 50) {
    const st = ["pending", "published", "rejected"].includes(status) ? status : "pending";
    const rows = (await this.env.DB.prepare(`SELECT * FROM news_items WHERE status = ? ORDER BY COALESCE(published_at, '') DESC, fetched_at DESC LIMIT ?`).bind(st, Math.min(200, Math.max(1, limit))).all<Row>()).results ?? [];
    return { ok: true, items: rows.map((r) => ({ ...publicView(r), status: r.status, description: r.description, suggested_type: r.suggested_type, candidates: JSON.parse(r.candidates || "[]") })) };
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

  async published(limit = 30, eventId: string | null = null) {
    const lim = Math.min(100, Math.max(1, Number(limit) || 30));
    const q = eventId
      ? this.env.DB.prepare("SELECT * FROM news_items WHERE status = 'published' AND event_id = ? ORDER BY reviewed_at DESC LIMIT ?").bind(eventId, lim)
      : this.env.DB.prepare("SELECT * FROM news_items WHERE status = 'published' ORDER BY reviewed_at DESC LIMIT ?").bind(lim);
    const rows = (await q.all<Row>()).results ?? [];
    return { ok: true, items: rows.map(publicView) };
  }
}
