// Panel admina — silnik AI (22.12.2026). Szkice analiz typów z Workers AI (predyktor-ai, RPC AiRpc).
//   GET  /admin/ai/settings                 model, dostępne modele, zużycie
//   PUT  /admin/ai/settings {model}         zmiana modelu (gemma | mistral)
//   POST /admin/ai/tip-analysis {proposal_id} | {rule_id} (propozycja z reguł spadków) | {event_id, market_key, selection_key, line_value?, odds?, provider?}
//   POST /admin/ai/edit {action, text, title?, body?, source_ids?}      zaznaczony tekst: popraw, skróć, rozwiń, zmień ton
//   POST /admin/ai/cover {title, lead?, body?, category?, hint?, avoid?, quality?, mode?}  zdjęcie główne: Wikimedia Commons albo obraz AI
//   POST /admin/ai/cover-card {title, lead?, body?, category?, hint?} albo {template, person?, club?, other?, category?}  dane i zdjęcia do grafiki z szablonu
//                             {command, state}  zmiana grafiki opisana zwykłym zdaniem: wracają tylko pola do zmiany
//   POST /admin/ai/x-post {title, lead?, body, unconfirmed?}                          post na X po angielsku do pisanego newsa, bez linku (dokleja go edytor)
//   POST /admin/ai/fields {title, lead?, body, source_ids?}             tytuły, wstęp, pola dla Google, kategoria, tagi
// AI tylko szkicuje: tekst wraca do panelu z ostrzeżeniami kontroli, publikuje admin (approve / Dodaj typ).
import { isPlayerMarket, withPlayerMarkets } from "./player-markets";
import { safeTipStats, statLines } from "./tip-stats";
import { tipPrompt, checkDraft, newsPrompt, parseNewsDraft, nameCandidates, type TipContext } from "../shared/ai-facts";
import { withTipStatistics } from "../shared/tip-odds";
import { EDIT_ACTIONS, FIELDS_SYSTEM, MAX_SELECTION, cleanEdit, editPrompt, parseFields } from "../shared/ai-edit";
import { SPORT_SYSTEM_PROMPT, TABLE_OF, sportFacts, tableId, teamFacts } from "../shared/sport-facts";
import { ourFact, writeAsUs } from "../shared/voice";
import { NAMES_SYSTEM, clubRow, lengthFor, matchFact, personFacts } from "../shared/news-facts";
import { SPORT_CATEGORY } from "../news/posts";
import { X_NEWS, checkNewsPost } from "./social";
import { SPORTS, loadOffers, type Sport } from "./sport-tips";
import { findEntity, findPhotos } from "../shared/commons";
import { CARD_SYSTEM, EDIT_SYSTEM, clubOf, editUser, englishTeam, givenCard, nextMatch, parseCard, parseEdit, personPhotos, type NextMatch } from "../shared/cover-card";
import { COVER_H, COVER_W, SCENE_SYSTEM, fallbackScene, imagePrompt, parseScene, scenePrompt } from "../shared/cover-prompt";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
export interface AiBinding {
  settings(): Promise<Record<string, unknown>>;
  setModel(model: string): Promise<{ ok: boolean; error?: string; model?: string }>;
  usage(days?: number): Promise<Record<string, unknown>>;
  image(input: { prompt: string; width: number; height: number; quality?: string }): Promise<{ ok: boolean; image?: string; model?: string; error?: string }>;
  generate(input: { task: string; system: string; user: string; max_tokens?: number; temperature?: number }): Promise<{ ok: boolean; text?: string; model?: string; neurons?: number; ms?: number; error?: string; fallback?: boolean }>;
}
export interface AiAdminDeps {
  json: (body: unknown, status?: number) => Response;
  error: (status: number, code: string, message: string) => Response;
  readJson: () => Promise<Record<string, unknown> | null>;
  bucket: any;
  ai: AiBinding | undefined;
  news?: { published(limit: number, eventId: string | null): Promise<Record<string, unknown>>; itemsByIds?(ids: string[]): Promise<{ ok: boolean; items: any[] }>; aboutPerson?(person: string, club: string | null, sport: string, skip: string[]): Promise<{ ok: boolean; items: any[] }>; };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MARKET = /^[A-Z0-9_]{3,64}$/;
const SELECTION = /^(player_a|player_b|over|under)$/;

export const isAiAdminRoute = (p: string) => p === "/admin/ai/settings" || p === "/admin/ai/tip-analysis" || p === "/admin/ai/news-draft" || p === "/admin/ai/edit" || p === "/admin/ai/fields" || p === "/admin/ai/x-post" || p === "/admin/ai/cover" || p === "/admin/ai/cover-card";

async function newsFor(d: AiAdminDeps, eventId: string) {
  try {
    const r: any = await d.news?.published(5, eventId);
    return (r?.items ?? []).map((n: any) => ({ source: n.source ?? null, title: n.title ?? null, summary: n.summary ?? null }));
  } catch { return []; }
}

export async function buildTipContext(sql: Sql, d: AiAdminDeps, body: Record<string, unknown>): Promise<TipContext | { error: string }> {
  if (typeof body.proposal_id === "string") {
    if (!UUID.test(body.proposal_id)) return { error: "invalid_proposal" };
    const rows = await sql`
      SELECT p.event_id::text, p.selection_key, p.latest_decision AS decision, e.scheduled_at,
             pa.display_name AS player_a, pb.display_name AS player_b,
             (SELECT to_jsonb(tt) FROM app_private.event_tournament(p.event_id) tt) AS tournament
      FROM app_private.pick_proposals p
      JOIN public.tennis_events e ON e.id = p.event_id
      JOIN public.tennis_players pa ON pa.id = e.player_a_id
      JOIN public.tennis_players pb ON pb.id = e.player_b_id
      WHERE p.id = ${body.proposal_id}::uuid`;
    const r = rows[0];
    if (!r) return { error: "proposal_not_found" };
    const dec = r.decision ?? {};
    const side = (k: "A" | "B") => (dec.sides ?? []).find((s: any) => s.side === k)?.p_model ?? null;
    const stats = (await withTipStatistics(d.bucket, String(r.event_id), {})).statistics ?? null;
    return {
      market_key: "TENNIS_MATCH_WINNER", selection_key: String(r.selection_key), odds: dec.chosen?.best_odds ?? null, provider: dec.chosen?.best_provider ?? null,
      players: { a: r.player_a, b: r.player_b }, tournament: r.tournament ?? null, scheduled_at: r.scheduled_at ? new Date(r.scheduled_at).toISOString() : null,
      model: { a: side("A"), b: side("B") }, books: dec.market?.books ?? null, statistics: stats, news: await newsFor(d, String(r.event_id)),
    };
  }
  const eventId = body.event_id, market = body.market_key, sel = body.selection_key;
  if (typeof eventId !== "string" || !UUID.test(eventId) || typeof market !== "string" || !MARKET.test(market) || typeof sel !== "string" || !SELECTION.test(sel)) return { error: "invalid_input" };
  const line = body.line_value === null || body.line_value === undefined ? null : Number(body.line_value);
  const odds = body.odds === null || body.odds === undefined ? null : Number(body.odds);
  if ((line !== null && !Number.isFinite(line)) || (odds !== null && (!Number.isFinite(odds) || odds <= 1 || odds > 1000))) return { error: "invalid_input" };
  const provider = typeof body.provider === "string" && /^[a-z0-9_-]{2,24}$/i.test(body.provider) ? body.provider : null;
  const rows = await sql`
    SELECT e.scheduled_at, pa.display_name AS player_a, pb.display_name AS player_b,
           (SELECT to_jsonb(tt) FROM app_private.event_tournament(e.id) tt) AS tournament,
           (SELECT json_build_object('a', mp.probability_a, 'b', mp.probability_b) FROM public.ml_v2_predictions mp
             WHERE mp.event_id = e.id ORDER BY (mp.model_family = 'ml_v2') DESC, mp.predicted_at DESC LIMIT 1) AS model
    FROM public.tennis_events e
    JOIN public.tennis_players pa ON pa.id = e.player_a_id
    JOIN public.tennis_players pb ON pb.id = e.player_b_id
    WHERE e.id = ${eventId}::uuid`;
  const r = rows[0];
  if (!r) return { error: "event_not_found" };
  const stats = (await withTipStatistics(d.bucket, eventId, {})).statistics ?? null;
  return {
    market_key: market, selection_key: sel, line_value: line, odds, provider,
    players: { a: r.player_a, b: r.player_b }, tournament: r.tournament ?? null, scheduled_at: r.scheduled_at ? new Date(r.scheduled_at).toISOString() : null,
    model: r.model ?? null, statistics: stats, news: await newsFor(d, eventId),
  };
}

/** Zdjęcie główne. auto: news o osobie lub klubie → zdjęcia na wolnej licencji, inaczej obraz AI. photo / ai: tylko jedno z nich. */
async function cover(d: AiAdminDeps, body: Record<string, any>): Promise<Response> {
  if (String(body.title ?? "").trim().length < 5) return d.error(422, "title_required", "Wpisz najpierw tytuł newsa.");
  const mode = body.mode === "photo" || body.mode === "ai" ? body.mode : "auto", avoid = (Array.isArray(body.avoid) ? body.avoid : []).filter((x: unknown): x is string => typeof x === "string").slice(-6);
  const res = await d.ai!.generate({ task: "news_cover_scene", system: SCENE_SYSTEM, user: scenePrompt(body, avoid), max_tokens: 350, temperature: 0.9 });
  if (!res.ok && res.error === "daily_limit") return d.error(429, "daily_limit", "Daily AI limit reached");
  const own = parseScene(res.ok && res.text ? res.text : "", [body.title, body.lead, body.body, body.hint].map((x) => String(x ?? "")).join(" "));
  if (mode !== "ai" && own.subject) {
    const found = await findPhotos(own.subject.name, own.subject.person).catch((e) => { console.error("commons_failed", String(e)); return e as Error; });
    if (found && !(found instanceof Error)) return d.json({ kind: "photos", ...found });
    if (mode === "photo") return found instanceof Error ? d.error(502, "photos_unavailable", "Photo search failed") : d.error(404, "no_photos", "No free photos");
  } else if (mode === "photo") return d.error(422, "no_subject", "No single subject");
  const s = own.scene ?? fallbackScene(body.category, avoid), img = await d.ai!.image({ prompt: imagePrompt(s.scene), width: COVER_W, height: COVER_H, quality: body.quality === "best" ? "best" : "fast" });
  if (!img.ok) return d.error(img.error === "daily_limit" || img.error === "image_limit" ? 429 : 502, img.error ?? "image_failed", "Image generation failed");
  return d.json({ kind: "ai", image: img.image, scene: s.scene, alt: s.alt, from_text: !!own.scene, subject: own.subject?.name ?? null, model: img.model });
}

const CARD_SPORTS: Record<string, Sport[]> = { football: ["football"], basketball: ["nba", "euroleague"], hockey: ["nhl"], nfl: ["nfl"] };
/** Grafika z szablonu (30.12.2026): szablon, nazwy, zdjęcia osoby i najbliższy mecz z naszej bazy. Awaria jednego źródła nie zabiera reszty. */
async function coverCard(sql: Sql, d: AiAdminDeps, body: Record<string, any>): Promise<Response> {
  if (typeof body.command === "string") {
    if (body.command.trim().length < 3) return d.error(422, "command_required", "Wpisz, co zmienić.");
    const res = await d.ai!.generate({ task: "news_cover_edit", system: EDIT_SYSTEM, user: editUser(body.state ?? {}, body.command), max_tokens: 250, temperature: 0.1 });
    if (!res.ok) return res.error === "daily_limit" ? d.error(429, "daily_limit", "Daily AI limit reached") : d.error(502, "ai_failed", "AI failed");
    return d.json({ patch: parseEdit(res.text ?? "", body.state ?? {}, body.command) });
  }
  let idea = givenCard(body);
  if (!idea) {
    if (String(body.title ?? "").trim().length < 5) return d.error(422, "title_required", "Wpisz najpierw tytuł newsa.");
    const res = await d.ai!.generate({ task: "news_cover_card", system: CARD_SYSTEM, user: scenePrompt(body, []), max_tokens: 250, temperature: 0.1 });
    if (!res.ok) return res.error === "daily_limit" ? d.error(429, "daily_limit", "Daily AI limit reached") : d.error(502, "ai_failed", "AI failed");
    idea = parseCard(res.text ?? "", [body.title, body.lead, body.body, body.hint].map((x) => String(x ?? "")).join(" "));
  }
  let person = idea.person, club = idea.club, photos: unknown[] = [], old = false, failed = false;
  if (person) try {
    const e = await findEntity(person, true);
    if (e) { person = String(e.labels?.en?.value ?? person); const now = await clubOf(e).catch(() => null); club ??= now?.name ?? null; ({ photos, old } = await personPhotos(e, person, now?.since ?? "")); }
  } catch (e) { console.error("commons_failed", String(e)); failed = true; }
  let next: (NextMatch & { sport: string }) | null = null;
  if (club && (idea.template === "return" || idea.template === "preview")) for (const sport of CARD_SPORTS[String(body.category)] ?? []) {
    const list = await loadOffers(sql, sport).catch((e) => { console.error("cover_card_offers", String(e)); return []; });
    // W piłce nazwa z modelu jest angielska, a ta od bukmachera bywa polska.
    const m = nextMatch(list.map((o) => ({ home: sport === "football" ? englishTeam(o.home_key) : o.home, away: sport === "football" ? englishTeam(o.away_key) : o.away, start_at: o.start_at, league: o.league })), club, idea.other); if (m) { next = { ...m, sport }; break; }
  }
  return d.json({ ...idea, person, club, photos, old, failed, next });
}

export async function handleAiAdmin(request: Request, url: URL, sql: Sql, d: AiAdminDeps): Promise<Response | null> {
  const p = url.pathname;
  if (!isAiAdminRoute(p)) return null;
  if (!d.ai) return d.error(503, "ai_not_configured", "AI engine is unavailable");
  if (p === "/admin/ai/settings") {
    if (request.method === "GET") return d.json({ ...(await d.ai.settings()), usage: await d.ai.usage(7) });
    if (request.method === "PUT") {
      const body = await d.readJson();
      if (!body || typeof body.model !== "string") return d.error(400, "invalid_model", "Body must be {model}");
      const r = await d.ai.setModel(body.model);
      return r.ok ? d.json(r) : d.error(400, r.error ?? "invalid_model", "Unknown model");
    }
    return d.error(405, "method_not_allowed", "Method not allowed");
  }
  if (request.method !== "POST") return d.error(405, "method_not_allowed", "Method not allowed");
  const body = await d.readJson();
  if (!body) return d.error(400, "invalid_json", "Invalid JSON body");
  if (p === "/admin/ai/news-draft") return newsDraft(sql, d, body);
  if (p === "/admin/ai/cover") return cover(d, body);
  if (p === "/admin/ai/cover-card") return coverCard(sql, d, body);
  if (p === "/admin/ai/x-post") return xPost(d, body);
  if (p === "/admin/ai/edit" || p === "/admin/ai/fields") return assist(p.endsWith("/fields"), d, body);
  let input = body, rule: Rule | undefined;
  if (body.rule_id !== undefined) {
    rule = typeof body.rule_id === "string" && UUID.test(body.rule_id) ? (await sql`SELECT sport, event_id::text, match_key, market_key, selection_key, line::float8 AS line, label, odds::float8 AS odds, odds_source, evidence FROM app_private.rule_proposals WHERE id = ${body.rule_id}::uuid AND status = 'pending'`)[0] as Rule | undefined : undefined;
    if (!rule) return d.error(409, "proposal_not_pending", "Propozycja nie czeka już na decyzję. Odśwież listę.");
    input = { sport: rule.sport, event_id: rule.event_id, match_key: rule.match_key, market_key: rule.market_key, selection_key: rule.selection_key, line_value: rule.line, odds: rule.odds, provider: rule.odds_source };
  }
  if (input.sport !== undefined && input.sport !== "tennis") return sportAnalysis(sql, d, input, rule);
  const ctx = await buildTipContext(sql, d, input);
  if ("error" in ctx) return d.error(ctx.error.endsWith("not_found") ? 404 : 400, ctx.error, "Cannot build tip context");
  if (!ctx.statistics && !ctx.model) return d.error(422, "not_enough_data", "No statistics or model prediction for this match");
  const prompt = tipPrompt(ctx);
  const { res, text, warning } = await writeAsUs(d.ai, { task: "tip_analysis", system: prompt.system, user: prompt.user, max_tokens: 700, temperature: 0.3 });
  if (!res.ok || !res.text) return d.error(res.error === "daily_limit" ? 429 : 502, res.error ?? "ai_failed", res.error === "daily_limit" ? "Daily AI limit reached" : "AI generation failed");
  return d.json({ text, warnings: [...(warning ? [warning] : []), ...checkDraft(text, prompt.source, { minWords: 50, maxWords: 180 })], used: [...(ctx.statistics ? ["H2H, forma i gemy"] : []), ...(ctx.model ? ["nasza prognoza"] : []), ...(ctx.news?.length ? ["newsy"] : [])], facts: prompt.user, model: res.model, fallback: !!res.fallback, neurons: res.neurons, ms: res.ms });
}

/** Fakty i źródła, których nie ma w samej propozycji. Każda część osobno: awaria jednej nie zabiera reszty. */
async function background(sql: Sql, d: AiAdminDeps, items: any[], sources: { title: string; description: string }[]): Promise<{ facts: string[]; sources: any[] }> {
  const kinds = [...new Set(items.map((i: any) => String(i.sport ?? "tennis")))]; if (kinds.length !== 1) return { facts: [], sources: [] };
  const sport = kinds[0]!, text = sources.map((x) => x.title + "\n" + x.description).join("\n"), res = await d.ai!.generate({ task: "news_names", system: NAMES_SYSTEM, user: text.slice(0, 3000), max_tokens: 120, temperature: 0 });
  const who = res.ok ? parseCard(res.text ?? "", text) : null; if (!who || (!who.person && !who.club)) return { facts: [], sources: [] };
  const log = (part: string) => (e: unknown) => { console.error("news_background_" + part, String(e)); return null; }, skip = items.flatMap((i: any) => [i.id, ...(i.mentions ?? []).map((m: any) => m.id)]);
  const about = async () => { if (!who.person) return []; const e = await findEntity(who.person, true, fetch, false); return e ? personFacts(e, who.person, sport, Date.now()) : []; };
  const table = async () => {
    if (!who.club || !d.bucket || !["football", "nba", "euroleague", "nhl", "nfl"].includes(sport)) return [];
    const ids = sport === "football" ? [...new Set(Object.values(TABLE_OF))] : [sport], files = (await Promise.all(ids.map(async (id) => { const f = await d.bucket.get("standings/" + id + ".json"); return f ? { id, data: await f.json() } : null; }))).filter(Boolean) as { id: string; data: any }[];
    const hit = clubRow(files, who.club); if (!hit) return []; const league = Object.entries(TABLE_OF).find(([, v]) => v === hit.id)?.[0] ?? sport.toUpperCase();
    return [...teamFacts(sport, who.club, hit.row, hit.table ?? league), `Tabela: ${league}${hit.as_of ? ", stan na " + String(hit.as_of).slice(0, 10).split("-").reverse().join(".") : ""}.`];
  };
  const match = async () => { if (!who.club || !(SPORTS as readonly string[]).includes(sport)) return []; const list = await loadOffers(sql, sport as Sport), foot = sport === "football", m = nextMatch(list.map((o) => ({ home: foot ? englishTeam(o.home_key) : o.home, away: foot ? englishTeam(o.away_key) : o.away, start_at: o.start_at, league: o.league })), who.club, null), t = matchFact(m, !foot); return t ? [t] : []; };
  const [a, b, c, x] = await Promise.all([about().catch(log("person")), table().catch(log("table")), match().catch(log("match")), who.person ? d.news?.aboutPerson?.(who.person, who.club, sport, skip).catch(log("related")) : null]);
  return { facts: [...(a ?? []), ...(b ?? []), ...(c ?? [])], sources: x?.items ?? [] };
}

/** Szkic wpisu z 1–5 newsów z kolejki. Imiona i nazwiska podpowiadamy z bazy zawodników (Gemma potrafi dopisać złe imię). */
async function newsDraft(sql: Sql, d: AiAdminDeps, body: Record<string, unknown>): Promise<Response> {
  const ids = Array.isArray(body.item_ids) ? body.item_ids.map(String).filter((x) => /^[0-9a-f]{24}$/.test(x)).slice(0, 5) : [];
  if (!ids.length || !d.news?.itemsByIds) return d.error(400, "invalid_input", "Choose 1–5 news items");
  const r = await d.news.itemsByIds(ids);
  const items = r?.items ?? [];
  if (!items.length) return d.error(404, "news_not_found", "News items not found");
  // Ta sama wiadomość w kilku źródłach: pozostałe tytuły też są danymi dla AI.
  const sources = items.flatMap((i: any) => [{ source: String(i.source), title: String(i.title), description: i.description ?? "", published_at: i.published_at ?? null, unconfirmed: i.trust === "unconfirmed" }, ...(i.mentions ?? []).filter((m: any) => m.id !== i.id).map((m: any) => ({ source: String(m.source), title: String(m.title), description: m.description ?? "", published_at: m.at ?? null, unconfirmed: m.c === "rumour" }))]);
  const players: string[] = [];
  // Baza ma tylko tenisistów: przy innych dyscyplinach podpowiadałaby obce nazwiska.
  for (const w of items.every((i: any) => (i.sport ?? "tennis") === "tennis") ? nameCandidates(sources) : []) {
    const rows = await sql`SELECT display_name FROM public.tennis_players WHERE display_name ILIKE ${"% " + w} OR display_name ILIKE ${w + " %"} LIMIT 3`;
    if (rows.length === 1 && !players.includes(String(rows[0].display_name))) players.push(String(rows[0].display_name));
    if (players.length >= 6) break;
  }
  const more = await background(sql, d, items, sources).catch((e) => { console.error("news_background", String(e)); return { facts: [] as string[], sources: [] as any[] }; });
  sources.push(...more.sources.map((x: any) => ({ source: String(x.source), title: String(x.title), description: x.description ?? "", published_at: x.published_at ?? null, unconfirmed: false })));
  const size = new Set(sources.map((x) => (x.title + " " + x.description).trim())), aim = lengthFor([...size].reduce((n, x) => n + x.length, 0) + more.facts.join(" ").length);
  const prompt = newsPrompt(sources, players, { facts: more.facts, now: Date.now(), ...aim });
  const res = await d.ai!.generate({ task: "news_article", system: prompt.system, user: prompt.user, max_tokens: 2500, temperature: 0.3 });
  if (!res.ok || !res.text) return d.error(res.error === "daily_limit" ? 429 : 502, res.error ?? "ai_failed", res.error === "daily_limit" ? "Daily AI limit reached" : "AI generation failed");
  const draft = parseNewsDraft(res.text);
  if (!draft) return d.error(502, "ai_bad_format", "AI returned an unreadable draft");
  const text = [draft.title, draft.lead, draft.body_md, draft.meta_description].join("\n");
  const sourceItems = [...items, ...more.sources].map((i: any) => ({ id: i.id, source: i.source, url: i.url, title: String(i.url).startsWith("https://x.com/") ? i.title_pl ?? i.source : i.title })); // treść posta z X nie zostaje przy newsie na stałe
  const candidates = items.flatMap((i: any) => Array.isArray(i.candidates) ? i.candidates : []);
  const sports = new Set(items.map((i: any) => String(i.sport ?? "tennis")));
  return d.json({ draft: { ...draft, category: sports.size === 1 ? SPORT_CATEGORY[[...sports][0]!] ?? null : null }, warnings: checkDraft(text, prompt.source + "\n" + "Owltips News Polska", { minWords: 40, maxWords: 500 }), material: { sources: new Set(sources.map((x) => x.source)).size, facts: more.facts, chars: (draft.lead + "\n" + draft.body_md).length, thin: aim.to <= 80 }, players, source_items: sourceItems, candidates, model: res.model, fallback: !!res.fallback, neurons: res.neurons, ms: res.ms });
}

const failed = (d: AiAdminDeps, res: { error?: string }) => d.error(res.error === "daily_limit" ? 429 : 502, res.error ?? "ai_failed", res.error === "daily_limit" ? "Daily AI limit reached" : "AI generation failed");
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
/** Opisy ze źródeł są dla AI kontekstem; redaktor widzi tylko propozycję i ostrzeżenia. */
async function assist(fields: boolean, d: AiAdminDeps, body: Record<string, unknown>): Promise<Response> {
  const ids = Array.isArray(body.source_ids) ? body.source_ids.map(String).filter((x) => /^[0-9a-f]{24}$/.test(x)).slice(0, 5) : [];
  const sources = ids.length && d.news?.itemsByIds ? ((await d.news.itemsByIds(ids).catch(() => null))?.items ?? []).map((i: any) => `${i.source}: ${i.title}. ${i.description ?? ""}`) : [];
  const title = text(body.title, 200), article = text(body.body, 12000), context = [title, text(body.lead, 500), article, ...sources].filter(Boolean).join("\n\n").slice(0, 16000);
  if (fields) {
    if (article.length < 80) return d.error(422, "not_enough_text", "Write at least a few sentences first");
    const res = await d.ai!.generate({ task: "news_fields", system: FIELDS_SYSTEM, user: context, max_tokens: 900, temperature: 0.5 });
    if (!res.ok || !res.text) return failed(d, res);
    const ideas = parseFields(res.text); if (!ideas) return d.error(502, "ai_bad_format", "AI returned an unreadable answer");
    return d.json({ ideas, warnings: checkDraft([...ideas.titles, ideas.lead, ideas.seo_title, ideas.meta_description].join(".\n"), context + "\nOwltips"), model: res.model });
  }
  const action = String(body.action ?? ""), selected = text(body.text, MAX_SELECTION + 1);
  if (!Object.hasOwn(EDIT_ACTIONS, action) || selected.length < 3 || selected.length > MAX_SELECTION) return d.error(400, "invalid_input", "Choose an action and up to 3000 characters");
  const prompt = editPrompt(action, selected, context), res = await d.ai!.generate({ task: "news_edit", system: prompt.system, user: prompt.user, max_tokens: 1200, temperature: 0.3 });
  if (!res.ok || !res.text) return failed(d, res);
  const out = cleanEdit(res.text); if (!out) return d.error(502, "ai_failed", "AI generation failed");
  return d.json({ text: out, warnings: checkDraft(out, prompt.source), model: res.model });
}

/** Post na X razem z newsem (właściciel, 31.12.2026, 21:09). Konto jest po angielsku; publikuje człowiek. */
async function xPost(d: AiAdminDeps, body: Record<string, unknown>): Promise<Response> {
  const title = text(body.title, 200), source = [title, text(body.lead, 500), text(body.body, 6000)].filter(Boolean).join("\n\n");
  if (title.length < 5 || source.length < 60) return d.error(422, "not_enough_text", "Write at least a few sentences first");
  for (let i = 0; i < 2; i++) {
    const res = await d.ai!.generate({ task: "social_post", system: X_NEWS, user: "NEWS:\n" + source + (body.unconfirmed === true ? "\n\nSTATUS: unconfirmed" : ""), max_tokens: 200, temperature: 0.5 });
    if (!res.ok || !res.text) return failed(d, res);
    const post = checkNewsPost(res.text, source); if (post) return d.json({ text: post, model: res.model });
  }
  return d.error(422, "ai_rejected", "AI text did not pass the checks");
}

/** Analiza typu poza tenisem: mecz i kursy z oferty, reszta z publicznych tabel. Bez danych o obu drużynach AI nie pisze. */
type Rule = { sport: string; event_id: string | null; match_key: string; market_key: string; selection_key: string; line: number | null; label: string; odds: number; odds_source: string; evidence: { note?: string | null; books?: { provider: string; open: number; current: number }[] }[] };
async function sportAnalysis(sql: Sql, d: AiAdminDeps, body: Record<string, unknown>, rule?: Rule): Promise<Response> {
  const sport = body.sport as Sport, line = body.line_value == null ? null : Number(body.line_value);
  if (!SPORTS.includes(sport) || typeof body.match_key !== "string" || body.match_key.length > 200 || typeof body.market_key !== "string" || typeof body.selection_key !== "string" || (line !== null && !Number.isFinite(line))) return d.error(400, "invalid_input", "Invalid match or selection");
  const found = (await loadOffers(sql, sport)).filter((o) => o.match_key === body.match_key), offer = (!rule && isPlayerMarket(body.market_key) ? await withPlayerMarkets(sql, found) : found)[0];
  if (!offer) return d.error(409, "match_not_available", "The match has already started or is not in the offer");
  // Propozycja z reguły ma własny zakład na zawodnika i kursy z chwili oceny.
  const books = (rule?.evidence?.[0]?.books ?? []).map((b) => ({ provider: b.provider, open: b.open, current: b.current, change_pct: 0, history: [] as [] }));
  const own = rule && isPlayerMarket(rule.market_key) ? { name: "Punkty zawodnika", selections: [{ selection_key: rule.selection_key, line: rule.line, label: rule.label, best: { provider: rule.odds_source, odds: rule.odds }, books }] } : undefined;
  const market = own ?? offer.markets.find((m) => m.market_key === body.market_key && m.selections.some((s) => s.selection_key === body.selection_key && s.line === line)), pick = market?.selections.find((s) => s.selection_key === body.selection_key && s.line === line);
  if (!market || !pick) return d.error(409, "selection_not_available", "This selection is no longer in the offer");
  const id = tableId(offer), file = id ? await d.bucket?.get("standings/" + id + ".json") : null, stats = await safeTipStats(sql, offer, String(body.market_key), pick.selection_key, line);
  const f = sportFacts(offer, pick, market.name, file ? JSON.parse(await file.text()) : null, statLines(stats));
  for (const e of rule?.evidence ?? []) if (e.note) f.user += "\n- " + ourFact(e.note).replace(/\.*$/, "") + ".";
  if (f.missing.length && !stats) return d.error(422, "not_enough_data", "Brak tabeli i formy dla: " + f.missing.join(", ") + ". Napisz analizę ręcznie.");
  const { res, text: out, warning } = await writeAsUs(d.ai!, { task: "tip_analysis", system: SPORT_SYSTEM_PROMPT, user: f.user, max_tokens: 700, temperature: 0.3 });
  if (!res.ok || !res.text) return failed(d, res);
  return d.json({ text: out, warnings: [...(warning ? [warning] : []), ...checkDraft(out, f.user + "\nOwltips", { minWords: 50, maxWords: 180 })], used: f.used, facts: f.user, model: res.model, fallback: !!res.fallback, neurons: res.neurons, ms: res.ms });
}
