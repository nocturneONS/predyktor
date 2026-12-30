// Statystyki do szczegółów typu poza tenisem (właściciel, 27.12.2026): jeden kształt dla wszystkich dyscyplin, zamrażany przy publikacji.
// NBA: public.nba_form (nba-stats.ts). Piłka, hokej, NFL, Euroliga i Formuła 1: public.team_form (standings/team_form.py). CS2: wprost z public.cs2_matches (PandaScore).
import { nbaTipStats, type Game, type Row } from "./nba-stats";
import { RACE_NAMES } from "../shared/f1-offers";
import { F1_DUELS, F1_PLACES } from "../shared/model-rule";
import { overAt } from "./player-models";
import type { Sport } from "./sport-tips";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
type Block = Record<string, number | null>;
type Teams = { sport: string; home: string; away: string; home_key: string; away_key: string };
/** games: data, rywal, u siebie, zdobyte, stracone; h2h: rywal -> wygrane, remisy, porażki, [data, u siebie, zdobyte, stracone]. W piłce na końcu żółte i czerwone kartki obu drużyn razem. */
type View = { n: number; league?: string; s: Block; l5: Block; games: [string, string, number, number, number, number?, number?][]; h2h: Record<string, [number, number, number, [string, number, number, number, number?, number?][]]> };
const cards = (yellow?: number, red?: number) => (yellow === undefined || red === undefined ? {} : { cards: [yellow, red] as [number, number] });
/** MLS: źródło ma same wyniki, bez strzałów i xG. */
const MLS_ROWS = ["gf", "ga", "won", "draws"];
const ROWS: Record<string, string[]> = { football: ["xg", "xga", "sot", "conv"], nhl: ["gf", "ga", "sog", "pp", "pk"], cs2: ["won", "maps"], nfl: ["npf", "npa", "nyds", "nydsa", "ntov"], euroleague: ["epf", "epa", "won", "etp"] };
const outcome = (own: number, other: number) => (own === other ? { win: false, draw: true } : { win: own > other });
const latest = (...d: (string | undefined)[]) => d.filter(Boolean).sort().pop() ?? null;

/** Typ na liczbę goli albo „obie drużyny strzelą”: zamiast xG i strzałów same gole, z sezonu i z 5 ostatnich meczów (właściciel, 27.12.2026, 14:07). */
export function goalRows(home: View, away: View, market: string, side: string, line: number | null): Row[] | null {
  const btts = market === "FOOTBALL_BTTS", totals = /^(FOOTBALL|NHL)_TOTAL_GOALS/.test(market); if (!btts && !(totals && line !== null)) return null;
  const mean = (l: View["games"], f: (g: View["games"][number]) => number, d = 2) => (l.length ? Number((l.reduce((s, g) => s + f(g), 0) / l.length).toFixed(d)) : null), low = side === "under" || side === "no";
  const row = (key: string, f: (g: View["games"][number]) => number, more: Partial<Row> = {}, d = 2): Row => { const pair = (v: View): [number | null, number | null] => [mean(v.games, f, d), mean(v.games.slice(0, 5), f, d)]; return { key, a: pair(home), b: pair(away), ...more }; };
  const sum = (g: View["games"][number]) => g[3] + g[4];
  return [row("gf", (g) => g[3]), row("ga", (g) => g[4]), row("total", sum, low ? { low: true } : {}),
    btts ? row("btts", (g) => (g[3] > 0 && g[4] > 0 ? 100 : 0), low ? { low: true } : {}, 0) : low ? row("under", (g) => (sum(g) < line! ? 100 : 0), { line: line! }, 0) : row("over", (g) => (sum(g) > line! ? 100 : 0), { line: line! }, 0)];
}

