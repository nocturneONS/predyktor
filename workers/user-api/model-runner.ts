// Silniki predykcji po każdej partii kursów: próba na żywo, propozycje do poczekalni i trasy panelu.
//   GET  /admin/models            egzaminy, próba na żywo i włączniki
//   POST /admin/models/:sport {enabled}   włącz albo wyłącz propozycje dyscypliny
import { HOME_COUNTRY, type Country } from "../shared/bookmakers";
import { EXAMS } from "../shared/model-exams";
import { compare, F1_DUELS, F1_PLACES, goodPicks, isModelSport, MODEL_SPORTS, modelProposal, type Candidate, type ModelProbs, type ModelSport } from "../shared/model-rule";
import type { Proposal } from "../shared/drop-rules";
import { MIN_DIFF_PP, r1, type Difference } from "../shared/value-differences";
import { isPlayerSport, playerCandidates } from "./player-models";
import { loadOffers, type Offer } from "./sport-tips";
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;

type Row = { key: string; start_at?: string; model: string; market?: string; runner?: string; p: number };
/** Predykcje nie starsze niż 2 dni. Mecze w USA łączymy po drużynach i porze, CS2 po numerze, wyścig po sezonie i nazwie. */
export async function loadProbs(sql: Sql, sport: ModelSport): Promise<(o: Offer) => ModelProbs | undefined> {
  if (sport === "f1") {
    const rows = await sql`SELECT season || '|' || race AS key, model, market, runner, p::float8 AS p FROM public.f1_predictions WHERE start_at > now() AND predicted_at > now() - interval '48 hours'` as Row[], by = new Map<string, ModelProbs>();
    const name: Record<string, string> = { ...Object.fromEntries(Object.entries(F1_DUELS).map(([k, v]) => [v, k])), ...Object.fromEntries(Object.entries(F1_PLACES).map(([k, v]) => [v.market, k])) };
    for (const r of rows) { if (!name[r.market!]) continue; const g = by.get(r.key) ?? { model: r.model, p: new Map() }; by.set(r.key, g); g.p.set(name[r.market!] + ":" + r.runner, r.p); }
    return (o) => by.get(o.match_key);
  }
  const two = (market: string, r: Row): ModelProbs => ({ model: r.model, p: new Map([[market + ":home", r.p], [market + ":away", 1 - r.p]]) });
  if (sport === "cs2") {
    const rows = await sql`SELECT match_id::text AS key, model, p_home::float8 AS p FROM public.cs2_predictions WHERE start_at > now() - interval '1 hour' AND predicted_at > now() - interval '48 hours'` as Row[], by = new Map(rows.map((r) => [r.key, r]));
    return (o) => { const r = by.get(o.match_key); return r && two("CS2_WINNER", r); };
  }
  const rows = await sql`SELECT home || '|' || away AS key, start_at, model, p_home::float8 AS p FROM public.us_predictions WHERE sport = ${sport} AND start_at > now() - interval '1 hour' AND predicted_at > now() - interval '48 hours'` as Row[];
  return (o) => { const r = rows.find((x) => x.key === o.home_key + "|" + o.away_key && Math.abs(Date.parse(x.start_at!) - Date.parse(o.start_at)) < 12 * 3600e3); return r && two(sport.toUpperCase() + "_WINNER", r); };
}

