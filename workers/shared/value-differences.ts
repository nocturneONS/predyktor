// Sekcja „Market Edge” (do 24.12.2026 „Value Bets”): wszystkie rozbieżności model–bukmacher, dla każdej dyscypliny tak samo (decyzja właściciela 23.12.2026).
// Różnica dotyczy typu modelu: +pp = model daje mu więcej niż bukmacherzy, −pp = bukmacherzy dają mu więcej.
// Liczone po każdej partii kursów i zapisywane w prywatnym R2; ruch kursu nie ma tu znaczenia. Remis nigdy nie jest typem.
import { countryKey, HOME_COUNTRY, scoped, type Scope } from "./bookmakers";
import { footballRows } from "./football-country";
import { attachDecisions, loadTennisBooks } from "./tennis-country";
import { TEAM_NAMES } from "./us-drops";
export const DIFFERENCES_KEY = "value/differences.json";
/** Mniejsza różnica może być błędem statystycznym, więc nie trafia do Value Bets (decyzja właściciela 23.12.2026, 16:57). */
export const MIN_DIFF_PP = 5;
const MAX_AGE_MS = 12 * 3600e3;

/** Kurs jednego bukmachera i szansa, jaką z niego widać po odjęciu marży (rewers kafelka, od 25.12.2026). open: kurs otwarcia, gdy go znamy (27.12.2026). */
export type Quote = { provider: string; odds: number; fair_pct: number; open?: number };
const opened = (v: unknown) => (Number(v) > 1 ? { open: Number(v) } : {});
export type Difference = {
  sport: "football" | "tennis" | "nba" | "euroleague" | "nhl" | "nfl" | "cs2" | "f1"; event_id: string; event_start: string; home: string; away: string; competition: string;
  /** Formuła 1: pełny klucz rynku (F1_PODIUM) i nazwa wyboru w label. */ market: string; selection: string; label?: string; line: number | null;
  model_pct: number; market_pct: number; diff_pp: number; books: number; odds: number; provider: string; quotes: Quote[];
};
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> }

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export const r1 = (v: number) => Math.round(v * 10) / 10;

/** Szanse z kursów bez marży (metoda potęgowa, jak w modelu). Niepełny lub niemożliwy zestaw kursów = null. */
export function fairProbs(odds: Array<number | undefined>): number[] | null {
  if (odds.some((o) => !Number.isFinite(o) || o! <= 1)) return null;
  const q = odds.map((o) => 1 / o!), sum = q.reduce((a, b) => a + b, 0);
  if (sum < 0.95 || sum > 1.3) return null;
  let lo = 0.3, hi = 3;
  for (let i = 0; i < 50; i++) { const k = (lo + hi) / 2; if (q.reduce((a, b) => a + b ** k, 0) > 1) lo = k; else hi = k; }
  return q.map((v) => v ** lo);
}

type Side = { selection: string; model: number; market: number; odds: number; provider: string; quotes: Quote[] };
const byOdds = (q: Quote[]) => q.sort((a, b) => b.odds - a.odds);
/** Jeden wpis na rynek: typ modelu, a gdy tam jest zgodność — druga strona, jeśli to ona się nie pokrywa. */
function pickSide(sides: Side[]): Side | null {
  const big = (s: Side) => Math.abs(s.model - s.market) * 100 >= MIN_DIFF_PP;
  const [first, ...rest] = [...sides].sort((a, b) => b.model - a.model);
  return first && big(first) ? first : rest.find(big) ?? null;
}

export type FootballOffer = { id: string; provider: string; league: string; start_at: string; home: string; away: string; home_team: string; away_team: string;
  p_home: number; p_away: number; p_over25: number; p_under25: number; p_btts_yes: number; p_btts_no: number; odds: Record<string, number> | null; opens?: Record<string, number> | null };
const FOOTBALL = [["winner", null, ["home", "draw", "away"]], ["goals", 2.5, ["over25", "under25"]], ["btts", null, ["btts_yes", "btts_no"]]] as const;

/** Ten sam mecz u kilku bukmacherów: liga, nazwy z modelu i dzień. */
export const footballGame = (r: Pick<FootballOffer, "league" | "home_team" | "away_team" | "start_at">) => [r.league, r.home_team, r.away_team, new Date(r.start_at).toISOString().slice(0, 10)].join("|");