function match(source: string, o: Teams, home: View, away: View, oppName: (key: string) => string, goals: Row[] | null = null) {
  const games = (v: View): Game[] => v.games.slice(0, 10).map(([date, opp, at, own, other, yellow, red]) => ({ date, opp: oppName(opp), home: !!at, ...outcome(own, other), score: `${own}:${other}`, ...cards(yellow, red) }));
  const pair = (v: View, k: string): [number | null, number | null] => [v.s[k] ?? null, v.l5[k] ?? null];
  const [a = 0, d = 0, b = 0, met = []] = home.h2h[o.away_key] ?? [];
  return { source, kind: "match" as const, sport: o.sport, as_of: latest(home.games[0]?.[0], away.games[0]?.[0]),
    a: { code: o.home_key, name: o.home, n: home.n, games: games(home) }, b: { code: o.away_key, name: o.away, n: away.n, games: games(away) },
    h2h: { a, b, ...(o.sport === "football" ? { d } : {}), games: met.map(([date, at, own, other, yellow, red]) => ({ date, home: !!at, score: at ? `${own}:${other}` : `${other}:${own}`, ...cards(yellow, red) })) },
    rows: goals ?? (home.league === "MLS" ? MLS_ROWS : ROWS[o.sport]!).map((key): Row => ({ key, a: pair(home, key), b: pair(away, key) })).filter((r) => r.a[0] !== null && r.b![0] !== null) };
}

type Cs2 = { day: string; home_id: string; away_id: string; home: string; away: string; home_maps: number; away_maps: number; recent: boolean };
/** Procent wygranych meczów i map z ostatnich 6 miesięcy i z 5 ostatnich meczów. */
export function cs2View(rows: Cs2[], id: string, rival: string): View {
  const all = rows.filter((r) => r.home_id === id || r.away_id === id).map((r) => { const at = r.home_id === id; return { recent: r.recent, opp: at ? r.away_id : r.home_id, g: [r.day, at ? r.away : r.home, at ? 1 : 0, Number(at ? r.home_maps : r.away_maps), Number(at ? r.away_maps : r.home_maps)] as View["games"][number] }; });
  const now = all.filter((x) => x.recent).map((x) => x.g), met = all.filter((x) => x.opp === rival).map((x) => x.g);
  const pct = (x: number, y: number) => (y ? Math.round(x / y * 100) : null), won = (l: typeof now) => l.filter((g) => g[3] > g[4]).length;
  const block = (l: typeof now): Block => { const f = l.reduce((s, g) => s + g[3], 0), a = l.reduce((s, g) => s + g[4], 0); return { won: pct(won(l), l.length), maps: pct(f, f + a) }; };
  return { n: now.length, s: block(now), l5: block(now.slice(0, 5)), games: now, h2h: { [rival]: [won(met), 0, met.length - won(met), met.slice(0, 5).map((g) => [g[0], g[2], g[3], g[4]])] } };
}

