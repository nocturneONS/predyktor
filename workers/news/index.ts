// predyktor-news — informacje prasowe Owltips (6.B.5).
// Brak publicznego adresu: wszystko przez RPC (NewsRpc) z user-api i bota.
// Kolejka: pending → published (admin, własne streszczenie) | rejected.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { cleanPost, checkPublishable, publishPlan, COVER_KEY, type PostInput, CATEGORIES, TOPICS, isTopic, topicOf, type Topic } from "./posts";
import { FEEDS, itemId, matchEvents, rightSport, NEWS_TYPE_LABEL, parseFeed, upcomingFromCatalogue, validateReview, type NewsType } from "./lib";
import { SPORTS, type Sport } from "./feeds";
import { fold, afterFail, aged, byRules, due, fresh, nextMatch, offTopic, overflow, parseSort, PER_TICK, score, SORT_BATCH, SORT_SYSTEM, sortPrompt, storyKey, trust, ttlHours, type Mention, type Raw, type Soon, type Sorted, type States } from "./network";
import { EDITOR, JUDGE_BATCH, MONTH_USD, ask, checkBody, isReason, judgeBody, parseChecked, parseVerdicts, type Decision, type Draft, type Item, type Usage, type Verdict } from "./editor";
import { check as xCheck, dueGroups, isDone, keepPost, MONTH_CAP_USD, PEOPLE, postItem as xItem, read as xRead, roll, type XState } from "./x";
import { newsFor, parseTips, tipBody, type NewsRow, type TipDecision, type TipIn, type TipNews, type TipVerdict } from "./tip-editor";

interface Ai { generate(i: { task: "news_sort"; system: string; user: string; max_tokens?: number; temperature?: number }): Promise<{ ok: boolean; text?: string; error?: string }> }
export interface Env { DB: D1Database; PUBLIC_SNAPSHOTS: R2Bucket; AI?: Ai; CLOCK?: DurableObjectNamespace<NewsClock>; /** Redaktor GPT; bez klucza działa sam zapis decyzji. */ OPENAI_API_KEY?: string; /** Insiderzy na X (x.ts); bez klucza wyłączone. */ X_BEARER_TOKEN?: string }

// Propozycje znikają same (właściciel, 30.12.2026, 0:00: poczekalnia nie może zasypać redakcji): o zawodnikach i terminach po dobie, reszta po 2 dniach (network.ts, TTL_HOURS).
// Odrzucone i wykorzystane zostają 10 dni, żeby ta sama wiadomość nie wróciła do kolejki. Opublikowane zostają.
export const SUGGESTION_DAYS = 2;
const KEEP_REVIEWED_DAYS = 10, ONE_DAY = ["injury", "withdrawal", "walkover", "schedule"].map((t) => `'${t}'`).join(", ");
export async function expireSuggestions(db: D1Database, now = Date.now()) {
  const cut = now - SUGGESTION_DAYS * 86400e3, iso = new Date(now).toISOString();
  await db.batch([
    // Rozpoznana wiadomość schodzi z poczekalni, ale zostaje 4 dni: redaktor GPT sprawdza z nią typy na te same drużyny.
    db.prepare(`UPDATE news_items SET status = 'skip' WHERE status = 'pending' AND story IS NOT NULL AND julianday(published_at) < julianday(?) - CASE WHEN suggested_type IN (${ONE_DAY}) THEN 1 ELSE ${SUGGESTION_DAYS} END`).bind(iso),
    db.prepare(`DELETE FROM news_items WHERE status = 'pending' AND julianday(published_at) < julianday(?) - CASE WHEN suggested_type IN (${ONE_DAY}) THEN 1 ELSE ${SUGGESTION_DAYS} END`).bind(iso),
    // Bez daty w kanale liczy się dzień pobrania; ślad zostaje, bo inaczej wpis wróciłby jako nowy.
    db.prepare("UPDATE news_items SET status = 'expired' WHERE status = 'pending' AND julianday(published_at) IS NULL AND fetched_at < ?").bind(cut),
    // Nieprzeczytane przez AI w 3 godziny i odsiane.
    db.prepare("DELETE FROM news_items WHERE (status = 'new' AND fetched_at < ?) OR (status = 'skip' AND fetched_at < CASE WHEN story IS NULL THEN ? ELSE ? END)").bind(now - 3 * 3600e3, now - 86400e3, now - 4 * 86400e3),
    // Treść postów z X znika po 4 dniach, także przy odrzuconych i wykorzystanych; zostaje nasz polski tytuł i link.
    db.prepare("UPDATE news_items SET title = COALESCE(title_pl, 'Post na X'), description = NULL WHERE source_id LIKE 'x-%' AND title <> COALESCE(title_pl, 'Post na X') AND fetched_at < ?").bind(now - 4 * 86400e3),
    db.prepare("DELETE FROM news_items WHERE status NOT IN ('published', 'pending', 'new', 'skip') AND fetched_at < ?").bind(now - KEEP_REVIEWED_DAYS * 86400e3),
  ]);
}