/** Kandydaci dyscypliny: każdy zakład, który spełnia zasady, i wszystkie porównania (do kursu zamknięcia w próbie). W NFL także zakłady na zawodników. */
export async function modelPicks(sql: Sql, sport: ModelSport, offers: Offer[]): Promise<{ picks: Candidate[]; all: Candidate[] }> {
  const at = await loadProbs(sql, sport), players = isPlayerSport(sport) ? await playerCandidates(sql, sport, offers) : [];
  const lists = [...offers.map((o) => compare(o, at(o))), players];
  return { picks: lists.flatMap(goodPicks), all: lists.flat() };
}
/** Market Edge: Euroliga, NFL, Counter-Strike i Formuła 1 (NHL liczy value-differences). Rynek na dwie strony = jeden wpis od strony faworyta modelu; miejsca w wyścigu = osobno każdy kierowca. */
export function offerDifferences(all: Candidate[]): Difference[] {
  const pick = new Map<string, Candidate>(), out: Candidate[] = [];
  for (const c of all) {
    if (Math.abs(c.p_model - c.p_market) * 100 < MIN_DIFF_PP) continue;
    if (F1_PLACES[c.market_key]) { out.push(c); continue; }
    const k = [c.offer.sport, c.offer.match_key, c.market_key, ...c.selection.selection_key.split(">").sort()].join(":").replace(/:(home|away)$/, ""), old = pick.get(k);
    if (!old || c.p_model > old.p_model) pick.set(k, c);
  }
  return [...out, ...pick.values()].map((c): Difference => {
    const o = c.offer, f1 = o.sport === "f1", ref = o.refs.find((r) => r.provider === "superbet") ?? o.refs[0];
    return { sport: o.sport as Difference["sport"], event_id: o.sport === "nfl" || o.sport === "euroleague" ? `${o.sport}:${ref!.provider}:${ref!.id}` : `${o.sport}:${o.match_key}`, event_start: o.start_at, home: o.home, away: o.away, competition: o.league, market: f1 ? c.market_key : "winner", selection: c.selection.selection_key, ...(f1 ? { label: c.selection.label } : {}), line: null,
      model_pct: r1(c.p_model * 100), market_pct: r1(c.p_market * 100), diff_pp: r1((c.p_model - c.p_market) * 100), books: c.books, odds: c.selection.best!.odds, provider: c.selection.best!.provider,
      quotes: c.selection.books.map((b) => ({ provider: b.provider, odds: b.current, fair_pct: r1((c.fair.get(b.provider) ?? c.p_market) * 100), ...(b.open > 1 ? { open: b.open } : {}) })) };
  });
}
/** Błąd jednej dyscypliny nie zabiera pozostałych. */
export async function modelDifferences(sql: Sql, country: Country = HOME_COUNTRY): Promise<Difference[]> {
  const lists = await Promise.all((["euroleague", "nfl", "cs2", "f1"] as const).map(async (sport) => {
    try { const offers = await loadOffers(sql as any, sport, false, country), at = await loadProbs(sql, sport); return offerDifferences(offers.flatMap((o) => compare(o, at(o), 1))); }
    catch (e) { console.error(JSON.stringify({ event: "model_differences_failed", sport, message: e instanceof Error ? e.message : String(e) })); return []; }
  }));
  return lists.flat();
}
/** Propozycje włączonej dyscypliny. Zakładu, o którym admin już zdecydował, nie zmienia zapis w rule-runner. */
export async function modelProposals(sql: Sql, sport: ModelSport, picks: Candidate[]): Promise<Proposal[]> {
  if (!picks.length || !(await sql`SELECT 1 FROM app_private.model_switches WHERE sport = ${sport} AND enabled`).length) return [];
  return picks.map(modelProposal);
}
/** Próba na żywo: zakład zapisany raz zostaje na stałe, potem zmienia się tylko ostatnia szansa z kursów (przed meczem). */
export async function recordTrials(sql: Sql, sport: ModelSport, r: { picks: Candidate[]; all: Candidate[] }): Promise<number> {
  const row = (c: Candidate) => ({ match_key: c.offer.match_key, league: c.offer.league, home: c.offer.home, away: c.offer.away, home_key: c.offer.home_key, away_key: c.offer.away_key, start_at: c.offer.start_at, market_key: c.market_key, selection_key: c.selection.selection_key, label: c.selection.label, line: c.selection.line,
    model: c.model, p_model: Number(c.p_model.toFixed(4)), p_market: Number(c.p_market.toFixed(4)), odds: c.selection.best!.odds, odds_source: c.selection.best!.provider, books: c.books });
  if (r.all.length) await sql`UPDATE app_private.model_trials t SET last_market = x.p_market, last_seen_at = now(), start_at = x.start_at FROM jsonb_to_recordset(${JSON.stringify(r.all.map(row))}::jsonb) AS x(match_key text, market_key text, selection_key text, p_market real, start_at timestamptz)
    WHERE t.sport = ${sport} AND t.match_key = x.match_key AND t.market_key = x.market_key AND t.selection_key = x.selection_key AND t.result IS NULL AND x.start_at > now()`;
  if (!r.picks.length) return 0;
  return (await sql`INSERT INTO app_private.model_trials (sport, match_key, league, home, away, home_key, away_key, start_at, market_key, selection_key, line, label, model, p_model, p_market, odds, odds_source, books, last_market)
    SELECT ${sport}, x.match_key, x.league, x.home, x.away, x.home_key, x.away_key, x.start_at, x.market_key, x.selection_key, x.line, x.label, x.model, x.p_model, x.p_market, x.odds, x.odds_source, x.books, x.p_market
    FROM jsonb_to_recordset(${JSON.stringify(r.picks.map(row))}::jsonb) AS x(match_key text, league text, home text, away text, home_key text, away_key text, start_at timestamptz, market_key text, selection_key text, line numeric, label text, model text, p_model real, p_market real, odds numeric, odds_source text, books int)
    WHERE x.start_at > now() ON CONFLICT DO NOTHING RETURNING match_key`).length;
}