// ---------- zawodnicy NFL i NHL oraz kierowcy Formuły 1 (właściciel, 30.12.2026, 9:44) ----------
/** Kolumny meczu zawodnika w player_form: dzień, rywal, u siebie, potem te liczby. Obok zakładu pokazujemy to, z czego się bierze. */
const NFL_COL: Record<string, number> = { pass_yds: 3, pass_cmp: 4, pass_att: 5, pass_td: 6, rush_yds: 7, carries: 8, rec_yds: 9, rec: 10, targets: 11 };
const NFL_SETS: Record<string, string[]> = { pass_yds: ["pass_yds", "pass_att", "pass_cmp", "cover"], pass_cmp: ["pass_cmp", "pass_att", "pass_yds", "cover"], pass_att: ["pass_att", "pass_cmp", "cover"], pass_td: ["pass_td", "pass_yds", "pass_att", "cover"], rush_yds: ["rush_yds", "carries", "cover"], carries: ["carries", "rush_yds", "cover"], rec_yds: ["rec_yds", "rec", "targets", "cover"], rec: ["rec", "targets", "rec_yds", "cover"] };
/** Hokej: gole, asysty, punkty, celne strzały, minuty na lodzie (hockey/players.py, MoneyPuck za zgodą). */
const NHL_COL: Record<string, number> = { goals: 3, assists: 4, points: 5, shots: 6, toi: 7 };
const NHL_SETS: Record<string, string[]> = { goals: ["goals", "shots", "toi", "cover"], assists: ["assists", "points", "toi", "cover"], points: ["points", "goals", "assists", "cover"], shots: ["shots", "goals", "toi", "cover"] };
export function usPlayer(p: { name: string; team: string; n: number; games: any[][] }, o: Teams, stat: string, side: string, line: number | null) {
  const nhl = o.sport === "nhl", COL = nhl ? NHL_COL : NFL_COL, set = (nhl ? NHL_SETS : NFL_SETS)[stat], col = COL[stat]; if (!col || !set || !p.games.length || (p.team !== o.home_key && p.team !== o.away_key)) return null;
  const over = side !== "under", hit = (v: number) => (line === null || v === line ? undefined : over ? v > line : v < line), r1 = (v: number) => Number(v.toFixed(1)), last = p.games.slice(0, 5);
  const mean = (l: any[][], c: number) => r1(l.reduce((s, g) => s + Number(g[c]), 0) / l.length), share = (l: any[][]) => (line === null ? null : r1(l.filter((g) => hit(Number(g[col]))).length / l.length * 100));
  const games = p.games.slice(0, 10).map((g): Game => { const value = Number(g[col]), h = hit(value); return { date: g[0], opp: g[1], home: !!g[2], value, ...(h === undefined ? {} : { hit: h }) }; });
  const home = p.team === o.home_key;
  return { source: "player_form", kind: "player" as const, sport: o.sport, as_of: p.games[0]![0], player: { name: p.name, team: p.team, team_name: home ? o.home : o.away, n: p.n }, opponent: { code: home ? o.away_key : o.home_key, name: home ? o.away : o.home },
    stat, side: over ? "over" : "under", line, covered: games.filter((g) => g.hit).length, games, rows: set.map((key): Row => ({ key, a: key === "cover" ? [share(p.games), share(last)] : [mean(p.games, COL[key]!), mean(last, COL[key]!)] })) };
}
async function usPlayerStats(sql: Sql, o: Teams, market: string, selection: string, line: number | null) {
  const [key, side] = selection.split("|"), r = (await sql`SELECT name, team, stats FROM public.player_form WHERE sport = ${o.sport} AND key = ${key} AND updated_at > now() - interval '4 days'`)[0];
  return r?.stats?.games ? usPlayer({ name: r.name, team: r.team, n: r.stats.n, games: r.stats.games }, o, market.slice(11).toLowerCase(), side ?? "over", line) : null;
}
/** Wyścig kierowcy: dzień, wyścig, kwalifikacje, meta (0 = nie ukończył). */
type F1Form = { key: string; name: string; stats: { n: number; team: string; s: Block; l5: Block; games: [string, string, number | null, number][] } };
const raceLabel = (id: string) => RACE_NAMES[id] ?? "GP " + id.split("-").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
export function f1View(a: F1Form, b: F1Form | null, quali: boolean) {
  const side = (x: F1Form) => ({ id: x.key, name: x.name, team: x.stats.team, n: x.stats.n, games: x.stats.games.slice(0, 10).map(([date, race, q, pos]) => ({ date, race: raceLabel(race), quali: q, pos })) });
  const pair = (x: F1Form, k: string): [number | null, number | null] => [x.stats.s[k] ?? null, x.stats.l5[k] ?? null], ahead = (x: number | null, y: number | null) => (x === y ? 0 : !y ? (x ? 1 : 0) : !x ? -1 : x < y ? 1 : -1);
  // Bezpośrednio: wyścigi z dwóch ostatnich sezonów, w których obaj wystartowali. Gdy obaj nie dojechali, nikt nie jest lepszy.
  const met = b ? a.stats.games.flatMap(([date, race, q, pos]) => { const g = b.stats.games.find((x) => x[0] === date); return g ? [{ date, race: raceLabel(race), a: quali ? q : pos, b: quali ? g[2] : g[3], won: ahead(quali ? q : pos, quali ? g[2] : g[3]) }] : []; }) : [];
  return { source: "f1db", kind: "race" as const, sport: "f1", as_of: a.stats.games[0]?.[0] ?? null, quali, a: side(a), ...(b ? { b: side(b), h2h: { a: met.filter((m) => m.won > 0).length, b: met.filter((m) => m.won < 0).length, games: met.slice(0, 10).map(({ won: _w, ...m }) => m) } } : {}),
    rows: ["fin", "quali", "fpts", "fpod", "ftop10", "dnf"].map((key): Row => ({ key, a: pair(a, key), ...(b ? { b: pair(b, key) } : {}) })) };
}
async function f1Stats(sql: Sql, market: string, selection: string) {
  if (/CAR$|TEAM/.test(market)) return null; const ids = selection.split(">");
  const rows = await sql`SELECT key, name, stats FROM public.team_form WHERE sport = 'f1' AND key = ANY(${ids}) AND updated_at > now() - interval '4 days'` as F1Form[], [a, b] = ids.map((k) => rows.find((r) => r.key === k) ?? null);
  return a && (ids.length === 1 || b) ? f1View(a, b ?? null, market === "F1_QUALI_DUEL") : null;
}