// Dyscyplina sugestii (23.12.2026); dawne wiersze to tenis.
let sportReady = false;
async function ensureSport(db: D1Database) {
  if (sportReady) return;
  const cols = (await db.prepare("PRAGMA table_info(news_items)").all<Row>()).results ?? [];
  if (!cols.some((c) => c.name === "sport")) await db.prepare("ALTER TABLE news_items ADD COLUMN sport TEXT NOT NULL DEFAULT 'tennis'").run();
  // Sieć informatorów (30.12.2026): polski tytuł, waga, klucz wiadomości, lista źródeł, najbliższy mecz i miejsce w kolejce.
  for (const [name, type] of [["title_pl", "TEXT"], ["weight", "INTEGER NOT NULL DEFAULT 1"], ["story", "TEXT"], ["mentions", "TEXT NOT NULL DEFAULT '[]'"], ["soon", "TEXT"], ["score", "INTEGER NOT NULL DEFAULT 0"], ["chosen", "INTEGER NOT NULL DEFAULT 0"], ["ai", "TEXT"]] as const)
    if (!cols.some((c) => c.name === name)) await db.prepare(`ALTER TABLE news_items ADD COLUMN ${name} ${type}`).run();
  if (!cols.some((c) => c.name === "story")) await db.prepare("CREATE INDEX IF NOT EXISTS news_story ON news_items(story, fetched_at)").run();
  // Decyzje redakcji (30.12.2026) zostają na stałe: są przykładami dla redaktora GPT i miarą jego trafności. Koszt liczymy po dniach.
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS news_decisions (item_id TEXT PRIMARY KEY, at INTEGER NOT NULL, actor TEXT, verdict TEXT NOT NULL, reason TEXT, title TEXT NOT NULL, title_pl TEXT, lead TEXT, sport TEXT NOT NULL, topic TEXT NOT NULL, trust TEXT, sources TEXT NOT NULL DEFAULT '[]', weight INTEGER NOT NULL DEFAULT 1, soon TEXT, hours REAL NOT NULL DEFAULT 0, ai TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS news_editor_usage (day TEXT NOT NULL, task TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, input INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, task))"),
  ]);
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

/** Propozycja w panelu: polski tytuł, wszystkie źródła, wiarygodność, najbliższy mecz i kiedy zniknie. */
const queueView = (r: Row) => { const m = JSON.parse(r.mentions || "[]") as Mention[], at = Date.parse(r.published_at ?? "") || Number(r.fetched_at);
  return { title_pl: r.title_pl ?? null, weight: r.weight ?? 1, mentions: m.map(({ source, url, title, by, c }) => ({ source, url, title, by, c })), trust: m.length ? trust(m) : null, soon: r.soon ? JSON.parse(r.soon) : null, expires_at: new Date(at + ttlHours(r.suggested_type) * 3600e3).toISOString() }; };

