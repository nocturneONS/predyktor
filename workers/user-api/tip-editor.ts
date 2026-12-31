// GPT przy propozycjach typów (właściciel, 30.12.2026, 9:15 i 17:19). Po każdej partii kursów: newsy o meczu i opinia, widoczne w panelu przed decyzją.
// GPT i newsy są w Workerze predyktor-news (jeden klucz, jeden miesięczny limit). Decyduje i publikuje admin.
import { isPlayerMarket } from "./player-markets";
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
export interface TipEditorBinding {
  editorStatus?(): Promise<{ on: boolean; model: string; usd: number; usd_cap: number }>;
  tipNews?(tips: unknown[]): Promise<Record<string, any[]>>;
  judgeTips?(tips: unknown[], decided: unknown[]): Promise<{ verdicts: Record<string, any>; error?: string }>;
}
export const TIP_REASONS = ["injury", "news", "weak", "odds", "data", "duplicate", "other"] as const;
const BATCH = 12, CHUNKS = 12 /* do 144 propozycji naraz, w małych porcjach, żeby odpowiedź zmieściła się w czasie: GPT jest tani, a po włączeniu modeli czeka ich ponad 100 (31.12.2026) */, n = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

/** Szansa naszego modelu dla tego samego zakładu; null, gdy modelu nie ma. */
export function modelPct(p: Record<string, any>, football: any[], us: any[]): number | null {
  const [a, b, c] = String(p.match_key).split("|"); let v: number | null = null;
  if (p.sport === "football") { const r = football.find((x) => x.home_team === b && x.away_team === c); if (r) v = n(p.market_key === "FOOTBALL_1X2" ? (p.selection_key === "home" ? r.p_home : p.selection_key === "away" ? r.p_away : null) : p.market_key === "FOOTBALL_BTTS" ? (p.selection_key === "yes" ? r.p_btts_yes : r.p_btts_no) : p.market_key === "FOOTBALL_TOTAL_GOALS" && Number(p.line) === 2.5 ? (p.selection_key === "over" ? r.p_over25 : r.p_under25) : null); }
  else if (/^[A-Z]+_WINNER$/.test(p.market_key)) { const r = us.find((x) => x.sport === p.sport && x.home === a && x.away === b && Math.abs(Date.parse(x.start_at) - Date.parse(p.start_at)) < 12 * 3600e3); if (r) v = p.selection_key === "home" ? n(r.p_home) : p.selection_key === "away" ? 1 - Number(r.p_home) : null; }
  return v === null ? null : Math.round(v * 1000) / 10;
}
const signals = (p: Record<string, any>) => (p.evidence ?? []).slice(0, 3).map((e: any) => ({ rule: e.rule, ...(e.text ? { text: String(e.text).slice(0, 200) } : {}), ...(n(e.open) ? { open: n(e.open)!, now: n(e.current) ?? 0, drop_pct: n(e.drop_pct) ?? 0, books: (e.books ?? []).length } : {}), ...(e.note ? { note: String(e.note).slice(0, 220) } : {}) }));
export const ASK_HOURS = 72, AGAIN_HOURS = 4, MAX_ASKED = 4;
/** Kogo pytać, żeby nie płacić dwa razy za to samo: mecze z najbliższych 72 godzin; ponownie tylko po nowym newsie albo zmianie kursu o min. 5%, co najmniej po 4 godzinach i najwyżej 4 razy. */
export function needsOpinion(p: Record<string, any>, news: any[], now: number): boolean {
  if (Date.parse(p.start_at) - now > ASK_HOURS * 3600e3) return false; if (!p.ai) return true;
  if (Number(p.ai.asked ?? 1) >= MAX_ASKED || now - Date.parse(p.ai_at ?? 0) < AGAIN_HOURS * 3600e3) return false;
  const seen = new Set(p.ai.seen ?? []), was = Number(p.ai.odds) || Number(p.odds); return news.some((x) => !seen.has(x.url)) || Math.abs(Number(p.odds) / was - 1) >= 0.05;
}