/** Statystyki jednego typu. Rola panelu admina (tabele nie są dla roli publicznej). Brak danych o którejś stronie: null. */
export async function tipStats(sql: Sql, o: Teams, market: string, selection: string, line: number | null): Promise<Record<string, any> | null> {
  if (o.sport === "nba") return nbaTipStats(sql, o, market, selection, line);
  if (/^(NFL|NHL)_PLAYER_/.test(market)) return usPlayerStats(sql, o, market, selection, line);
  if (o.sport === "f1") return f1Stats(sql, market, selection);
  if (o.sport === "cs2") {
    const rows = await sql`SELECT start_at::date::text AS day, home_id::text, away_id::text, home, away, home_maps, away_maps, start_at > now() - interval '6 months' AS recent FROM public.cs2_matches
      WHERE status = 'finished' AND NOT forfeit AND home_maps IS NOT NULL AND away_maps IS NOT NULL AND home_maps <> away_maps AND start_at < now()
        AND ((start_at > now() - interval '6 months' AND (home_id = ANY(${[o.home_key, o.away_key]}::bigint[]) OR away_id = ANY(${[o.home_key, o.away_key]}::bigint[])))
          OR (home_id = ${o.home_key}::bigint AND away_id = ${o.away_key}::bigint) OR (home_id = ${o.away_key}::bigint AND away_id = ${o.home_key}::bigint)) ORDER BY start_at DESC LIMIT 1000` as Cs2[];
    const a = cs2View(rows, o.home_key, o.away_key), b = cs2View(rows, o.away_key, o.home_key);
    return a.n && b.n ? match("cs2_matches", o, a, b, (x) => x) : null;
  }
  // Rywale w hokeju są zapisani skrótami: pełne nazwy bierzemy z tej samej tabeli.
  const rows = await sql`SELECT key, name, CASE WHEN key IN (${o.home_key}, ${o.away_key}) AND updated_at > now() - interval '4 days' THEN stats END AS view FROM public.team_form WHERE sport = ${o.sport}`;
  const names = new Map(rows.map((r) => [String(r.key), String(r.name)])), view = (k: string) => rows.find((r) => r.key === k)?.view as View | undefined, a = view(o.home_key), b = view(o.away_key);
  return a?.n && b?.n ? match("team_form", o, a, b, (k) => names.get(k) ?? k, goalRows(a, b, market, selection, line)) : null;
}
export const safeTipStats = (sql: Sql, o: Teams & { sport: Sport }, market: string, selection: string, line: number | null) => tipStats(sql, o, market, selection, line).catch((e) => { console.error("tip_stats_failed", o.sport, String(e)); return null; });

