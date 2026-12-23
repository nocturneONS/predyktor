// Panel admina — silnik AI (22.12.2026). Szkice analiz typów z Workers AI (predyktor-ai, RPC AiRpc).
//   GET  /admin/ai/settings                 model, dostępne modele, zużycie
//   PUT  /admin/ai/settings {model}         zmiana modelu (gemma | mistral)
//   POST /admin/ai/tip-analysis {proposal_id} | {event_id, market_key, selection_key, line_value?, odds?, provider?}
// AI tylko szkicuje: tekst wraca do panelu z ostrzeżeniami kontroli, publikuje admin (approve / Dodaj typ).
import { tipPrompt, checkDraft, newsPrompt, parseNewsDraft, nameCandidates, type TipContext } from "../shared/ai-facts";
import { withTipStatistics } from "../shared/tip-odds";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
export interface AiBinding {
  settings(): Promise<Record<string, unknown>>;
  setModel(model: string): Promise<{ ok: boolean; error?: string; model?: string }>;
  usage(days?: number): Promise<Record<string, unknown>>;
  generate(input: { task: string; system: string; user: string; max_tokens?: number; temperature?: number }): Promise<{ ok: boolean; text?: string; model?: string; neurons?: number; ms?: number; error?: string; fallback?: boolean }>;
}
export interface AiAdminDeps {
  json: (body: unknown, status?: number) => Response;
  error: (status: number, code: string, message: string) => Response;
  readJson: () => Promise<Record<string, unknown> | null>;
  bucket: any;
  ai: AiBinding | undefined;
  news?: { published(limit: number, eventId: string | null): Promise<Record<string, unknown>>; itemsByIds?(ids: string[]): Promise<{ ok: boolean; items: any[] }> };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MARKET = /^[A-Z0-9_]{3,64}$/;
const SELECTION = /^(player_a|player_b|over|under)$/;

export const isAiAdminRoute = (p: string) => p === "/admin/ai/settings" || p === "/admin/ai/tip-analysis" || p === "/admin/ai/news-draft";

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
  const ctx = await buildTipContext(sql, d, body);
  if ("error" in ctx) return d.error(ctx.error.endsWith("not_found") ? 404 : 400, ctx.error, "Cannot build tip context");
  if (!ctx.statistics && !ctx.model) return d.error(422, "not_enough_data", "No statistics or model prediction for this match");
  const prompt = tipPrompt(ctx);
  const res = await d.ai.generate({ task: "tip_analysis", system: prompt.system, user: prompt.user, max_tokens: 700, temperature: 0.3 });
  if (!res.ok || !res.text) return d.error(res.error === "daily_limit" ? 429 : 502, res.error ?? "ai_failed", res.error === "daily_limit" ? "Daily AI limit reached" : "AI generation failed");
  const text = res.text.replace(/\*\*/g, "").trim().slice(0, 4000);
  return d.json({ text, warnings: checkDraft(text, prompt.source, { minWords: 50, maxWords: 180 }), facts: prompt.user, model: res.model, fallback: !!res.fallback, neurons: res.neurons, ms: res.ms });
}

/** Szkic wpisu z 1–5 newsów z kolejki. Imiona i nazwiska podpowiadamy z bazy zawodników (Gemma potrafi dopisać złe imię). */
async function newsDraft(sql: Sql, d: AiAdminDeps, body: Record<string, unknown>): Promise<Response> {
  const ids = Array.isArray(body.item_ids) ? body.item_ids.map(String).filter((x) => /^[0-9a-f]{24}$/.test(x)).slice(0, 5) : [];
  if (!ids.length || !d.news?.itemsByIds) return d.error(400, "invalid_input", "Choose 1–5 news items");
  const r = await d.news.itemsByIds(ids);
  const items = r?.items ?? [];
  if (!items.length) return d.error(404, "news_not_found", "News items not found");
  const sources = items.map((i: any) => ({ source: String(i.source), title: String(i.title), description: i.description ?? "" }));
  const players: string[] = [];
  // Baza ma tylko tenisistów: przy innych dyscyplinach podpowiadałaby obce nazwiska.
  for (const w of items.every((i: any) => (i.sport ?? "tennis") === "tennis") ? nameCandidates(sources) : []) {
    const rows = await sql`SELECT display_name FROM public.tennis_players WHERE display_name ILIKE ${"% " + w} OR display_name ILIKE ${w + " %"} LIMIT 3`;
    if (rows.length === 1 && !players.includes(String(rows[0].display_name))) players.push(String(rows[0].display_name));
    if (players.length >= 6) break;
  }
  const prompt = newsPrompt(sources, players);
  const res = await d.ai!.generate({ task: "news_article", system: prompt.system, user: prompt.user, max_tokens: 1500, temperature: 0.3 });
  if (!res.ok || !res.text) return d.error(res.error === "daily_limit" ? 429 : 502, res.error ?? "ai_failed", res.error === "daily_limit" ? "Daily AI limit reached" : "AI generation failed");
  const draft = parseNewsDraft(res.text);
  if (!draft) return d.error(502, "ai_bad_format", "AI returned an unreadable draft");
  const text = [draft.title, draft.lead, draft.body_md, draft.meta_description].join("\n");
  const sourceItems = items.map((i: any) => ({ id: i.id, source: i.source, url: i.url, title: i.title }));
  const candidates = items.flatMap((i: any) => Array.isArray(i.candidates) ? i.candidates : []);
  return d.json({ draft, warnings: checkDraft(text, prompt.source + "\n" + "Owltips News Polska", { minWords: 60, maxWords: 400 }), players, source_items: sourceItems, candidates, model: res.model, fallback: !!res.fallback, neurons: res.neurons, ms: res.ms });
}