export const isModelRoute = (path: string) => path === "/admin/models" || /^\/admin\/models\/[a-z0-9]{2,12}$/.test(path);
type Deps = { json(body: unknown, status?: number): Response; error(status: number, code: string, message: string): Response; readJson(): Promise<Record<string, unknown> | null>; userId: string };
export async function handleModels(request: Request, url: URL, sql: Sql, d: Deps): Promise<Response | null> {
  if (url.pathname === "/admin/models" && request.method === "GET") {
    const [on, trial, open] = await Promise.all([
      sql`SELECT sport, enabled, changed_at FROM app_private.model_switches`,
      sql`SELECT sport, count(*)::int AS bets, count(*) FILTER (WHERE result IN ('won','lost'))::int AS settled, count(*) FILTER (WHERE result = 'won')::int AS won, min(first_seen_at) AS since,
          (sum(CASE result WHEN 'won' THEN odds - 1 WHEN 'lost' THEN -1 END))::float8 AS profit, avg(p_model) FILTER (WHERE result IN ('won','lost'))::float8 AS p_model, avg(p_market) FILTER (WHERE result IN ('won','lost'))::float8 AS p_market,
          avg(last_market - p_market) FILTER (WHERE start_at < now())::float8 AS moved FROM app_private.model_trials GROUP BY sport`,
      sql`SELECT sport, home, away, label, start_at, p_model::float8, last_market::float8 AS p_market, odds::float8 AS odds, odds_source FROM app_private.model_trials WHERE start_at > now() ORDER BY start_at LIMIT 60`]);
    return d.json({ models: MODEL_SPORTS.map((sport) => ({ sport, enabled: on.find((x) => x.sport === sport)?.enabled ?? false, changed_at: on.find((x) => x.sport === sport)?.changed_at ?? null, exam: EXAMS[sport], trial: trial.find((x) => x.sport === sport) ?? null, open: open.filter((x) => x.sport === sport) })) });
  }
  const sport = url.pathname.split("/")[3]; if (request.method !== "POST" || !sport) return null;
  if (!isModelSport(sport)) return d.error(404, "unknown_model", "Nie ma takiego modelu.");
  const b = await d.readJson(); if (!b || Object.keys(b).length !== 1 || typeof b.enabled !== "boolean") return d.error(400, "invalid_switch", "Body needs enabled true or false");
  const r = await sql`INSERT INTO app_private.model_switches (sport, enabled, changed_by) VALUES (${sport}, ${b.enabled}, ${d.userId}::uuid) ON CONFLICT (sport) DO UPDATE SET enabled = excluded.enabled, changed_by = excluded.changed_by, changed_at = now() RETURNING sport, enabled`;
  return d.json({ model: r[0] });
}