// ---------- predykcja naszego modelu (właściciel, 27.12.2026, 14:20) ----------
/** Szanse (0–1) dla tego samego rynku co typ. NBA i NHL (14:29): sucha predykcja bez wiedzy o kontuzjach i bramkarzach (us/daily.py); przy linii (suma, handicap)
 *  przewidywana liczba zamiast szansy, bo szanse względem linii bukmachera nie sprawdzały się w teście na dawnych meczach. CS2 i Formuła 1 od 30.12.2026. */
export type Prediction = { source: "football" | "us" | "cs2" | "f1" | "players"; /** Czego model nie wie (zdanie pod predykcją). */ limits?: "nfl" | "cs2" | "f1" | "player"; model: string; predicted_at: string; line: number | null; dry?: true; rows: { key: "home" | "draw" | "away" | "over" | "under" | "yes" | "no"; p: number }[];
  /** total: przewidywana suma; margin: przewidywana przewaga (side: kto prowadzi). */ expected?: { kind: "total" | "margin"; unit: "points" | "goals"; value: number; side?: "home" | "away" } };
async function usPrediction(sql: Sql, o: Teams & { start_at: string }, market: string, line: number | null): Promise<Prediction | null> {
  const m = /^(EUROLEAGUE_WINNER|EUROLEAGUE_HANDICAP|EUROLEAGUE_TOTAL_POINTS|NFL_WINNER|NFL_HANDICAP|NFL_TOTAL_POINTS|NBA_WINNER|NBA_HANDICAP|NBA_TOTAL_POINTS|NHL_WINNER|NHL_WINNER_60|NHL_HANDICAP|NHL_TOTAL_GOALS|NHL_TOTAL_GOALS_60)$/.exec(market)?.[1]; if (!m || !m.toLowerCase().startsWith(o.sport + "_")) return null;
  const r = (await sql`SELECT model, predicted_at, p_home::float8, p_home60::float8, p_draw60::float8, margin::float8, total::float8 FROM public.us_predictions
    WHERE sport = ${o.sport} AND home = ${o.home_key} AND away = ${o.away_key} AND start_at BETWEEN ${o.start_at}::timestamptz - interval '12 hours' AND ${o.start_at}::timestamptz + interval '12 hours' ORDER BY predicted_at DESC LIMIT 1`)[0];
  if (!r) return null; const n = (v: unknown) => Number(Number(v).toFixed(4)), d1 = (v: number) => Number(v.toFixed(1));
  const base = { source: "us" as const, model: String(r.model), predicted_at: new Date(r.predicted_at).toISOString(), line, ...(o.sport === "nfl" ? { limits: "nfl" as const } : { dry: true as const }), rows: [] as Prediction["rows"] }, unit = o.sport !== "nhl" ? "points" as const : "goals" as const;
  if (m === "NHL_WINNER_60") return r.p_home60 == null || r.p_draw60 == null ? null : { ...base, rows: [{ key: "home", p: n(r.p_home60) }, { key: "draw", p: n(r.p_draw60) }, { key: "away", p: n(1 - r.p_home60 - r.p_draw60) }] };
  if (m.endsWith("_WINNER")) return { ...base, rows: [{ key: "home", p: n(r.p_home) }, { key: "away", p: n(1 - r.p_home) }] };
  if (m.endsWith("_HANDICAP")) return { ...base, expected: { kind: "margin", unit, value: d1(Math.abs(r.margin)), side: r.margin >= 0 ? "home" : "away" } };
  return { ...base, expected: { kind: "total", unit, value: d1(m.endsWith("_60") ? r.total - (r.p_draw60 ?? 0) : r.total) } };  // gol z dogrywki albo karnych nie liczy się do 60 minut
}
export async function modelPrediction(sql: Sql, o: Teams & { start_at: string }, market: string, line: number | null, selection?: string): Promise<Prediction | null> {
  // Zakład na zawodnika musi być przed drużynami: w obu przypadkach dyscyplina jest ta sama.
  if (/^(NFL|NHL)_PLAYER_/.test(market)) {
    if (!selection || line === null) return null;
    const r = (await sql`SELECT model, predicted_at, mean::float8 AS mean, x0::float8 AS x0, step::float8 AS step, over_p::float8[] AS over_p FROM public.player_predictions WHERE sport = ${o.sport} AND home = ${o.home_key} AND away = ${o.away_key} AND player = ${selection.split("|")[0]} AND stat = ${market.slice(11).toLowerCase()}
      AND start_at BETWEEN ${o.start_at}::timestamptz - interval '12 hours' AND ${o.start_at}::timestamptz + interval '12 hours' ORDER BY predicted_at DESC LIMIT 1`)[0], p = r ? overAt(r as any, line) : null;
    return p === null ? null : { source: "players", limits: "player", model: String(r.model), predicted_at: new Date(r.predicted_at).toISOString(), line, rows: [{ key: "over", p: Number(p.toFixed(4)) }, { key: "under", p: Number((1 - p).toFixed(4)) }] };
  }
  if (o.sport === "nba" || o.sport === "euroleague" || o.sport === "nhl" || o.sport === "nfl") return usPrediction(sql, o, market, line);
  if (o.sport === "cs2") {
    if (market !== "CS2_WINNER") return null;
    const r = (await sql`SELECT p.model, p.predicted_at, CASE WHEN m.home_id::text = ${o.home_key} THEN p.p_home ELSE 1 - p.p_home END::float8 AS p FROM public.cs2_predictions p JOIN public.cs2_matches m ON m.id = p.match_id
      WHERE ((m.home_id::text = ${o.home_key} AND m.away_id::text = ${o.away_key}) OR (m.home_id::text = ${o.away_key} AND m.away_id::text = ${o.home_key})) AND p.start_at BETWEEN ${o.start_at}::timestamptz - interval '12 hours' AND ${o.start_at}::timestamptz + interval '12 hours'
      ORDER BY abs(extract(epoch FROM p.start_at - ${o.start_at}::timestamptz)), p.predicted_at DESC LIMIT 1`)[0];
    return r ? { source: "cs2", limits: "cs2", model: String(r.model), predicted_at: new Date(r.predicted_at).toISOString(), line: null, rows: [{ key: "home", p: Number(r.p.toFixed(4)) }, { key: "away", p: Number((1 - r.p).toFixed(4)) }] } : null;
  }
  if (o.sport === "f1") {
    const kind = (F1_PLACES[market]?.market ?? F1_DUELS[market]); if (!kind || !selection) return null;
    const r = (await sql`SELECT model, predicted_at, p::float8 AS p FROM public.f1_predictions WHERE season = ${Number(o.away_key)} AND race = ${o.home_key} AND market = ${kind} AND runner = ${selection} ORDER BY predicted_at DESC LIMIT 1`)[0];
    return r ? { source: "f1", limits: "f1", model: String(r.model), predicted_at: new Date(r.predicted_at).toISOString(), line: null, rows: [{ key: "yes", p: Number(r.p.toFixed(4)) }, { key: "no", p: Number((1 - r.p).toFixed(4)) }] } : null;
  }
  const kind = market === "FOOTBALL_1X2" ? "winner" : market === "FOOTBALL_BTTS" ? "btts" : market === "FOOTBALL_TOTAL_GOALS" && line === 2.5 ? "total" : null;
  if (o.sport !== "football" || !kind) return null;
  const r = (await sql`SELECT p.model, p.predicted_at, p.p_home::float8, p.p_away::float8, p.p_over25::float8, p.p_under25::float8, p.p_btts_yes::float8, p.p_btts_no::float8
    FROM public.football_predictions p JOIN public.football_matches m USING (provider, provider_match_id)
    WHERE p.home_team = ${o.home_key} AND p.away_team = ${o.away_key} AND m.start_at BETWEEN ${o.start_at}::timestamptz - interval '36 hours' AND ${o.start_at}::timestamptz + interval '36 hours' ORDER BY p.predicted_at DESC LIMIT 1`)[0];
  if (!r) return null; const n = (v: unknown) => Number(Number(v).toFixed(4));
  const rows: Prediction["rows"] = kind === "winner" ? [{ key: "home", p: n(r.p_home) }, { key: "draw", p: n(1 - r.p_home - r.p_away) }, { key: "away", p: n(r.p_away) }]
    : kind === "total" ? [{ key: "over", p: n(r.p_over25) }, { key: "under", p: n(r.p_under25) }] : [{ key: "yes", p: n(r.p_btts_yes) }, { key: "no", p: n(r.p_btts_no) }];
  return rows.every((x) => x.p >= 0 && x.p <= 1) ? { source: "football", model: String(r.model), predicted_at: new Date(r.predicted_at).toISOString(), line: kind === "total" ? line : null, rows } : null;
}
export const safePrediction = (sql: Sql, o: Teams & { start_at: string }, market: string, line: number | null, selection?: string) => modelPrediction(sql, o, market, line, selection).catch((e) => { console.error("tip_prediction_failed", o.sport, String(e)); return null; });

