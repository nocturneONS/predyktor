// Statystyki do szczegółów typu z NBA (właściciel, 27.12.2026): mecz i zakłady na zawodnika. Liczy je basketball/form.py (public.nba_form, pole view),
// a typ zamraża je przy publikacji, tak jak w tenisie. Każdy wskaźnik to para: średnia z sezonu i z ostatnich 5 meczów. Bez danych pole nie powstaje.
import { TEAM_NAMES } from "./sport-tips";
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
type Block = Record<string, number | null>;
/** Mecz drużyny: data, rywal, u siebie, punkty, punkty rywala. Zawodnika: data, rywal, u siebie, minuty, punkty, zbiórki, asysty, trójki, bloki, przechwyty. */
type View = { n: number; s: Block; l5: Block; games: any[][]; /** Mecze drużyn od 2025 r.: rywal -> [data, u siebie, punkty, punkty rywala]. */ h2h?: Record<string, any[][]> };
export type Row = { key: string; a: [number | null, number | null]; b?: [number | null, number | null]; /** Tylko liczba goli: linia zakładu i to, czy niższa wartość pasuje do typu. */ line?: number; low?: true };
export type Game = { date: string; opp: string; home: boolean; win?: boolean; draw?: boolean; score?: string; cards?: [yellow: number, red: number]; value?: number; min?: number; hit?: boolean };

const COL: Record<string, number> = { pts: 4, reb: 5, ast: 6, "3pt": 7, blk: 8, stl: 9 };
/** Składniki zakładów łączonych i zestaw wskaźników dla każdego zakładu (lista właściciela, 27.12.2026, 13:03; zamienniki przyjęte 13:15). */
const PARTS: Record<string, string[]> = { pr: ["pts", "reb"], pa: ["pts", "ast"], ra: ["reb", "ast"], pra: ["pts", "reb", "ast"] };
const SETS: Record<string, string[]> = { pts: ["pts", "min", "usg", "fga"], reb: ["reb", "miss", "rebp", "min"], ast: ["ast", "ast36", "astp", "min"], "3pt": ["3pt", "3pa", "3pct", "cover"], blk: ["blk", "blkp", "min", "opp_fg2a"], stl: ["stl", "stlp", "min", "opp_tov"] };
export const PLAYER_MARKET: Record<string, string> = { NBA_PLAYER_POINTS: "pts" };
export const playerStat = (market: string): string | null => PLAYER_MARKET[market] ?? (/^NBA_PLAYER_(PTS|REB|AST|3PT|BLK|STL|PR|PA|RA|PRA|DD|TD)$/.exec(market)?.[1]?.toLowerCase() || null);
const name = (code: string) => TEAM_NAMES.nba[code] ?? code, r1 = (v: number) => Number(v.toFixed(1));

const teamGames = (v: View): Game[] => v.games.slice(0, 10).map(([date, opp, home, own, other]) => ({ date, opp, home: !!home, win: own > other, score: `${own}:${other}` }));

export function matchStats(home: { code: string; view: View }, away: { code: string; view: View }) {
  const pair = (v: View, k: string): [number | null, number | null] => [v.s[k] ?? null, v.l5[k] ?? null];
  const h2h = home.view.h2h?.[away.code] ?? home.view.games.filter((g) => g[1] === away.code).map(([date, , at, own, other]) => [date, at, own, other]);
  return { source: "nba_form", kind: "match" as const, sport: "nba", as_of: [home.view.games[0]?.[0], away.view.games[0]?.[0]].filter(Boolean).sort().pop() ?? null,
    a: { code: home.code, name: name(home.code), n: home.view.n, games: teamGames(home.view) }, b: { code: away.code, name: name(away.code), n: away.view.n, games: teamGames(away.view) },
    h2h: { a: h2h.filter((g) => g[2] > g[3]).length, b: h2h.filter((g) => g[2] < g[3]).length, games: h2h.map(([date, at, own, other]) => ({ date, home: !!at, score: at ? `${own}:${other}` : `${other}:${own}` })) },
    rows: ["ortg", "drtg", "efg", "reb"].map((key): Row => ({ key, a: pair(home.view, key), b: pair(away.view, key) })) };
}