export function footballDifferences(rows: FootballOffer[], now: number): Difference[] {
  const games = new Map<string, FootballOffer[]>();
  for (const r of rows) {
    if (Date.parse(r.start_at) <= now) continue;
    const key = footballGame(r);
    games.set(key, [...(games.get(key) ?? []), r]);
  }
  return [...games.values()].flatMap((g) => {
    const main = g.find((r) => r.provider === "superbet") ?? g[0];
    return FOOTBALL.flatMap(([market, line, picks]) => {
      const books = g.flatMap((r) => { const p = fairProbs(picks.map((k) => r.odds?.[k])); return p ? [{ r, p }] : []; });
      if (!books.length) return [];
      const side = pickSide(picks.flatMap((k, i) => {
        if (k === "draw") return [];
        const best = books.reduce((a, b) => (b.r.odds![k] > a.r.odds![k] ? b : a)).r;
        return [{ selection: k, model: Number((main as any)["p_" + k]), market: median(books.map((b) => b.p[i])), odds: best.odds![k], provider: best.provider,
          quotes: byOdds(books.map((b) => ({ provider: b.r.provider, odds: b.r.odds![k], fair_pct: r1(b.p[i] * 100), ...opened(b.r.opens?.[k]) }))) }];
      }));
      return side ? [entry("football", main.id, main.start_at, main.home, main.away, main.league, market, line, side, books.length)] : [];
    });
  });
}

export type TennisDecision = { event_id: string; start_at: string; home: string; away: string; tournament: string | null; model: { p_a: number | null } | null;
  market: { p_a: number | null; quotes?: Array<{ provider: string; odds_a: number; odds_b: number }> } | null; checks: Array<{ id: string; ok: boolean }> | null;
  opens?: Array<{ provider: string; side: string; open: number }> | null };

export function tennisDifferences(rows: TennisDecision[], now: number): Difference[] {
  return rows.flatMap((r) => {
    const pm = r.model?.p_a, pk = r.market?.p_a, quotes = r.market?.quotes ?? [];
    const usable = !(r.checks ?? []).some((c) => !c.ok && ["event_scheduled", "identity", "prediction_fresh"].includes(c.id));
    if (Date.parse(r.start_at) <= now || !usable || pm == null || pk == null || !quotes.length) return [];
    const best = (k: "odds_a" | "odds_b") => quotes.reduce((a, b) => (b[k] > a[k] ? b : a));
    const a = best("odds_a"), b = best("odds_b");
    const quoted = (i: 0 | 1) => byOdds(quotes.flatMap((q) => { const p = fairProbs([q.odds_a, q.odds_b]); return p ? [{ provider: q.provider, odds: i ? q.odds_b : q.odds_a, fair_pct: r1(p[i] * 100), ...opened(r.opens?.find((o) => o.provider === q.provider && o.side === (i ? "PARTICIPANT_B" : "PARTICIPANT_A"))?.open) }] : []; }));
    const side = pickSide([{ selection: "player_a", model: pm, market: pk, odds: a.odds_a, provider: a.provider, quotes: quoted(0) }, { selection: "player_b", model: 1 - pm, market: 1 - pk, odds: b.odds_b, provider: b.provider, quotes: quoted(1) }]);
    return side ? [entry("tennis", r.event_id, r.start_at, r.home, r.away, r.tournament ?? "", "winner", null, side, quotes.length)] : [];
  });
}