/** Typ opublikowany, zanim zapisywaliśmy przy nim statystyki albo predykcję: liczymy je raz, przy pierwszym odczycie, i odkładamy w R2. Opublikowanego typu nie zmieniamy. */
export const ADDED_KEY = "tips/added-statistics-2.json", ADDED_PREDICTION_KEY = "tips/added-predictions.json";
type Store = { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> };
type Added = Record<string, { at: number; stats: Record<string, any> | null }>;
async function addOnce(bucket: Store, key: string, want: Record<string, any>[], sql: () => Sql | null, count: (db: Sql, r: Record<string, any>, line: number | null) => Promise<Record<string, any> | null>, now: number): Promise<Record<string, Record<string, any>>> {
  if (!want.length) return {};
  const file = await bucket.get(key), known: Added = file ? JSON.parse(await file.text()) : {}, todo = want.filter((r) => !known[r.id] || (!known[r.id]!.stats && now - known[r.id]!.at > 6 * 3600e3)), db = todo.length ? sql() : null;
  if (db) {
    for (const r of todo) known[r.id] = { at: now, stats: await count(db, r, r.line_value == null ? null : Number(r.line_value)) };
    for (const id of Object.keys(known)) if (now - known[id]!.at > 30 * 864e5) delete known[id];
    await bucket.put(key, JSON.stringify(known), { httpMetadata: { contentType: "application/json" } });
  }
  return Object.fromEntries(want.flatMap((r) => (known[r.id]?.stats ? [[r.id, known[r.id]!.stats!]] : [])));
}
const waiting = (rows: Record<string, any>[], now: number) => rows.filter((r) => r.match_id && r.status === "published" && Date.parse(r.scheduled_at) > now);
const teams = (r: Record<string, any>) => ({ sport: r.sport as Sport, home: r.player_a, away: r.player_b, home_key: r.home_key, away_key: r.away_key, start_at: new Date(r.scheduled_at).toISOString() });
export const addedStats = (bucket: Store, rows: Record<string, any>[], sql: () => Sql | null, now = Date.now()) =>
  addOnce(bucket, ADDED_KEY, waiting(rows, now).filter((r) => !r.publication_snapshot?.statistics), sql, (db, r, line) => safeTipStats(db, teams(r), r.market_key, r.selection_key, line), now);