/** Wartość zakładu w meczu zawodnika; double-double i triple-double: 1 albo 0. */
export function gameValue(g: any[], stat: string): number {
  if (stat === "dd" || stat === "td") return [4, 5, 6, 8, 9].filter((i) => g[i] >= 10).length >= (stat === "dd" ? 2 : 3) ? 1 : 0;
  return (PARTS[stat] ?? [stat]).reduce((sum, k) => sum + Number(g[COL[k]!]), 0);
}

export function playerStats(p: { name: string; team: string; view: View }, stat: string, side: string, line: number | null, team: View | null, opponent: { code: string; view: View } | null) {
  const v = p.view, yes = stat === "dd" || stat === "td", limit = yes ? 0.5 : line, over = side !== "under";
  // Równo z linią (linia całkowita) to zwrot, więc nie liczymy jako pokrycia.
  const hit = (x: number) => (limit === null ? undefined : over ? x > limit : x < limit);
  const share = (list: any[][]) => (list.length && limit !== null ? r1(list.filter((g) => hit(gameValue(g, stat))).length / list.length * 100) : null);
  const mean = (list: any[][]) => (list.length ? r1(list.reduce((s, g) => s + gameValue(g, stat), 0) / list.length) : null);
  const last5 = v.games.slice(0, 5);
  const row = (key: string): Row => {
    if (key === "cover") return { key, a: [share(v.games), share(last5)] };
    if (key === "miss") return { key, a: [team?.s.miss ?? null, team?.l5.miss ?? null] };
    if (key.startsWith("opp_")) return { key, a: [opponent?.view.s[key.slice(4)] ?? null, opponent?.view.l5[key.slice(4)] ?? null] };
    if (key === "sum") return { key, a: [mean(v.games), mean(last5)] };
    return { key, a: [v.s[key] ?? null, v.l5[key] ?? null] };
  };
  const games = v.games.slice(0, 10).map((g): Game => { const value = gameValue(g, stat), h = hit(value); return { date: g[0], opp: g[1], home: !!g[2], min: g[3], value, ...(h === undefined ? {} : { hit: h }) }; });
  return { source: "nba_form", kind: "player" as const, sport: "nba", as_of: v.games[0]?.[0] ?? null, player: { name: p.name, team: p.team, team_name: name(p.team), n: v.n }, opponent: opponent ? { code: opponent.code, name: name(opponent.code) } : null,
    stat, side: over ? "over" : "under", line, covered: games.filter((g) => g.hit).length, games,
    rows: (SETS[stat] ?? (yes ? ["cover", "min", "usg"] : ["sum", "min", "usg", "cover"])).map(row).filter((x) => x.a.some((n) => n !== null)) };
}

/** Statystyki jednego typu. Zapytanie działa na roli panelu admina (tabela nie jest dla roli publicznej). Błąd albo stare dane: typ powstaje bez statystyk. */
export async function nbaTipStats(sql: Sql, offer: { home_key: string; away_key: string }, market: string, selection: string, line: number | null): Promise<Record<string, unknown> | null> {
  const stat = playerStat(market), [player, side] = stat ? selection.split("|") : [];
  const keys = ["team:" + offer.home_key, "team:" + offer.away_key, ...(player ? ["player:" + player] : [])];
  const rows = await sql`SELECT key, name, team, stats->'view' AS view FROM public.nba_form WHERE key = ANY(${keys}) AND updated_at > now() - interval '4 days'`;
  const get = (k: string) => { const r = rows.find((x) => x.key === k); return r?.view?.games?.length ? r as { name: string; team: string; view: View } : null; };
  const home = get(keys[0]!), away = get(keys[1]!);
  if (stat) {
    const p = get(keys[2]!); if (!p || !side) return null;
    const own = p.team === offer.home_key ? home : p.team === offer.away_key ? away : null, opp = !own ? null : own === home ? away : home;
    return playerStats(p, stat, side, line, own?.view ?? null, opp ? { code: opp.team, view: opp.view } : null);
  }
  return home && away ? matchStats({ code: offer.home_key, view: home.view }, { code: offer.away_key, view: away.view }) : null;
}