/** NBA i NHL (właściciel, 27.12.2026, 14:41): tylko zwycięzca meczu. Sucha predykcja (us/daily.py) nie zna kontuzji ani bramkarza, więc duża różnica często oznacza reakcję bukmacherów na taką wiadomość. */
export type UsOffer = { sport: "nba" | "nhl"; id: string; provider: string; start_at: string; home: string; away: string; p_home: number; odds: Record<string, number> | null; opens?: Record<string, number> | null };
export function usDifferences(rows: UsOffer[], now: number): Difference[] {
  const games = new Map<string, UsOffer[]>();
  for (const r of rows) {
    if (Date.parse(r.start_at) <= now) continue;
    // Mecze w USA zaczynają się około północy UTC, a bukmacherzy podają godzinę z różnicą kilku minut.
    const key = [r.sport, r.home, r.away, new Date(Date.parse(r.start_at) - 8 * 3600e3).toISOString().slice(0, 10)].join("|"); games.set(key, [...(games.get(key) ?? []), r]);
  }
  return [...games.values()].flatMap((g) => {
    const main = g.find((r) => r.provider === "superbet") ?? g[0]!, books = g.flatMap((r) => { const p = fairProbs([r.odds?.home, r.odds?.away]); return p ? [{ r, p }] : []; }); if (!books.length) return [];
    const side = pickSide((["home", "away"] as const).map((k, i) => {
      const best = books.reduce((a, b) => (b.r.odds![k]! > a.r.odds![k]! ? b : a)).r;
      return { selection: k, model: i ? 1 - Number(main.p_home) : Number(main.p_home), market: median(books.map((b) => b.p[i]!)), odds: best.odds![k]!, provider: best.provider,
        quotes: byOdds(books.map((b) => ({ provider: b.r.provider, odds: b.r.odds![k]!, fair_pct: r1(b.p[i]! * 100), ...opened(b.r.opens?.[k]) }))) };
    }));
    const name = (c: string) => TEAM_NAMES[main.sport][c] ?? c;
    return side ? [entry(main.sport, `${main.sport}:${main.provider}:${main.id}`, main.start_at, name(main.home), name(main.away), main.sport.toUpperCase(), "winner", null, side, books.length)] : [];
  });
}

function entry(sport: Difference["sport"], id: string, start: string, home: string, away: string, competition: string, market: Difference["market"], line: number | null, s: Side, books: number): Difference {
  return { sport, event_id: id, event_start: new Date(start).toISOString(), home, away, competition, market, selection: s.selection, line,
    model_pct: r1(s.model * 100), market_pct: r1(s.market * 100), diff_pp: r1((s.model - s.market) * 100), books, odds: s.odds, provider: s.provider, quotes: s.quotes };
}