export const addedPredictions = (bucket: Store, rows: Record<string, any>[], sql: () => Sql | null, now = Date.now()) =>
  addOnce(bucket, ADDED_PREDICTION_KEY, waiting(rows, now).filter((r) => !r.publication_snapshot?.model_event), sql, (db, r, line) => safePrediction(db, teams(r), r.market_key, line, r.selection_key), now);

// ---------- fakty dla analizy AI ----------
const num = (v: number) => String(v).replace(".", ",");
const NAMES: Record<string, [name: string, unit?: string]> = {
  xg: ["gole oczekiwane (xG)"], xga: ["gole oczekiwane rywali (xGA)"], sot: ["strzały celne na mecz"], conv: ["strzały celne zamienione na gole", "%"],
  gf: ["gole strzelone na mecz"], ga: ["gole stracone na mecz"], sog: ["strzały na bramkę na mecz"], pp: ["gole w przewadze na 60 minut gry w przewadze"], pk: ["gole stracone w osłabieniu na 60 minut gry w osłabieniu"],
  total: ["gole obu drużyn w meczu"], btts: ["mecze, w których strzeliły obie drużyny", "%"],
  won: ["wygrane mecze", "%"], maps: ["wygrane mapy", "%"], ortg: ["punkty zdobyte na 100 posiadań"], drtg: ["punkty stracone na 100 posiadań"], efg: ["skuteczność rzutów z uwzględnieniem trójek (eFG)", "%"],
  min: ["minuty na mecz"], usg: ["udział w akcjach drużyny (usage)", "%"], fga: ["oddane rzuty na mecz"], miss: ["niecelne rzuty na mecz w meczach jego drużyny"], rebp: ["udział w zbiórkach", "%"], ast36: ["asysty na 36 minut"], astp: ["udział asyst w koszach drużyny", "%"],
  "3pa": ["rzuty za trzy na mecz"], "3pct": ["skuteczność rzutów za trzy", "%"], cover: ["mecze, w których ten typ by wszedł", "%"], blkp: ["udział zablokowanych rzutów rywali", "%"], stlp: ["udział przechwytów w akcjach rywali", "%"], opp_fg2a: ["rzuty za dwa oddawane przez rywala na mecz"], opp_tov: ["straty rywala na mecz"], sum: ["średnia na mecz w tej statystyce"],
  pts: ["punkty na mecz"], reb: ["zbiórki na mecz"], ast: ["asysty na mecz"], "3pt": ["trafione trójki na mecz"], blk: ["bloki na mecz"], stl: ["przechwyty na mecz"],
};
/** Te same liczby, które zobaczy użytkownik w szczegółach typu, zapisane zdaniami. */
export function statLines(st: Record<string, any> | null): string[] {
  if (!st?.rows) return [];
  const season = st.sport === "cs2" ? "z ostatnich 6 miesięcy" : "w sezonie", v = (key: string, x: number) => num(x) + (NAMES[key]?.[1] ?? "");
  const line = (key: string, p: [number | null, number | null], limit?: number) => key === "over" || key === "under" ? `mecze ${key === "over" ? "powyżej" : "poniżej"} ${num(limit!)} gola: ${season} ${num(p[0]!)}%${p[1] === null ? "" : `, w 5 ostatnich meczach ${num(p[1])}%`}` : `${NAMES[key]![0]}: ${season} ${v(key, p[0]!)}${p[1] === null ? "" : `, w 5 ostatnich meczach ${v(key, p[1])}`}`;
  const rows = (st.rows as Row[]).filter((r) => NAMES[r.key] || r.line !== undefined);
  if (st.kind === "player") return [
    ...(st.line !== null && st.games.length ? [`${st.player.name}: ten typ wszedłby w ${st.covered} z ${st.games.length} ostatnich meczów zawodnika.`] : []),
    ...rows.filter((r) => r.a[0] !== null).map((r) => `${st.player.name}, ${line(r.key, r.a)}.`)];
  const h = st.h2h, met = h.a + h.b + (h.d ?? 0);
  return [...(["a", "b"] as const).flatMap((k) => rows.filter((r) => r[k]?.[0] != null).map((r) => `${st[k].name}, ${line(r.key, r[k]!, r.line)}.`)),
    ...(met ? [`Bezpośrednie mecze w naszej bazie: wygrane ${st.a.name} ${h.a}, wygrane ${st.b.name} ${h.b}${h.d === undefined ? "" : `, remisy ${h.d}`}.`] : [])];
}
