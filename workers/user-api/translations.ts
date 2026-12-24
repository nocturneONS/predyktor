// Tłumaczenia dla strony (24.12.2026). Uzupełniane po publikacji w panelu i po każdej partii kursów; odczyt nakłada je na polskie dane.
// Brak tłumaczenia (kontrola, limit AI, świeży wpis) = oryginał, nigdy błąd.
import { LANGUAGES, isLang, overlay, postFields, sourceHash, clean, type Fields, type Stored } from "../shared/translate";

export interface TranslateBinding {
  translations?(kind: string, refs: string[], lang: string): Promise<Stored[]>;
  translateMissing?(kind: string, items: { ref: string; fields: Fields }[], lang: string): Promise<Record<string, unknown>>;
  saveTranslation?(kind: string, ref: string, lang: string, source: Fields, fields: Fields): Promise<{ ok: boolean; error?: string }>;
}
interface NewsReader { published(limit: number, eventId: string | null): Promise<any>; listPosts(status: string, limit: number): Promise<any>; getPost(id: string): Promise<any> }
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;

const langOf = (url: URL) => { const l = url.searchParams.get("lang"); return isLang(l) ? l : null; };
async function stored(ai: TranslateBinding | undefined, kind: string, refs: string[], lang: string): Promise<Map<string, Stored>> {
  if (!ai?.translations || !refs.length) return new Map();
  try { return new Map((await ai.translations(kind, refs, lang)).map((s) => [s.ref, s])); }
  catch (e) { console.error(JSON.stringify({ event: "translations_read_failed", kind, message: String((e as Error)?.message ?? e).slice(0, 160) })); return new Map(); }
}

/** Lista newsów nie ma treści wpisu, więc nie liczy odcisku; nieaktualne tłumaczenia kasuje translateMissing. */
export async function localizeNews(ai: TranslateBinding | undefined, url: URL, result: any): Promise<any> {
  const lang = langOf(url), items: any[] = result?.items ?? []; if (!lang || !items.length) return result;
  const of = (post: boolean) => stored(ai, post ? "post" : "news", items.filter((i) => (i.kind === "post") === post).map((i) => String(i.id)), lang), [posts, news] = await Promise.all([of(true), of(false)]);
  return { ...result, items: items.map((i) => {
    const f = (i.kind === "post" ? posts : news).get(String(i.id))?.fields; if (!f) return i;
    return i.kind === "post" ? { ...i, title: f.title ?? i.title, lead: f.lead ?? i.lead, summary: f.lead ?? i.summary, cover_alt: f.cover_alt ?? i.cover_alt, lang } : { ...i, summary: f.summary ?? i.summary, lang };
  }) };
}
export async function localizePost(ai: TranslateBinding | undefined, url: URL, post: any): Promise<any> {
  const lang = langOf(url); if (!lang) return post;
  const s = (await stored(ai, "post", [String(post.id)], lang)).get(String(post.id)), out = overlay(post, postFields(post), s); return out === post ? post : { ...out, lang };
}
export async function localizeTips<T extends Record<string, any>>(ai: TranslateBinding | undefined, url: URL, tips: T[]): Promise<T[]> {
  const lang = langOf(url); if (!lang) return tips;
  const m = await stored(ai, "tip", tips.filter((t) => t.analysis).map((t) => String(t.id)), lang);
  return tips.map((t) => overlay(t, { analysis: t.analysis }, m.get(String(t.id))));
}

export async function refreshTranslations(ai: TranslateBinding | undefined, news: NewsReader | undefined, sql: Sql | null): Promise<Record<string, unknown>> {
  if (!ai?.translateMissing) return { skipped: "not_configured" };
  const work: [string, { ref: string; fields: Fields }[]][] = [], out: Record<string, unknown> = {};
  if (news) {
    const ids = (await Promise.all(["published", "scheduled"].map((s) => news.listPosts(s, 20)))).flatMap((r) => (r?.posts ?? []).map((p: any) => String(p.id)));
    const posts = (await Promise.all(ids.map((id) => news.getPost(id)))).filter((r) => r?.ok).map((r) => ({ ref: String(r.post.id), fields: clean(postFields(r.post)) }));
    work.push(["post", posts], ["news", ((await news.published(40, null))?.items ?? []).filter((i: any) => i.kind !== "post" && i.summary).map((i: any) => ({ ref: String(i.id), fields: clean({ summary: i.summary }) }))]);
  }
  if (sql) work.push(["tip", (await sql`SELECT id::text, analysis_text FROM public.published_tips WHERE status = 'published' AND analysis_text IS NOT NULL ORDER BY published_at DESC LIMIT 40`).map((r) => ({ ref: String(r.id), fields: clean({ analysis: r.analysis_text }) }))]);
  // Języki równolegle: po kliknięciu „Opublikuj” serwer ma ok. 30 s na dokończenie pracy w tle.
  await Promise.all(Object.keys(LANGUAGES).map(async (lang) => {
    for (const [kind, items] of work) if (items.length) out[lang + ":" + kind] = await ai.translateMissing!(kind, items, lang).catch((e: unknown) => ({ error: String((e as Error)?.message ?? e).slice(0, 120) }));
  }));
  return out;
}
/** Zmiana w panelu, po której mogło przybyć coś do przetłumaczenia. */
export const touchesTranslations = (method: string, path: string) => method !== "GET" && /^\/admin\/(?:news|tips|picks|sport|rules)(?:\/|$)/.test(path) && !/\/(?:translation|cover|collect)$/.test(path);

/** GET/PUT /admin/news/posts/:id/translation?lang=en: podgląd i poprawka tłumaczenia wpisu. */
export async function postTranslation(ai: TranslateBinding | undefined, method: string, lang: string | null, post: any, body: Record<string, any> | null): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!isLang(lang) || !ai?.translations || !ai.saveTranslation) return { status: 400, body: { error: "unknown_language" } };
  const source = clean(postFields(post));
  if (method === "PUT") {
    const f = body?.fields; if (!f || typeof f !== "object" || Array.isArray(f)) return { status: 400, body: { error: "invalid_translation" } };
    const r = await ai.saveTranslation("post", String(post.id), lang, source, clean(f)); if (!r.ok) return { status: 400, body: { error: r.error } };
  }
  const s = (await ai.translations("post", [String(post.id)], lang))[0], current = !!s && s.hash === sourceHash(source);
  return { status: 200, body: { ok: true, lang, keys: Object.keys(source), fields: current ? s.fields : null, edited: current && s.edited } };
}