/** Po partii kursów: policz i zapisz. Tylko tryb admina (uprawnienia do prognoz), użytkownik czyta gotowy plik. */
export async function refreshDifferences(sql: Sql, bucket: Bucket, now = new Date(), scope: Scope = HOME_COUNTRY, more: Difference[] = []): Promise<{ football: number; tennis: number; us: number; football_model_at: string | null; tennis_model_at: string | null }> {
  const [football, tennis, models, us] = await Promise.all([
    scoped(scope, async (country) => country !== HOME_COUNTRY ? footballRows(sql, country).then((rows) => rows.map((r) => ({ ...r, odds: Object.fromEntries((r.prices ?? []).map((o) => [o.pick, o.price])), opens: Object.fromEntries((r.prices ?? []).map((o) => [o.pick, o.open_price])) })))
    : await sql`SELECT m.provider_match_id AS id, m.provider, m.league, m.start_at, m.home, m.away, p.home_team, p.away_team,
        p.p_home::float8, p.p_away::float8, p.p_over25::float8, p.p_under25::float8, p.p_btts_yes::float8, p.p_btts_no::float8,
        (SELECT json_object_agg(o.pick, o.price::float8) FROM public.football_odds o WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS odds,
        (SELECT json_object_agg(o.pick, o.open_price::float8) FROM public.football_odds o WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS opens
      FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id)
      WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.start_at` as any[]),
    sql`SELECT DISTINCT ON (d.event_id) d.event_id::text, e.scheduled_at AS start_at, e.tournament_name AS tournament, pa.display_name AS home, pb.display_name AS away,
        d.decision->'model' AS model, d.decision->'market' AS market, d.decision->'checks' AS checks,
        (SELECT json_agg(json_build_object('provider', ep.provider, 'side', o.canonical_selection_id, 'open', f.first_update_odds::float8))
          FROM public.tennis_event_provider_ids ep JOIN public.tennis_event_markets tm ON tm.event_provider_id = ep.id JOIN public.tennis_event_outcomes o ON o.market_id = tm.id JOIN public.tennis_event_odds_first_update f ON f.outcome_id = o.id
          WHERE ep.event_id = d.event_id AND tm.canonical_market_id = 'TENNIS_MATCH_WINNER') AS opens
      FROM app_private.pick_engine_decisions d JOIN public.tennis_events e ON e.id = d.event_id
      JOIN public.tennis_players pa ON pa.id = e.player_a_id JOIN public.tennis_players pb ON pb.id = e.player_b_id
      WHERE e.scheduled_at > now() AND d.decided_at > now() - interval '6 hours' ORDER BY d.event_id, d.decided_at DESC, d.id DESC`,
    // Świeżość modeli dla panelu „Stan systemu”.
    sql`SELECT (SELECT max(predicted_at) FROM public.football_predictions) AS football, (SELECT max(predicted_at) FROM public.ml_v2_predictions) AS tennis`,
    // Błąd w NBA lub NHL nie zabiera piłki i tenisa.
    scoped(scope, async (country) => await sql`WITH u AS (SELECT DISTINCT ON (sport, home, away, game_day) sport, home, away, start_at, p_home::float8 AS p_home FROM public.us_predictions WHERE sport IN ('nba','nhl') AND start_at > now() ORDER BY sport, home, away, game_day, predicted_at DESC)
      SELECT 'nba' AS sport, m.provider_match_id AS id, m.provider, m.start_at, m.home, m.away, u.p_home, json_object_agg(o.pick, o.price::float8) AS odds, json_object_agg(o.pick, o.open_price::float8) AS opens
        FROM u JOIN public.nba_matches m ON u.sport = 'nba' AND m.home = u.home AND m.away = u.away AND m.start_at BETWEEN u.start_at - interval '12 hours' AND u.start_at + interval '12 hours' JOIN public.nba_odds o USING (provider, provider_match_id)
        WHERE m.start_at > now() AND o.active AND o.pick IN ('home','away') AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) GROUP BY 2, 3, 4, 5, 6, 7
      UNION ALL SELECT 'nhl', m.provider_match_id, m.provider, m.start_at, m.home, m.away, u.p_home, json_object_agg(o.pick, o.price::float8), json_object_agg(o.pick, o.open_price::float8)
        FROM u JOIN public.nhl_matches m ON u.sport = 'nhl' AND m.home = u.home AND m.away = u.away AND m.start_at BETWEEN u.start_at - interval '12 hours' AND u.start_at + interval '12 hours' JOIN public.nhl_odds o USING (provider, provider_match_id)
        WHERE m.start_at > now() AND o.active AND o.pick IN ('home','away') AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) GROUP BY 2, 3, 4, 5, 6, 7` as any[]).catch((e: unknown) => { console.error(JSON.stringify({ event: "us_differences_failed", message: e instanceof Error ? e.message : String(e) })); return [] as any[]; }),
  ]);
  const stamp = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  const f = footballDifferences(football as unknown as FootballOffer[], now.getTime()), decisions = tennis as unknown as TennisDecision[],
    // Poza Polską szansa Owl jest ta sama, a kursy pochodzą od bukmacherów danego kraju; „all”: od wszystkich razem z polskimi.
    t = tennisDifferences(scope === HOME_COUNTRY ? decisions : attachDecisions(await loadTennisBooks(sql, scope), decisions, scope === "all"), now.getTime()), u = usDifferences(us as unknown as UsOffer[], now.getTime());
  await bucket.put(countryKey(DIFFERENCES_KEY, scope), JSON.stringify({ generated_at: now.toISOString(), min_diff_pp: MIN_DIFF_PP, items: [...f, ...t, ...u, ...more] }), { httpMetadata: { contentType: "application/json" } });
  return { football: f.length, tennis: t.length, us: u.length + more.length, football_model_at: stamp(models[0]?.football), tennis_model_at: stamp(models[0]?.tennis) };
}

export async function readDifferences(bucket: Pick<Bucket, "get">, now = Date.now(), scope: Scope = HOME_COUNTRY): Promise<{ generated_at: string | null; min_diff_pp: number; items: Difference[] }> {
  const empty = { generated_at: null, min_diff_pp: MIN_DIFF_PP, items: [] };
  const object = await bucket.get(countryKey(DIFFERENCES_KEY, scope));
  if (!object) return empty;
  const d = JSON.parse(await object.text()) as { generated_at: string; min_diff_pp: number; items: Difference[] };
  if (!Array.isArray(d.items) || now - Date.parse(d.generated_at) > MAX_AGE_MS) return empty;
  return { ...d, min_diff_pp: MIN_DIFF_PP, items: d.items.filter((i) => Date.parse(i.event_start) > now && Math.abs(i.diff_pp) >= MIN_DIFF_PP).sort((a, b) => Math.abs(b.diff_pp) - Math.abs(a.diff_pp)) };
}