export async function runTipEditor(sql: Sql, news: TipEditorBinding | undefined, now = Date.now()): Promise<{ pending: number; judged: number; error?: string }> {
  if (!news?.tipNews || !news.judgeTips) return { pending: 0, judged: 0 };
  const rows = await sql`SELECT id::text, sport, rules, league, home, away, match_key, start_at, market_key, selection_key, line::float8 AS line, label, odds::float8 AS odds, evidence, news, ai, ai_at FROM app_private.rule_proposals WHERE status = 'pending' AND start_at > now() ORDER BY start_at LIMIT 300`;
  if (!rows.length) return { pending: 0, judged: 0 };
  const found = await news.tipNews(rows.map((p) => ({ id: p.id, sport: p.sport, home: p.home, away: p.away, label: p.label })));
  const ask = rows.filter((p) => needsOpinion(p, found[p.id] ?? [], now)).slice(0, BATCH * CHUNKS); let verdicts: Record<string, any> = {}, error: string | undefined;
  if (ask.length) {
    const [football, us, past] = await Promise.all([
      sql`SELECT DISTINCT ON (home_team, away_team) home_team, away_team, p_home, p_away, p_over25, p_under25, p_btts_yes, p_btts_no FROM public.football_predictions WHERE predicted_at > now() - interval '4 days' AND settled_at IS NULL ORDER BY home_team, away_team, predicted_at DESC`,
      sql`SELECT DISTINCT ON (sport, home, away, start_at) sport, home, away, start_at, p_home FROM public.us_predictions WHERE start_at BETWEEN now() - interval '12 hours' AND now() + interval '8 days' ORDER BY sport, home, away, start_at, predicted_at DESC`,
      sql`SELECT label, home, away, sport, rules, odds::float8 AS odds, status, review_reason, result, news FROM app_private.rule_proposals WHERE status IN ('approved', 'rejected') ORDER BY reviewed_at DESC LIMIT 20`]);
    const decided = past.map((x) => ({ label: x.label, match: x.home + " – " + x.away, sport: x.sport, rules: x.rules, odds: x.odds, verdict: x.status === "approved" ? "publish" : "reject", reason: x.review_reason, result: x.result, news: (x.news ?? []).map((y: any) => y.title) }));
    const tips = ask.map((p) => ({ id: p.id, sport: p.sport, home: p.home, away: p.away, league: p.league, label: p.label, start_at: p.start_at, odds: p.odds, hours_to_start: (Date.parse(p.start_at) - now) / 3600e3, signals: signals(p), model_pct: isPlayerMarket(p.market_key) ? null : modelPct(p, football, us),
      same_match: rows.filter((x) => x.id !== p.id && x.sport === p.sport && x.match_key === p.match_key).map((x) => x.label).slice(0, 4), news: found[p.id] ?? [] }));
    // Porcje idą równolegle, a błąd jednej nie zabiera opinii z pozostałych.
    const parts = await Promise.all(Array.from({ length: Math.ceil(tips.length / BATCH) }, (_, i) => news.judgeTips!(tips.slice(i * BATCH, (i + 1) * BATCH), decided).catch((e) => ({ verdicts: {}, error: String((e as Error)?.name ?? e).slice(0, 40) }))));
    verdicts = Object.assign({}, ...parts.map((x) => x.verdicts ?? {})); error = parts.find((x) => x.error)?.error;
  }
  const save = rows.map((p) => ({ id: p.id, news: found[p.id] ?? [], ai: verdicts[p.id] ? { ...verdicts[p.id], seen: [...new Set([...(p.ai?.seen ?? []), ...(found[p.id] ?? []).map((x) => x.url)])].slice(-30), odds: p.odds, asked: Number(p.ai?.asked ?? 0) + 1 } : null }));
  // Decyzja podjęta w trakcie pytania zostaje: opinię dopisujemy tylko do propozycji, które dalej czekają.
  await sql`UPDATE app_private.rule_proposals p SET news = x.news, ai = coalesce(x.ai, p.ai), ai_at = CASE WHEN x.ai IS NULL THEN p.ai_at ELSE now() END
    FROM jsonb_to_recordset(${JSON.stringify(save)}::jsonb) AS x(id uuid, news jsonb, ai jsonb) WHERE p.id = x.id AND p.status = 'pending'`;
  return { pending: rows.length, judged: Object.keys(verdicts).length, ...(error ? { error } : {}) };
}

/** Zgodność z redakcją i wynik propozycji według opinii GPT, stawka 1 po pierwszym kursie. */
export async function tipEditorStats(sql: Sql, news: TipEditorBinding | undefined) {
  const [d] = await sql`SELECT count(*) FILTER (WHERE status IN ('approved', 'rejected') AND reviewed_at IS NOT NULL)::int AS decided, count(*) FILTER (WHERE status = 'approved')::int AS approved, count(*) FILTER (WHERE status IN ('approved', 'rejected') AND ai->>'verdict' IN ('publish', 'reject'))::int AS judged,
    count(*) FILTER (WHERE (status = 'approved' AND ai->>'verdict' = 'publish') OR (status = 'rejected' AND ai->>'verdict' = 'reject'))::int AS agree FROM app_private.rule_proposals`;
  const by = await sql`SELECT ai->>'verdict' AS verdict, count(*)::int AS bets, count(*) FILTER (WHERE result = 'won')::int AS won, round(sum(CASE result WHEN 'won' THEN coalesce(first_odds, odds) - 1 WHEN 'lost' THEN -1 ELSE 0 END), 2)::float8 AS profit
    FROM app_private.rule_proposals WHERE ai IS NOT NULL AND result IN ('won', 'lost') GROUP BY 1`;
  const ai = await Promise.resolve(news?.editorStatus?.()).catch(() => null);
  return { on: ai?.on ?? false, usd: ai?.usd ?? 0, usd_cap: ai?.usd_cap ?? 0, decided: d?.decided ?? 0, approved: d?.approved ?? 0, judged: d?.judged ?? 0, agree: d?.agree ?? 0, results: by };
}
