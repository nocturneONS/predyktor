// Piłka poza Polską (31.12.2026). Prognozy modelu są zapisane przy meczach polskich firm, więc mecz firmy z innego kraju łączymy z tym samym meczem w Polsce:
// ta sama liga, ta sama godzina i nazwy obu klubów. Dostaje jego numer, nazwy i prognozę. Polskich danych to nie zmienia.
import { HOME_COUNTRY, type Country } from "./bookmakers";
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
export type FootballPrice = { pick: string; price: number; open_price: number; changed_at: string | null; checked_at: string | null };
export type FootballMatch = { id: string; provider: string; league: string; start_at: string; home: string; away: string; prices: FootballPrice[] | null };
export type KnownMatch = Omit<FootballMatch, "prices"> & { home_team: string; away_team: string; p_home: number; p_away: number; p_over25: number; p_under25: number; p_btts_yes: number; p_btts_no: number };
export type FootballCountryRow = KnownMatch & { prices: FootballPrice[] | null };

const NEAR_MS = 3 * 3600e3;
/** Słowa, które ma wiele klubów: same niczego nie dowodzą. */
const COMMON = new Set("fc cf afc sc ac as ss us cd ud sd rc ca cp sk fk ks sv vfb vfl tsg fsv bsc club clube calcio de del da do la le los the and deportivo real atletico athletic sporting united city town county union inter racing borussia olympique stade jong".split(" "));
/** Niemieckie i hiszpańskie nazwy miast w nazwach klubów. */
const CITY: Record<string, string> = { florenz: "fiorentina", florencia: "fiorentina", mailand: "milan", genua: "genoa", turin: "torino", rom: "roma", neapel: "napoli", napoles: "napoli", strassburg: "strasbourg", estrasburgo: "strasbourg", nizza: "nice", niza: "nice", lissabon: "lisbon", lisboa: "lisbon", marsella: "marseille",
  munchen: "munich", koln: "cologne", colonia: "cologne", friburgo: "freiburg", maguncia: "mainz", hamburgo: "hamburg", oporto: "porto", brugge: "bruges", brujas: "bruges" };
const tokens = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").replace(/ł/gi, "l").replace(/ø/gi, "o").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean).map((w) => CITY[w] ?? w);
/** 3: ta sama nazwa, 2: jedna zawiera drugą, 1: wspólne słowo własne albo jego początek, 0: nic. */
export function teamScore(a: string, b: string): 0 | 1 | 2 | 3 {
  const x = tokens(a), y = tokens(b); if (!x.length || !y.length) return 0; if (x.join(" ") === y.join(" ")) return 3;
  const own = (t: string[]) => t.filter((w) => !COMMON.has(w) && !/^\d+$/.test(w)), p = own(x), q = own(y), shared = p.filter((w) => q.includes(w));
  if (shared.length && (shared.length === p.length || shared.length === q.length)) return x.every((w) => y.includes(w)) || y.every((w) => x.includes(w)) || p.length === q.length ? 2 : 1;
  return shared.length || x.every((w) => y.includes(w)) || y.every((w) => x.includes(w)) || p.some((w) => q.some((v) => Math.min(w.length, v.length) >= 4 && (w.startsWith(v) || v.startsWith(w)))) ? 1 : 0;
}
type Game = { main: KnownMatch; homes: Set<string>; aways: Set<string>; start: number };
export function joinFootball(rows: FootballMatch[], known: KnownMatch[]): FootballCountryRow[] {
  const games = new Map<string, Game>();
  for (const k of known) {
    const start = Date.parse(k.start_at), key = [k.league, k.home_team, k.away_team, new Date(start).toISOString().slice(0, 10)].join("|"), g = games.get(key);
    if (!g) games.set(key, { main: k, homes: new Set([k.home, k.home_team]), aways: new Set([k.away, k.away_team]), start });
    else { g.homes.add(k.home); g.aways.add(k.away); if (k.provider === "superbet") g.main = k; }  // tak samo wybiera numer meczu polska lista
  }
  const best = (names: Set<string>, n: string) => Math.max(...[...names].map((x) => teamScore(x, n)));
  // Jeden mecz u jednej firmy najwyżej raz: przy dwóch kandydatach wygrywa lepszy, a przy remisie nie zgadujemy.
  const taken = new Map<string, { row: FootballCountryRow; score: number }>();
  for (const r of rows) {
    const hits = [...games.values()].flatMap((g) => { if (g.main.league !== r.league || Math.abs(g.start - Date.parse(r.start_at)) > NEAR_MS) return [];
      const h = best(g.homes, r.home), a = best(g.aways, r.away); return h + a >= 2 && (h && a || h + a >= 3) ? [{ g, score: h + a }] : []; }).sort((x, y) => y.score - x.score);
    if (!hits.length || hits[1]?.score === hits[0]!.score) continue;
    const { g, score } = hits[0]!, key = r.provider + "|" + g.main.provider + "|" + g.main.id, had = taken.get(key);
    if (!had || score > had.score) taken.set(key, { score, row: { ...g.main, provider: r.provider, prices: r.prices } });
  }
  return [...taken.values()].map((x) => x.row);
}
/** Mecze i kursy firm jednego kraju z prognozą modelu. Tylko poza Polską. */
export async function footballRows(sql: Sql, country: Country): Promise<FootballCountryRow[]> {
  const [rows, known] = await Promise.all([
    sql`SELECT m.provider, m.provider_match_id AS id, m.league, m.start_at, m.home, m.away,
        (SELECT json_agg(json_build_object('pick', o.pick, 'price', o.price::float8, 'open_price', o.open_price::float8, 'changed_at', o.changed_at, 'checked_at', o.checked_at)) FROM public.football_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.football_matches m WHERE m.start_at > now() AND m.last_seen > now() - interval '8 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.start_at, m.provider`,
    sql`SELECT DISTINCT ON (m.provider, m.provider_match_id) m.provider, m.provider_match_id AS id, m.league, m.start_at, m.home, m.away, p.home_team, p.away_team,
        p.p_home::float8, p.p_away::float8, p.p_over25::float8, p.p_under25::float8, p.p_btts_yes::float8, p.p_btts_no::float8
      FROM public.football_matches m JOIN public.football_predictions p USING (provider, provider_match_id) WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active) ORDER BY m.provider, m.provider_match_id, p.predicted_at DESC`,
  ]);
  const iso = (x: Record<string, any>) => ({ ...x, start_at: new Date(x.start_at).toISOString() });
  return joinFootball(rows.map(iso) as FootballMatch[], known.map(iso) as KnownMatch[]);
}