// ---------- redaktor GPT ----------
const itemOf = (r: Row, now: number): Item => { const m = JSON.parse(r.mentions || "[]") as Mention[], s = r.soon ? JSON.parse(r.soon) as Soon : null; return { title: r.title, title_pl: r.title_pl ?? null, lead: r.description ?? null, sport: r.sport ?? "tennis", topic: topicOf(r.suggested_type), trust: m.length ? trust(m) : null, sources: [...new Set(m.length ? m.map((x) => x.source) : [r.source_name as string])], weight: Number(r.weight) || 1, soon: s && `${s.home} v ${s.away} ${String(s.start_at).slice(0, 16)}`, hours: (now - (Date.parse(r.published_at ?? "") || Number(r.fetched_at))) / 3600e3 }; };
async function decide(db: D1Database, r: Row, verdict: Decision["verdict"], reason: string | null, actor: string, now = Date.now()) {
  const x = itemOf(r, now); if (isX(r)) { x.title = x.title_pl ?? "Post: " + r.source_name; x.lead = null; } // treści postów z X nie trzymamy na stałe (regulamin API)
  await db.prepare("INSERT OR REPLACE INTO news_decisions (item_id, at, actor, verdict, reason, title, title_pl, lead, sport, topic, trust, sources, weight, soon, hours, ai) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(r.id, now, actor, verdict, reason, x.title, x.title_pl, x.lead?.slice(0, 300) ?? null, x.sport, x.topic, x.trust, JSON.stringify(x.sources), x.weight, x.soon, Math.round(x.hours * 10) / 10, r.ai ?? null).run();
}
async function decisions(db: D1Database): Promise<Decision[]> { return ((await db.prepare("SELECT * FROM news_decisions ORDER BY at DESC LIMIT 200").all<Row>()).results ?? []).map((r) => ({ ...r, sources: JSON.parse(r.sources || "[]") }) as unknown as Decision); }
const monthUsd = async (db: D1Database, now = Date.now()) => Number((await db.prepare("SELECT COALESCE(SUM(usd), 0) AS n FROM news_editor_usage WHERE day >= ?").bind(new Date(now).toISOString().slice(0, 7) + "-01").first<{ n: number }>())?.n ?? 0);
const spend = (db: D1Database, task: string, u: Usage, failed: boolean) => db.prepare("INSERT INTO news_editor_usage (day, task, calls, failures, input, cached, output, usd) VALUES (?, ?, 1, ?, ?, ?, ?, ?) ON CONFLICT(day, task) DO UPDATE SET calls = calls + 1, failures = failures + excluded.failures, input = input + excluded.input, cached = cached + excluded.cached, output = output + excluded.output, usd = usd + excluded.usd")
  .bind(new Date().toISOString().slice(0, 10), task, Number(failed), u.input, u.cached, u.output, u.usd).run();
/** Ocena „na sucho”: zapisuje zdanie GPT przy propozycjach. Panel pokazuje je dopiero po decyzji człowieka, żeby mu nie podpowiadać. */
export async function judge(env: Env, now = Date.now()): Promise<{ judged: number; error?: string }> {
  if (!env.OPENAI_API_KEY) return { judged: 0 };
  const db = env.DB, rows = (await db.prepare("SELECT * FROM news_items WHERE status = 'pending' AND ai IS NULL ORDER BY fetched_at LIMIT ?").bind(JUDGE_BATCH).all<Row>()).results ?? [];
  if (!rows.length || (rows.length < 5 && Number(rows[0]!.fetched_at) > now - 15 * 60e3)) return { judged: 0 };
  if (await monthUsd(db, now) >= MONTH_USD) return { judged: 0, error: "gpt:month_limit" };
  const r = await ask(env.OPENAI_API_KEY, judgeBody(rows.map((x) => itemOf(x, now)), await decisions(db))), v = r.text ? parseVerdicts(r.text, rows.length) : new Map<number, Verdict>();
  await spend(db, "judge", r.usage, !v.size); if (!v.size) return { judged: 0, error: "gpt:" + (r.error ?? "bad_format") };
  await db.batch([...v].map(([i, x]) => db.prepare("UPDATE news_items SET ai = ? WHERE id = ? AND ai IS NULL").bind(JSON.stringify({ ...x, model: EDITOR.model }), rows[i]!.id)));
  return { judged: v.size };
}

const isX = (r: Row) => String(r.source_id ?? "").startsWith("x-");
type Tick = { x?: number; feeds: number; items: number; new: number; sorted: number; kept: number; merged: number; judged?: number; errors: string[] };
/**
 * Zegar sieci informatorów: co minutę czyta najwyżej 8 kanałów, które czekają najdłużej, więc każdy szybki kanał wypada co ok. 5–6 minut.
 * Alarm obiektu zamiast crona: darmowy plan ma limit cronów na konto. Stan kanałów jest w jednym wpisie obiektu, a nie w D1, żeby nie zużywać dziennego limitu zapisów.
 */
export class NewsClock extends DurableObject<Env> {
  async start() { if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 1000); }
  async alarm() {
    await this.ctx.storage.setAlarm(Date.now() + 60e3); // najpierw następny termin: błąd odczytu nie zatrzyma zegara
    try { const r = await this.tick(); if (r.new || r.sorted || r.judged || r.errors.length) console.log(JSON.stringify({ event: "news_tick", ...r })); } catch (e) { console.error(JSON.stringify({ event: "news_tick_failed", message: String((e as Error)?.message ?? e).slice(0, 200) })); }
  }
  async pull(): Promise<Tick> { await this.start(); return this.tick(40, true); }

  private busy = false;
  private rest = 0;
  private async tick(limit = PER_TICK, force = false): Promise<Tick> {
    const out: Tick = { feeds: 0, items: 0, new: 0, sorted: 0, kept: 0, merged: 0, errors: [] };
    if (this.busy) return { ...out, errors: ["busy"] }; this.busy = true; // przycisk w panelu w chwili, gdy działa alarm
    try { return await this.read(out, limit, force); } finally { this.busy = false; }
  }
  private async read(out: Tick, limit: number, force: boolean): Promise<Tick> {
    const db = this.env.DB, now = Date.now(); await ensureSport(db);
    const states = (await this.ctx.storage.get<States>("feeds")) ?? {}, feeds = due(states, now, limit, force), rows: D1PreparedStatement[] = [];
    await Promise.all(feeds.map(async (feed) => {
      const s = states[feed.id];
      try {
        const r = await fetch(feed.url, { signal: AbortSignal.timeout(12e3), cf: { cacheTtl: 240 }, headers: { accept: "application/rss+xml, application/xml, text/xml", "user-agent": "OwltipsNews/1 (+https://owltips.app)", ...(s?.etag ? { "if-none-match": s.etag } : {}), ...(s?.modified ? { "if-modified-since": s.modified } : {}) } } as RequestInit);
        if (r.status !== 200 && r.status !== 304) { out.errors.push(`${feed.id}:${r.status}`); states[feed.id] = afterFail(s, r.status, now); await r.body?.cancel(); return; }
        out.feeds++; const next = now + feed.every * 60e3;
        if (r.status === 304) { states[feed.id] = { ...s!, next, fails: 0, ok: now }; return; }
        const all = parseFeed((await r.text()).slice(0, 900_000)), n = fresh(all.filter((i) => rightSport(i.link, feed.sport) && !offTopic(feed.id, i.link)), s, now); out.items += all.length; if (!all.length) out.errors.push(`${feed.id}:empty`);
        states[feed.id] = { next, fails: 0, ok: now, seen: n.seen, ...(r.headers.get("etag") ? { etag: r.headers.get("etag")! } : {}), ...(r.headers.get("last-modified") ? { modified: r.headers.get("last-modified")! } : {}) };
        for (const i of n.items) rows.push(db.prepare("INSERT OR IGNORE INTO news_items (id, source_id, source_name, url, title, description, published_at, fetched_at, status, suggested_type, candidates, sport) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', NULL, '[]', ?)")
          .bind(await itemId(i.link), feed.id, feed.name, i.link, i.title, i.description, i.published_at, now, feed.sport));
      } catch (e) { out.errors.push(`${feed.id}:${String((e as Error)?.name ?? e).slice(0, 40)}`); states[feed.id] = afterFail(s, 0, now); }
    }));
    if (feeds.length) await this.ctx.storage.put("feeds", states);
    if (this.env.X_BEARER_TOKEN) try { rows.push(...await this.insiders(this.env.X_BEARER_TOKEN, out, now)); } catch (e) { out.errors.push("x:" + String((e as Error)?.name ?? e).slice(0, 40)); }
    if (rows.length) out.new = (await db.batch(rows)).reduce((n, x) => n + (x.meta?.changes ?? 0), 0);
    for (let i = 0; i < (force ? 3 : 1); i++) if (!(await this.sort(out, now, force))) break;
    // Po odmowie (zły klucz, brak środków) kwadrans przerwy, żeby nie pytać co minutę.
    if (!force && now >= this.rest) { const g = await judge(this.env, now); if (g.judged) out.judged = g.judged; if (g.error) { out.errors.push(g.error); this.rest = now + 15 * 60e3; } }
    return out;
  }

  /** Posty insiderów. Stan zapisujemy zaraz po odpowiedzi, bo jest też licznikiem wydatków. */
  private async insiders(token: string, out: Tick, now: number): Promise<D1PreparedStatement[]> {
    const had = await this.ctx.storage.get<XState>("x"), s = roll(had, now), rows: D1PreparedStatement[] = []; if ((s.rest ?? 0) > now) return rows;
    if (!s.checked) { try { await xCheck(token, s, now); } finally { await this.ctx.storage.put("x", s); } if (s.error) out.errors.push(s.error); console.log(JSON.stringify({ event: "x_check", error: s.error, refused: s.refused, week: s.week })); return rows; }
    for (const g of dueGroups(s, now)) {
      const list = await xRead(token, s, g, now); await this.ctx.storage.put("x", s); if (s.error) { out.errors.push(s.error); break; }
      for (const t of list) { if (keepPost(t.text) !== "concrete") continue; const link = `https://x.com/${t.person.user}/status/${t.id}`, i = xItem(t.text); s.kept++; out.x = (out.x ?? 0) + 1;
        rows.push(this.env.DB.prepare("INSERT OR IGNORE INTO news_items (id, source_id, source_name, url, title, description, published_at, fetched_at, status, suggested_type, candidates, sport) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', NULL, '[]', ?)").bind(await itemId(link), t.person.id, t.person.name + " (X)", link, i.title, i.description, t.at, now, t.person.sport)); }
      if (list.length) await this.ctx.storage.put("x", s);
    }
    return rows;
  }
  /** Stan insiderów dla panelu: bez klucza null. */
  async xStatus() { if (!this.env.X_BEARER_TOKEN) return null; const s = roll(await this.ctx.storage.get<XState>("x"), Date.now()); return { posts: s.posts, kept: s.kept, usd: Math.round(s.usd * 1000) / 1000, usd_cap: MONTH_CAP_USD, error: s.error ?? null, refused: PEOPLE.filter((x) => s.refused?.includes(x.id)).map((x) => x.name), week: PEOPLE.filter((x) => s.week?.[x.id] !== undefined).map((x) => ({ name: x.name, posts: s.week![x.id] })) }; }

  /** Jedna porcja nieprzeczytanych nagłówków. Czekamy, aż uzbiera się 6 albo minie 4 minuty: jedno zapytanie na porcję kosztuje mniej niż osobne. */
  private async sort(out: Tick, now: number, force: boolean): Promise<boolean> {
    const db = this.env.DB, rows = (await db.prepare("SELECT * FROM news_items WHERE status = 'new' ORDER BY fetched_at LIMIT ?").bind(SORT_BATCH).all<Row>()).results ?? [];
    if (!rows.length || (!force && rows.length < 6 && Number(rows[0]!.fetched_at) > now - 4 * 60e3)) return false;
    const raw = rows.map((r): Raw & { source_id: string } => ({ id: r.id, source_id: r.source_id, sport: r.sport, source: r.source_name, title: r.title, description: r.description }));
    const answer = await this.env.AI?.generate({ task: "news_sort", system: SORT_SYSTEM, user: sortPrompt(raw), max_tokens: 2000, temperature: 0.1 }).catch((e) => ({ ok: false, text: undefined, error: String(e).slice(0, 80) }));
    let read = answer?.ok && answer.text ? parseSort(answer.text, raw) : null;
    if (!read) { // AI nie odpowiada albo skończył się jej dzienny limit: po 20 minutach dawne reguły, a czego nie rozumieją, przepada po 3 godzinach
      out.errors.push("ai:" + (answer?.error ?? "bad_format")); const late = raw.filter((_, i) => Number(rows[i]!.fetched_at) < now - 20 * 60e3), keep = late.flatMap((r) => { const x = byRules(r); return x ? [x] : []; });
      if (!keep.length) return false; read = { keep, drop: [] };
    }
    // Post insidera: autora znamy, dokonany transfer nie jest plotką, a plotka odpada (właściciel, 30.12.2026, 10:01).
    const post = new Map(rows.filter(isX).map((r) => [r.id as string, r]));
    if (post.size) { const all = read.keep; read = { keep: all.flatMap((s) => { const r = post.get(s.id); if (!r) return [s]; if (s.certainty === "rumour" && !isDone(r.title + " " + (r.description ?? ""))) return []; return [{ ...s, by: String(r.source_name).replace(" (X)", ""), certainty: s.certainty === "rumour" ? "media" as const : s.certainty }]; }), drop: read.drop }; read.drop.push(...all.filter((s) => !read!.keep.some((k) => k.id === s.id)).map((s) => s.id)); }
    out.sorted += read.keep.length + read.drop.length; if (!read.keep.length && !read.drop.length) return false;
    if (read.drop.length) await db.prepare(`UPDATE news_items SET status = 'skip' WHERE id IN (${read.drop.map(() => "?").join(",")})`).bind(...read.drop).run();
    if (read.keep.length) { const [soon, events] = await Promise.all([this.soon(), read.keep.some((x) => x.sport === "tennis") ? upcoming(this.env) : []]); for (const s of read.keep) await this.place(s, rows.find((r) => r.id === s.id)!, soon, events, out, now); await this.trim(); }
    return true;
  }
  private async soon(): Promise<Soon[]> { try { const o = await this.env.PUBLIC_SNAPSHOTS.get("news/upcoming.json"); return o ? (JSON.parse(await o.text()) as { items: Soon[] }).items ?? [] : []; } catch { return []; } }

  /** Nowa wiadomość albo kolejne źródło tej, która już czeka. */
  private async place(s: Sorted, r: Row, soon: Soon[], events: Awaited<ReturnType<typeof upcoming>>, out: Tick, now: number) {
    const db = this.env.DB, key = storyKey(s), me: Mention = { id: r.id, source: r.source_name, url: r.url, title: isX(r) ? s.title_pl ?? "Post na X" : r.title, by: s.by, at: r.published_at, c: s.certainty };
    const old = key ? await db.prepare("SELECT * FROM news_items WHERE story = ? AND id <> ? AND fetched_at > ? AND status IN ('pending', 'used', 'published', 'rejected') ORDER BY status = 'pending' DESC, fetched_at DESC LIMIT 1").bind(key, r.id, now - 48 * 3600e3).first<Row>() : null;
    if (old) {
      const had = JSON.parse(old.mentions || "[]") as Mention[];
      if (old.status === "pending") {
        const m = [...had, me].slice(-8), weight = Math.max(Number(old.weight) || 1, s.weight), better = trust(m) !== trust(had) && s.certainty !== "rumour", near = old.soon ? JSON.parse(old.soon) : nextMatch(s, soon, now); // drużynę mogło podać dopiero drugie źródło
        await db.batch([db.prepare("UPDATE news_items SET mentions = ?, weight = ?, soon = ?, score = ?, title_pl = ?, published_at = ?, ai = CASE WHEN ? THEN NULL ELSE ai END WHERE id = ?").bind(JSON.stringify(m), weight, near && JSON.stringify(near), score(weight, m, Boolean(near || (old.candidates && old.candidates !== "[]"))), (better && s.title_pl) || old.title_pl || s.title_pl, better ? r.published_at ?? old.published_at : old.published_at, Number(better), old.id),
          db.prepare("UPDATE news_items SET status = 'skip' WHERE id = ?").bind(r.id)]);
        out.merged++; return;
      }
      // Odrzucona albo wykorzystana wiadomość nie wraca. Wyjątek: była plotką, a teraz jest potwierdzona.
      if (s.certainty === "rumour" || trust(had) !== "unconfirmed") { await db.prepare("UPDATE news_items SET status = 'skip' WHERE id = ?").bind(r.id).run(); out.merged++; return; }
    }
    const match = nextMatch(s, soon, now), found = s.sport === "tennis" ? matchEvents({ title: r.title, description: r.description ?? "" }, events) : [];
    await db.prepare("UPDATE news_items SET status = 'pending', suggested_type = ?, sport = ?, title_pl = ?, weight = ?, story = ?, mentions = ?, soon = ?, score = ?, candidates = ? WHERE id = ?")
      .bind(s.type, s.sport, s.title_pl, s.weight, key, JSON.stringify([me]), match && JSON.stringify(match), score(s.weight, [me], Boolean(match || found.length)), JSON.stringify(found), r.id).run(); out.kept++;
  }
  private async trim() {
    const rows = (await this.env.DB.prepare("SELECT id, sport, score, published_at, fetched_at FROM news_items WHERE status = 'pending' AND chosen = 0").all<Row>()).results ?? [], over = overflow(rows.map((r) => ({ id: r.id, sport: r.sport, score: aged(Number(r.score), Date.parse(r.published_at ?? "") || Number(r.fetched_at), Date.now()), at: Number(r.fetched_at) })));
    if (over.length) await this.env.DB.prepare(`UPDATE news_items SET status = 'skip' WHERE id IN (${over.slice(0, 90).map(() => "?").join(",")})`).bind(...over.slice(0, 90)).run();
  }
}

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
  source_items: JSON.parse(r.source_items || "[]"), status: r.status, category: r.category ?? null, topic: isTopic(r.topic) ? r.topic : "general", unconfirmed: r.unconfirmed === 1, cover_credit: r.cover_credit ? JSON.parse(r.cover_credit) : null,
  publish_at: r.publish_at ? new Date(r.publish_at).toISOString() : null, published_at: r.published_at ? new Date(r.published_at).toISOString() : null,
  updated_at: new Date(r.updated_at).toISOString(), read_min: readMinutes(r.body_md), ...(full ? { body_md: r.body_md, ai_model: r.ai_model } : {}),
});
const postItem = (r: Row): Row => { const p = postView(r, false); return {
  id: p.id, kind: "post", slug: p.slug, type: "post", type_label: "News", title: p.title, summary: p.lead, lead: p.lead,
  cover_key: p.cover_key, cover_alt: p.cover_alt, category: p.category, topic: p.topic, unconfirmed: p.unconfirmed, tags: p.tags, read_min: p.read_min, source: p.source_items[0]?.source ?? "Owltips", url: p.source_items[0]?.url ?? null,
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
    // Oznaczenie „Niepotwierdzone” (30.12.2026). Cofnięcie: ALTER TABLE news_posts DROP COLUMN unconfirmed.
    if (!cols.some((c) => c.name === "unconfirmed")) await this.env.DB.prepare("ALTER TABLE news_posts ADD COLUMN unconfirmed INTEGER NOT NULL DEFAULT 0").run();
    this.postsReady = true;
  }

  async itemsByIds(ids: string[]) {
    const list = (Array.isArray(ids) ? ids : []).filter((x) => /^[0-9a-f]{24}$/.test(String(x))).slice(0, 5);
    if (!list.length) return { ok: true, items: [] };
    const rows = (await this.env.DB.prepare(`SELECT * FROM news_items WHERE id IN (${list.map(() => "?").join(",")})`).bind(...list).all<Row>()).results ?? [];
    // Opisy z pozostałych źródeł tej samej wiadomości: bez nich AI widziało tylko ich tytuły.
    const more = [...new Set(rows.flatMap((r) => (JSON.parse(r.mentions || "[]") as Mention[]).map((m) => m.id)))].filter((x) => /^[0-9a-f]{24}$/.test(x) && !list.includes(x)).slice(0, 20);
    const text = new Map(more.length ? ((await this.env.DB.prepare(`SELECT id, description FROM news_items WHERE id IN (${more.map(() => "?").join(",")})`).bind(...more).all<Row>()).results ?? []).map((r) => [r.id, r.description]) : []);
    return { ok: true, items: rows.map((r) => ({ id: r.id, sport: r.sport ?? "tennis", source: r.source_name, url: r.url, title: r.title, description: r.description, published_at: r.published_at, candidates: JSON.parse(r.candidates || "[]"), mentions: (JSON.parse(r.mentions || "[]") as Mention[]).map((m) => ({ ...m, description: text.get(m.id) ?? null })), trust: r.mentions && r.mentions !== "[]" ? trust(JSON.parse(r.mentions)) : null })) };
  }

  /** Inne wpisy z kanałów o tej samej osobie z 3 dni, także odłożone. Samo nazwisko nie wystarcza: musi paść imię albo klub. */
  async aboutPerson(person: string, club: string | null, sport: string, skip: string[]) {
    const n = fold(String(person)).split(" ").filter(Boolean), last = n[n.length - 1] ?? "", team = fold(String(club ?? "")).split(" ").filter((w: string) => w.length > 3); if (n.length < 2 || last.length < 4) return { ok: true, items: [] };
    const raw = String(person).trim().split(/\s+/).pop()!, rows = (await this.env.DB.prepare("SELECT id, source_name, url, title, description, published_at FROM news_items WHERE sport = ? AND fetched_at > ? AND source_id NOT LIKE 'x-%' AND (title LIKE ? OR title LIKE ?) ORDER BY fetched_at DESC LIMIT 30").bind(String(sport), Date.now() - 3 * 86400e3, "%" + raw + "%", "%" + last + "%").all<Row>()).results ?? [];
    return { ok: true, items: rows.filter((r) => { const t = " " + fold(r.title + " " + (r.description ?? "")) + " "; return !skip.includes(r.id) && t.includes(" " + last + " ") && (t.includes(" " + n[0] + " ") || team.some((w: string) => t.includes(" " + w + " "))); }).slice(0, 4).map((r) => ({ id: r.id, source: r.source_name, url: r.url, title: r.title, description: r.description, published_at: r.published_at })) };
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
      await this.env.DB.prepare(`UPDATE news_posts SET slug=?, title=?, lead=?, body_md=?, seo_title=?, meta_description=?, tags=?, cover_alt=?, event_id=?, match_label=?, source_items=?, ai_model=COALESCE(?, ai_model), category=?, topic=?, unconfirmed=?, cover_credit=?, updated_at=? WHERE id=?`)
        .bind(p.slug, p.title, p.lead, p.body_md, p.seo_title, p.meta_description, JSON.stringify(p.tags), p.cover_alt, p.event_id, p.match_label, JSON.stringify(p.source_items), p.ai_model, p.category, p.topic, Number(p.unconfirmed), p.cover_credit && JSON.stringify(p.cover_credit), now, id).run();
    } else {
      id = crypto.randomUUID();
      await this.env.DB.prepare(`INSERT INTO news_posts (id, slug, title, lead, body_md, seo_title, meta_description, tags, cover_alt, event_id, match_label, source_items, ai_model, category, topic, unconfirmed, cover_credit, status, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`)
        .bind(id, p.slug, p.title, p.lead, p.body_md, p.seo_title, p.meta_description, JSON.stringify(p.tags), p.cover_alt, p.event_id, p.match_label, JSON.stringify(p.source_items), p.ai_model, p.category, p.topic, Number(p.unconfirmed), p.cover_credit && JSON.stringify(p.cover_credit), actor, now, now).run();
      // Źródła wykorzystane we wpisie znikają z kolejki („used”).
      const ids = p.source_items.map((s) => s.id).filter((x) => /^[0-9a-f]{24}$/.test(x));
      if (ids.length) { await ensureSport(this.env.DB); for (const r of (await this.env.DB.prepare(`SELECT * FROM news_items WHERE status = 'pending' AND id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<Row>()).results ?? []) await decide(this.env.DB, r, "publish", null, actor, now); }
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
    // Szkic schowany bez publikacji nie jest już przykładem „do publikacji”.
    const from = on && !seen ? (JSON.parse(r.source_items || "[]") as { id?: string }[]).map((s) => String(s.id ?? "")).filter((x) => /^[0-9a-f]{24}$/.test(x)).slice(0, 10) : [];
    if (from.length) { await ensureSport(this.env.DB); await this.env.DB.prepare(`DELETE FROM news_decisions WHERE verdict = 'publish' AND item_id IN (${from.map(() => "?").join(",")})`).bind(...from).run(); }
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

  private clock() { return this.env.CLOCK?.get(this.env.CLOCK.idFromName("main")); }
  /** Porządki i odczyt kanałów od razu. Wywoływane przez bota po każdej partii kursów i przyciskiem w panelu; na co dzień kanały czyta NewsClock. */
  async collect() {
    await this.posts(); await ensureSport(this.env.DB); await expireSuggestions(this.env.DB);
    await this.env.DB.prepare("DELETE FROM news_reads WHERE day < ?").bind(new Date(Date.now() - 60 * 86400e3).toISOString().slice(0, 10)).run();
    const summary = (await this.clock()?.pull()) ?? { feeds: 0, items: 0, new: 0, errors: ["clock_missing"] };
    console.log(JSON.stringify({ event: "news_collected", ...summary })); return summary;
  }

  async listQueue(status = "pending", limit = 50, sport: string | null = null) {
    const st = ["pending", "published", "rejected"].includes(status) ? status : "pending";
    await ensureSport(this.env.DB);
    if (st === "pending") { await expireSuggestions(this.env.DB); await this.clock()?.start().catch(() => null); }
    const only = SPORTS.find((x) => x === sport) ?? null;
    const rows = (await this.env.DB.prepare(`SELECT * FROM news_items WHERE status = ? AND (? IS NULL OR sport = ?) ORDER BY chosen DESC, score DESC, COALESCE(published_at, '') DESC, fetched_at DESC LIMIT ?`).bind(st, only, only, Math.min(200, Math.max(1, limit))).all<Row>()).results ?? [], now = Date.now();
    if (st === "pending") { const place = (r: Row) => aged(Number(r.score), Date.parse(r.published_at ?? "") || Number(r.fetched_at), now); rows.sort((a, b) => Number(b.chosen ?? 0) - Number(a.chosen ?? 0) || place(b) - place(a)); }
    const counts = Object.fromEntries(((await this.env.DB.prepare("SELECT sport, COUNT(*) AS n FROM news_items WHERE status = ? GROUP BY sport").bind(st).all<Row>()).results ?? []).map((r) => [r.sport, r.n]));
    return { ok: true, counts, editor: await this.editorStats(), x: await Promise.resolve(this.clock()?.xStatus()).catch(() => null), items: rows.map((r) => ({ ...publicView(r), chosen: Number(r.chosen ?? 0) === 1, sport: r.sport ?? "tennis", status: r.status, description: r.description && String(r.description).slice(0, 400), suggested_type: r.suggested_type, topic: topicOf(r.suggested_type), candidates: JSON.parse(r.candidates || "[]"), ...queueView(r) })) };
  }

  /** Ile decyzji już mamy, jak często GPT zdecydowałby tak samo i ile kosztował w tym miesiącu. */
  private async editorStats() {
    const db = this.env.DB, d = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(verdict = 'publish'), 0) AS publish, COALESCE(SUM(ai IS NOT NULL), 0) AS judged, COALESCE(SUM(json_extract(ai, '$.verdict') = verdict), 0) AS agree, COALESCE(SUM(json_extract(ai, '$.verdict') = 'publish'), 0) AS ai_publish, COALESCE(SUM(json_extract(ai, '$.verdict') = 'publish' AND verdict = 'publish'), 0) AS both FROM news_decisions").first<Row>();
    return { on: Boolean(this.env.OPENAI_API_KEY), model: EDITOR.model, decisions: Number(d?.n ?? 0), publish: Number(d?.publish ?? 0), judged: Number(d?.judged ?? 0), agree: Number(d?.agree ?? 0), ai_publish: Number(d?.ai_publish ?? 0), both: Number(d?.both ?? 0), usd: Math.round(await monthUsd(db) * 1e5) / 1e5, usd_cap: MONTH_USD };
  }
  /** „Nadaje się”: decyzja jest zapisana, a propozycja czeka na górze listy i nie wypada przez limit miejsc. Drugie kliknięcie cofa. */
  async choose(id: string, on: boolean, actor: string) {
    await ensureSport(this.env.DB); const db = this.env.DB, r = await db.prepare("SELECT * FROM news_items WHERE id = ? AND status = 'pending'").bind(String(id)).first<Row>(); if (!r) return { ok: false, error: "not_found" };
    await db.prepare("UPDATE news_items SET chosen = ? WHERE id = ?").bind(Number(on), r.id).run();
    if (on) await decide(db, r, "publish", null, actor); else await db.prepare("DELETE FROM news_decisions WHERE item_id = ?").bind(r.id).run();
    return { ok: true, chosen: on, ai: on && r.ai ? JSON.parse(r.ai) : null, editor: await this.editorStats() };
  }
  /** Drugie AI porównuje szkic z danymi źródeł. Bez klucza, po limicie i po błędzie oddaje null: zostaje szkic. */
  async checkText(draft: Draft, sources: { source: string; title: string; description?: string; unconfirmed?: boolean }[]) {
    const key = this.env.OPENAI_API_KEY, d = { title: String(draft?.title ?? ""), lead: String(draft?.lead ?? ""), body_md: String(draft?.body_md ?? "") }; if (!key || !d.body_md || !Array.isArray(sources) || !sources.length) return { ok: false, error: "off" };
    await ensureSport(this.env.DB); if (await monthUsd(this.env.DB) >= MONTH_USD) return { ok: false, error: "month_limit" };
    const r = await ask(key, checkBody(d, sources)), out = r.text ? parseChecked(r.text, d, JSON.stringify(sources)) : null; await spend(this.env.DB, "check", r.usage, !out);
    if (!out) { console.log(JSON.stringify({ event: "news_check_failed", error: r.error ?? "bad_format" })); return { ok: false, error: r.error ?? "bad_format" }; }
    return { ok: true, ...out };
  }

  // ---------- redaktor GPT przy typach ----------
  /** Czy redaktor działa i ile kosztował w tym miesiącu (newsy i typy razem). */
  async gptStatus() { await ensureSport(this.env.DB); return { on: Boolean(this.env.OPENAI_API_KEY), model: EDITOR.model, usd: Math.round(await monthUsd(this.env.DB) * 1e5) / 1e5, usd_cap: MONTH_USD }; }
  /** Newsy o drużynach z propozycji, bez pytania AI. */
  async tipNews(tips: Pick<TipIn, "id" | "sport" | "home" | "away" | "label">[]): Promise<Record<string, TipNews[]>> {
    await ensureSport(this.env.DB); const list = (Array.isArray(tips) ? tips : []).slice(0, 60), sports = SPORTS.filter((s) => list.some((t) => t.sport === s)), now = Date.now(); if (!sports.length) return {};
    const rows = (await this.env.DB.prepare(`SELECT sport, title, title_pl, description, source_name, url, published_at, fetched_at, mentions FROM news_items WHERE story IS NOT NULL AND fetched_at > ? AND status <> 'new' AND sport IN (${sports.map(() => "?").join(",")}) ORDER BY fetched_at DESC LIMIT 800`).bind(now - 4 * 86400e3, ...sports).all<Row>()).results ?? [];
    const news = rows.map((r): NewsRow => { const m = JSON.parse(r.mentions || "[]") as Mention[]; return { sport: r.sport, title: r.title, title_pl: r.title_pl, description: r.description, source: r.source_name, url: r.url, at: r.published_at, trust: m.length ? trust(m) : null, fetched: Number(r.fetched_at) }; });
    return Object.fromEntries(list.map((t) => [t.id, newsFor(t, news, now)]));
  }
  /** Opinia o propozycjach typów. Bez klucza, po miesięcznym limicie i po błędzie: pusta. */
  async judgeTips(tips: TipIn[], decided: TipDecision[]): Promise<{ verdicts: Record<string, TipVerdict>; error?: string }> {
    const key = this.env.OPENAI_API_KEY, list = (Array.isArray(tips) ? tips : []).slice(0, 30); if (!key || !list.length) return { verdicts: {} };
    await ensureSport(this.env.DB); if (await monthUsd(this.env.DB) >= MONTH_USD) return { verdicts: {}, error: "month_limit" };
    const r = await ask(key, tipBody(list, decided ?? [])), v = r.text ? parseTips(r.text, list.length) : new Map<number, TipVerdict>(); await spend(this.env.DB, "tips", r.usage, !v.size);
    return { verdicts: Object.fromEntries([...v].map(([i, x]) => [list[i]!.id, x])), ...(v.size ? {} : { error: r.error ?? "bad_format" }) };
  }

  async review(id: string, input: Record<string, any>, reviewer: string) {
    if (input?.decision === "choose" || input?.decision === "unchoose") return this.choose(id, input.decision === "choose", reviewer);
    const v = validateReview(input);
    if (!v.ok) return v;
    const row = await this.env.DB.prepare("SELECT * FROM news_items WHERE id = ?").bind(id).first<Row>();
    if (!row) return { ok: false, error: "not_found" };
    const candidates = JSON.parse(row.candidates || "[]") as Array<{ event_id: string; label: string; event_start: string | null }>;
    const chosen = v.event_id ? candidates.find((c) => c.event_id === v.event_id) ?? { event_id: v.event_id, label: String(input.match_label ?? "").slice(0, 160) || null, event_start: null } : null;
    await this.env.DB.prepare(`UPDATE news_items SET status = ?, type = ?, summary = ?, event_id = ?, match_label = ?, event_start = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`)
      .bind(v.decision === "publish" ? "published" : "rejected", v.type, v.decision === "publish" ? v.summary : null,
        chosen?.event_id ?? null, chosen?.label ?? null, chosen?.event_start ?? null, reviewer, Date.now(), id).run();
    await ensureSport(this.env.DB); await decide(this.env.DB, row, v.decision, v.decision === "reject" && isReason(input.reason) ? input.reason : null, reviewer);
    const updated = await this.env.DB.prepare("SELECT * FROM news_items WHERE id = ?").bind(id).first<Row>();
    return { ok: true, item: updated ? publicView(updated) : null, published: v.decision === "publish", ai: row.ai ? JSON.parse(row.ai) : null, editor: await this.editorStats() };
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
