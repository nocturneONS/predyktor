// Redaktor GPT przy propozycjach typów (właściciel, 30.12.2026, 9:15). Po każdej partii kursów: newsy o meczu do panelu i opinia „na sucho”.
// GPT i newsy są w Workerze predyktor-news (jeden klucz, jeden miesięczny limit). Decyduje i publikuje admin.
import { isPlayerMarket } from "./player-markets";
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
export interface TipEditorBinding {
  gptStatus?(): Promise<{ on: boolean; model: string; usd: number; usd_cap: number }>;
  tipNews?(tips: unknown[]): Promise<Record<string, any[]>>;
  judgeTips?(tips: unknown[], decided: unknown[]): Promise<{ verdicts: Record<string, any>; error?: string }>;
}
export const TIP_REASONS = ["injury", "news", "weak", "odds", "data", "duplicate", "other"] as const;
const BATCH = 25, n = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

/** Szansa naszego modelu dla tego samego zakładu; null, gdy modelu nie ma. */
export function modelPct(p: Record<string, any>, football: any[], us: any[]): number | null {
  const [a, b, c] = String(p.match_key).split("|"); let v: number | null = null;
  if (p.sport === "football") { const r = football.find((x) => x.home_team === b && x.away_team === c); if (r) v = n(p.market_key === "FOOTBALL_1X2" ? (p.selection_key === "home" ? r.p_home : p.selection_key === "away" ? r.p_away : null) : p.market_key === "FOOTBALL_BTTS" ? (p.selection_key === "yes" ? r.p_btts_yes : r.p_btts_no) : p.market_key === "FOOTBALL_TOTAL_GOALS" && Number(p.line) === 2.5 ? (p.selection_key === "over" ? r.p_over25 : r.p_under25) : null); }
  else if (/^[A-Z]+_WINNER$/.test(p.market_key)) { const r = us.find((x) => x.sport === p.sport && x.home === a && x.away === b && Math.abs(Date.parse(x.start_at) - Date.parse(p.start_at)) < 12 * 3600e3); if (r) v = p.selection_key === "home" ? n(r.p_home) : p.selection_key === "away" ? 1 - Number(r.p_home) : null; }
  return v === null ? null : Math.round(v * 1000) / 10;
}
const signals = (p: Record<string, any>) => (p.evidence ?? []).slice(0, 3).map((e: any) => ({ rule: e.rule, open: n(e.open) ?? 0, now: n(e.current) ?? 0, drop_pct: n(e.drop_pct) ?? 0, books: (e.books ?? []).length, ...(e.note ? { note: String(e.note).slice(0, 160) } : {}) }));
/** Kogo pytać: nowe, z nowym newsem oraz przed samym meczem, gdy opinia ma ponad 6 godzin. */
export function needsOpinion(p: Record<string, any>, news: any[], now: number): boolean {
  if (!p.ai) return true; const seen = new Set(p.ai.seen ?? []); if (news.some((x) => !seen.has(x.url))) return true;
  return Date.parse(p.start_at) - now < 18 * 3600e3 && now - Date.parse(p.ai_at ?? 0) > 6 * 3600e3;
}

export async function runTipEditor(sql: Sql, news: TipEditorBinding | undefined, now = Date.now()): Promise<{ pending: number; judged: number; error?: string }> {
  if (!news?.tipNews || !news.judgeTips) return { pending: 0, judged: 0 };
  const rows = await sql`SELECT id::text, sport, rules, league, home, away, match_key, start_at, market_key, selection_key, line::float8 AS line, label, odds::float8 AS odds, evidence, news, ai, ai_at FROM app_private.rule_proposals WHERE status = 'pending' AND start_at > now() ORDER BY start_at LIMIT 60`;
  if (!rows.length) return { pending: 0, judged: 0 };
  const found = await news.tipNews(rows.map((p) => ({ id: p.id, sport: p.sport, home: p.home, away: p.away, label: p.label })));
  const ask = rows.filter((p) => needsOpinion(p, found[p.id] ?? [], now)).slice(0, BATCH); let verdicts: Record<string, any> = {}, error: string | undefined;
  if (ask.length) {
    const [football, us, past] = await Promise.all([
      sql`SELECT DISTINCT ON (home_team, away_team) home_team, away_team, p_home, p_away, p_over25, p_under25, p_btts_yes, p_btts_no FROM public.football_predictions WHERE predicted_at > now() - interval '4 days' AND settled_at IS NULL ORDER BY home_team, away_team, predicted_at DESC`,
      sql`SELECT DISTINCT ON (sport, home, away, start_at) sport, home, away, start_at, p_home FROM public.us_predictions WHERE start_at BETWEEN now() - interval '12 hours' AND now() + interval '8 days' ORDER BY sport, home, away, start_at, predicted_at DESC`,
      sql`SELECT label, home, away, sport, rules, odds::float8 AS odds, status, review_reason, result, news FROM app_private.rule_proposals WHERE status IN ('approved', 'rejected') ORDER BY reviewed_at DESC LIMIT 40`]);
    const r = await news.judgeTips(ask.map((p) => ({ id: p.id, sport: p.sport, home: p.home, away: p.away, league: p.league, label: p.label, start_at: p.start_at, odds: p.odds, hours_to_start: (Date.parse(p.start_at) - now) / 3600e3, signals: signals(p), model_pct: isPlayerMarket(p.market_key) ? null : modelPct(p, football, us),
      same_match: rows.filter((x) => x.id !== p.id && x.sport === p.sport && x.match_key === p.match_key).map((x) => x.label).slice(0, 4), news: found[p.id] ?? [] })),
      past.map((x) => ({ label: x.label, match: x.home + " – " + x.away, sport: x.sport, rules: x.rules, odds: x.odds, verdict: x.status === "approved" ? "publish" : "reject", reason: x.review_reason, result: x.result, news: (x.news ?? []).map((y: any) => y.title) })));
    verdicts = r.verdicts ?? {}; error = r.error;
  }
  const save = rows.map((p) => ({ id: p.id, news: found[p.id] ?? [], ai: verdicts[p.id] ? { ...verdicts[p.id], seen: (found[p.id] ?? []).map((x) => x.url) } : null }));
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
  const gpt = await Promise.resolve(news?.gptStatus?.()).catch(() => null);
  return { on: gpt?.on ?? false, usd: gpt?.usd ?? 0, usd_cap: gpt?.usd_cap ?? 0, decided: d?.decided ?? 0, approved: d?.approved ?? 0, judged: d?.judged ?? 0, agree: d?.agree ?? 0, results: by };
}
