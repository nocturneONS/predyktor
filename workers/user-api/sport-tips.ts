// Typy z piłki, NBA, NHL i CS2 (23.12.2026): wybór meczu w panelu, zapis typu z zamrożonymi kursami. Wyniki i rozliczenie: baza (sport_matches).
// Remis nigdy nie jest typem. Kursy bierze serwer z bazy; w CS2 admin wpisuje kurs tylko wtedy, gdy żaden bukmacher go u nas nie ma.
import { countryKey, HOME_COUNTRY, type Country, scoped, type Scope } from "../shared/bookmakers";
import { footballRows } from "../shared/football-country";
import { sameMatch } from "../shared/cs2";
import { buildF1Offers, type F1Row, type RaceRow } from "../shared/f1-offers";
import { LEAGUE_NAME, TEAM_NAMES as US_NAMES } from "../shared/us-drops";
import { isPlayerMarket, withPlayerMarkets } from "./player-markets";
import { safePrediction, safeTipStats } from "./tip-stats";
export const SPORTS = ["football", "nba", "euroleague", "nhl", "cs2", "nfl", "f1"] as const;
export type Sport = (typeof SPORTS)[number];
export const BOOKS = ["sts", "efortuna", "betclic", "superbet", "lvbet", "betfan"];
export type Book = { provider: string; open: number; current: number; change_pct: number; history: [];
  /** Tylko dla Value Bets (loadOffers z detail): pierwsza linia i kurs oraz chwila odczytu. */ open_line?: number | null; first?: number; checked_at?: string | null };
export type Selection = { selection_key: string; line: number | null; label: string; best: { provider: string; odds: number } | null; books: Book[] };
export type Market = { market_key: string; line: number | null; name: string; selections: Selection[] };
export type Offer = { sport: Sport; match_key: string; league: string; home: string; away: string; home_key: string; away_key: string; start_at: string; refs: Array<{ provider: string; id: string }>; markets: Market[];
  /** Kursy na remis (piłka): tylko warunek w regułach spadków, nigdy typ; panel ich nie dostaje. W MLS remis jest też zwykłym wyborem w rynku (30.12.2026, 12:34). */ draw?: Book[];
  /** Szansa remisu z modelu (piłka), dla reguły „MLS remis”; panel jej nie dostaje. */ p_draw?: number;
  /** Ruch sumy punktów (NBA) u każdego bukmachera: warunek w regule NBA 4; panel go nie dostaje. */ total_moves?: TotalMove[] };
export type TotalMove = { provider: string; open_line: number; line: number; over: [open: number, current: number]; under: [open: number, current: number] };
type Price = { provider: string; pick: string; line: number | null; price: number; open_line: number | null; open_price: number; checked_at?: string | null };
export type OddsRow = { provider: string; id: string; league?: string; home_key: string; away_key: string; home?: string; away?: string; start_at: string; prices: Price[] | null; p_home?: number | null; p_away?: number | null };
export type Cs2Row = { id: string; league: string; tournament: string; home: string; away: string; home_id: string; away_id: string; start_at: string; best_of: number | null };
export type Cs2BookRow = { provider: string; home: string; away: string; start_at: string; prices: Price[] | null };

export const FOOTBALL_LEAGUES: Record<string, string> = { E0: "Premier League", E1: "Championship", SC0: "Scottish Premiership", D1: "Bundesliga", I1: "Serie A", SP1: "La Liga", F1: "Ligue 1", N1: "Eredivisie", B1: "Jupiler Pro League", P1: "Liga Portugal", T1: "Süper Lig", G1: "Super League (Grecja)", MLS: "MLS" };
export const TEAM_NAMES: Record<"nba" | "nhl" | "nfl" | "euroleague", Record<string, string>> = {
  euroleague: US_NAMES.euroleague,
  nfl: US_NAMES.nfl,
  nba: { ATL: "Atlanta Hawks", BOS: "Boston Celtics", BKN: "Brooklyn Nets", CHA: "Charlotte Hornets", CHI: "Chicago Bulls", CLE: "Cleveland Cavaliers", DAL: "Dallas Mavericks", DEN: "Denver Nuggets", DET: "Detroit Pistons", GSW: "Golden State Warriors",
    HOU: "Houston Rockets", IND: "Indiana Pacers", LAC: "Los Angeles Clippers", LAL: "Los Angeles Lakers", MEM: "Memphis Grizzlies", MIA: "Miami Heat", MIL: "Milwaukee Bucks", MIN: "Minnesota Timberwolves", NOP: "New Orleans Pelicans", NYK: "New York Knicks",
    OKC: "Oklahoma City Thunder", ORL: "Orlando Magic", PHI: "Philadelphia 76ers", PHX: "Phoenix Suns", POR: "Portland Trail Blazers", SAC: "Sacramento Kings", SAS: "San Antonio Spurs", TOR: "Toronto Raptors", UTA: "Utah Jazz", WAS: "Washington Wizards" },
  nhl: { ANA: "Anaheim Ducks", BOS: "Boston Bruins", BUF: "Buffalo Sabres", CAR: "Carolina Hurricanes", CBJ: "Columbus Blue Jackets", CGY: "Calgary Flames", CHI: "Chicago Blackhawks", COL: "Colorado Avalanche", DAL: "Dallas Stars", DET: "Detroit Red Wings", EDM: "Edmonton Oilers",
    FLA: "Florida Panthers", LAK: "Los Angeles Kings", MIN: "Minnesota Wild", MTL: "Montreal Canadiens", NJD: "New Jersey Devils", NSH: "Nashville Predators", NYI: "New York Islanders", NYR: "New York Rangers", OTT: "Ottawa Senators", PHI: "Philadelphia Flyers", PIT: "Pittsburgh Penguins",
    SEA: "Seattle Kraken", SJS: "San Jose Sharks", STL: "St. Louis Blues", TBL: "Tampa Bay Lightning", TOR: "Toronto Maple Leafs", UTA: "Utah Mammoth", VAN: "Vancouver Canucks", VGK: "Vegas Golden Knights", WPG: "Winnipeg Jets", WSH: "Washington Capitals" },
};

const extra = (p: Price, detail: boolean) => (detail ? { open_line: p.open_line, first: p.open_price, checked_at: p.checked_at ?? null } : {});
const num = (v: number) => String(v).replace(".", ",");
const signed = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + num(Math.abs(v));
const pct = (open: number, current: number) => Number(((current - open) / open * 100).toFixed(2));

/** Rynki każdej dyscypliny: [klucz, nazwa, rodzaj, typy w kursach -> strona]. */
type Def = { key: string; name: string; kind: "winner" | "handicap" | "total" | "btts" | "combo"; unit?: string; suffix?: string; picks: Record<string, string>; fixed?: number };
const DEFS: Record<"football" | "nba" | "nhl" | "nfl" | "euroleague", Def[]> = {
  euroleague: [
    { key: "EUROLEAGUE_WINNER", name: "Zwycięzca meczu (z dogrywką)", kind: "winner", picks: { home: "home", away: "away" } },
    { key: "EUROLEAGUE_HANDICAP", name: "Handicap (z dogrywką)", kind: "handicap", picks: { hcp_home: "home", hcp_away: "away" } },
    { key: "EUROLEAGUE_TOTAL_POINTS", name: "Suma punktów (z dogrywką)", kind: "total", unit: "punktu", picks: { over: "over", under: "under" } },
  ],
  nfl: [
    { key: "NFL_WINNER", name: "Zwycięzca meczu (z dogrywką)", kind: "winner", picks: { home: "home", away: "away" } },
    { key: "NFL_HANDICAP", name: "Handicap (z dogrywką)", kind: "handicap", picks: { hcp_home: "home", hcp_away: "away" } },
    { key: "NFL_TOTAL_POINTS", name: "Suma punktów (z dogrywką)", kind: "total", unit: "punktu", picks: { over: "over", under: "under" } },
  ],
  football: [
    { key: "FOOTBALL_1X2", name: "Zwycięzca meczu", kind: "winner", picks: { home: "home", away: "away" } },
    { key: "FOOTBALL_TOTAL_GOALS", name: "Liczba goli", kind: "total", unit: "gola", fixed: 2.5, picks: { over25: "over", under25: "under" } },
    { key: "FOOTBALL_BTTS", name: "Obie drużyny strzelą", kind: "btts", picks: { btts_yes: "yes", btts_no: "no" } },
  ],
  nba: [
    { key: "NBA_WINNER", name: "Zwycięzca meczu (z dogrywką)", kind: "winner", picks: { home: "home", away: "away" } },
    { key: "NBA_HANDICAP", name: "Handicap (z dogrywką)", kind: "handicap", picks: { hcp_home: "home", hcp_away: "away" } },
    { key: "NBA_TOTAL_POINTS", name: "Suma punktów (z dogrywką)", kind: "total", unit: "punktu", picks: { over: "over", under: "under" } },
    { key: "NBA_WINNER_TOTAL", name: "Zwycięzca meczu i suma punktów (z dogrywką)", kind: "combo", unit: "punktu", picks: { home_over: "home_over", home_under: "home_under", away_over: "away_over", away_under: "away_under" } },
    { key: "NBA_Q1_WINNER", name: "Zwycięzca 1. kwarty (remis przegrywa)", kind: "winner", suffix: " 1. kwartę", picks: { q1_home: "home", q1_away: "away" } },
    { key: "NBA_Q1_HANDICAP", name: "Handicap w 1. kwarcie", kind: "handicap", suffix: " w 1. kwarcie", picks: { q1_hcp_home: "home", q1_hcp_away: "away" } },
    { key: "NBA_Q1_TOTAL", name: "Suma punktów w 1. kwarcie", kind: "total", unit: "punktu", suffix: " w 1. kwarcie", picks: { q1_over: "over", q1_under: "under" } },
  ],
  nhl: [
    { key: "NHL_WINNER", name: "Zwycięzca meczu (z dogrywką i karnymi)", kind: "winner", picks: { home: "home", away: "away" } },
    { key: "NHL_WINNER_60", name: "Wygrana w 60 minutach", kind: "winner", suffix: " w 60 minutach", picks: { home60: "home", away60: "away" } },
    { key: "NHL_HANDICAP", name: "Handicap", kind: "handicap", picks: { hcp_home: "home", hcp_away: "away" } },
    { key: "NHL_TOTAL_GOALS", name: "Liczba goli (z dogrywką)", kind: "total", unit: "gola", picks: { over: "over", under: "under" } },
    { key: "NHL_TOTAL_GOALS_60", name: "Liczba goli w 60 minutach", kind: "total", unit: "gola", suffix: " w 60 minutach", picks: { over60: "over", under60: "under" } },
  ],
};

function label(d: Def, side: string, line: number | null, home: string, away: string): string {
  const team = side.startsWith("home") ? home : away, end = d.suffix ?? "";
  if (d.kind === "winner") return side === "draw" ? "Remis" + end : team + " wygra" + end;
  if (d.kind === "handicap") return team + " " + signed(line!) + end;
  if (d.kind === "combo") return `${team} wygra i ${side.endsWith("_over") ? "powyżej" : "poniżej"} ${num(line!)} ${d.unit}`;
  if (d.kind === "btts") return side === "yes" ? "Obie drużyny strzelą" : "Nie strzelą obie drużyny";
  return (side === "over" ? "Powyżej " : "Poniżej ") + num(line!) + " " + d.unit + end;
}

/** W MLS remis jest wyborem w rynku (właściciel, 30.12.2026, 12:34), ale nie w Value Bets (detail).
 *  Ten sam mecz u kilku bukmacherów -> jedna oferta. Mecze zaczynające się w odstępie do 12 h to ten sam mecz. */
export function buildOffers(sport: "football" | "nba" | "nhl" | "nfl" | "euroleague", rows: OddsRow[], detail = false): Offer[] {
  const groups: OddsRow[][] = [];
  for (const r of rows) {
    const g = groups.find((x) => x[0]!.league === r.league && x[0]!.home_key === r.home_key && x[0]!.away_key === r.away_key && Math.abs(Date.parse(x[0]!.start_at) - Date.parse(r.start_at)) < 12 * 3600e3);
    if (g) g.push(r); else groups.push([r]);
  }
  return groups.map((g) => {
    const main = g.find((r) => r.provider === "superbet") ?? g[0]!, start = new Date(main.start_at).toISOString();
    const home = sport === "football" ? main.home! : TEAM_NAMES[sport][main.home_key] ?? main.home_key, away = sport === "football" ? main.away! : TEAM_NAMES[sport][main.away_key] ?? main.away_key;
    // Dzień meczu w USA: noc polskiego czasu należy do poprzedniego dnia.
    const day = new Date(Date.parse(start) - (sport === "football" ? 0 : 10 * 3600e3)).toISOString().slice(0, 10);
    const markets: Market[] = [];
    for (const d of DEFS[sport]) {
      const lines = new Map<string, Record<string, Selection>>(), picks: Record<string, string> = d.key === "FOOTBALL_1X2" && main.league === "MLS" && !detail ? { home: "home", draw: "draw", away: "away" } : d.picks;
      for (const r of g) for (const p of r.prices ?? []) {
        const side = picks[p.pick]; if (!side || !(p.price > 1)) continue;
        const lined = d.kind === "handicap" || d.kind === "total" || d.kind === "combo", line = d.fixed ?? (lined ? p.line : null);
        if (lined && line === null) continue;
        const id = String(d.kind === "handicap" && side === "away" ? -line! + 0 : line);
        const m = lines.get(id) ?? lines.set(id, {}).get(id)!;
        const s = m[side] ??= { selection_key: side, line, label: label(d, side, line, home, away), best: null, books: [] };
        const open = p.open_line === p.line && p.open_price > 1 ? p.open_price : p.price;  // przy innej linii kurs otwarcia nie jest porównywalny
        s.books.push({ provider: r.provider, open, current: p.price, change_pct: pct(open, p.price), history: [], ...extra(p, detail) });
      }
      const found = [...lines].map(([id, m]) => ({ market_key: d.key, line: id === "null" ? null : Number(id), name: d.name, selections: Object.values(picks).flatMap((k) => (m[k] ? [m[k]!] : [])) }));
      for (const m of found) for (const s of m.selections) { s.books.sort((a, b) => b.current - a.current); s.best = { provider: s.books[0]!.provider, odds: s.books[0]!.current }; }
      markets.push(...found.sort((a, b) => b.selections[0]!.books.length - a.selections[0]!.books.length || (a.line ?? 0) - (b.line ?? 0)));
    }
    const draw = sport !== "football" ? undefined : g.flatMap((r) => (r.prices ?? []).filter((p) => p.pick === "draw" && p.price > 1 && p.open_price > 1).map((p): Book => ({ provider: r.provider, open: p.open_price, current: p.price, change_pct: pct(p.open_price, p.price), history: [] })));
    const total_moves = sport !== "nba" ? undefined : g.flatMap((r): TotalMove[] => {
      const o = (r.prices ?? []).find((p) => p.pick === "over"), u = (r.prices ?? []).find((p) => p.pick === "under");
      return o?.line != null && o.open_line != null && u ? [{ provider: r.provider, open_line: o.open_line, line: o.line, over: [o.open_price, o.price], under: [u.open_price, u.price] }] : [];
    });
    const p_draw = sport === "football" && main.p_home != null && main.p_away != null ? 1 - main.p_home - main.p_away : null;
    return { sport, ...(draw?.length ? { draw } : {}), ...(p_draw !== null && p_draw > 0 ? { p_draw } : {}), ...(total_moves?.length ? { total_moves } : {}), match_key: [main.league, main.home_key, main.away_key, day].filter(Boolean).join("|"), league: sport === "football" ? FOOTBALL_LEAGUES[main.league!] ?? main.league! : LEAGUE_NAME[sport],
      home, away, home_key: main.home_key, away_key: main.away_key, start_at: start, refs: g.map((r) => ({ provider: r.provider, id: r.id })), markets };
  }).filter((o) => o.markets.length).sort((a, b) => a.start_at.localeCompare(b.start_at));
}

/** Terminarz jest z PandaScore (z niego przyjdzie wynik); kursy dokładamy z meczów bukmacherów rozpoznanych jako ten sam mecz. */
export function buildCs2Offers(rows: Cs2Row[], books: Cs2BookRow[] = [], detail = false): Offer[] {
  const found = new Map<string, Map<string, Cs2BookRow>>(), named = (x: { home: string; away: string; start_at: string }) => ({ home: x.home, away: x.away, start: new Date(x.start_at).toISOString() });
  for (const b of books) {
    const hits = rows.flatMap((r) => { const s = sameMatch(named(r), named(b)); return s ? [{ r, swap: s.swap, gap: Math.abs(Date.parse(r.start_at) - Date.parse(b.start_at)) }] : []; }).sort((x, y) => x.gap - y.gap);
    if (!hits.length || (hits[1] && hits[1].gap === hits[0]!.gap)) continue;  // dwa mecze o tej samej porze: nie zgadujemy
    const { r, swap } = hits[0]!, turn = (p: string) => (!swap ? p : ({ home: "away", away: "home", hcp_home: "hcp_away", hcp_away: "hcp_home" } as Record<string, string>)[p] ?? p);
    const mine = found.get(r.id) ?? found.set(r.id, new Map()).get(r.id)!;
    if (!mine.has(b.provider)) mine.set(b.provider, { ...b, prices: (b.prices ?? []).map((p) => ({ ...p, pick: turn(p.pick) })) });
  }
  return rows.map((r) => {
    const s = (selection_key: string, line: number | null, text: string): Selection => ({ selection_key, line, label: text, best: null, books: [] });
    const markets: Market[] = [{ market_key: "CS2_WINNER", line: null, name: "Zwycięzca meczu", selections: [s("home", null, r.home + " wygra"), s("away", null, r.away + " wygra")] }];
    const lines = r.best_of === 3 ? [2.5] : r.best_of === 5 ? [3.5, 4.5] : [];
    for (const l of lines) markets.push({ market_key: "CS2_TOTAL_MAPS", line: l, name: "Liczba map", selections: [s("over", l, `Powyżej ${num(l)} mapy`), s("under", l, `Poniżej ${num(l)} mapy`)] });
    for (const l of lines.length ? [-1.5, 1.5] : []) markets.push({ market_key: "CS2_HANDICAP_MAPS", line: l, name: "Handicap map", selections: [s("home", l, `${r.home} ${signed(l)} mapy`), s("away", -l, `${r.away} ${signed(-l)} mapy`)] });
    const PICK: Record<string, Record<string, string>> = { CS2_WINNER: { home: "home", away: "away" }, CS2_TOTAL_MAPS: { over: "over", under: "under" }, CS2_HANDICAP_MAPS: { home: "hcp_home", away: "hcp_away" } };
    for (const m of markets) for (const x of m.selections) {
      for (const b of found.get(r.id)?.values() ?? []) for (const p of b.prices ?? []) if (p.pick === PICK[m.market_key]![x.selection_key] && (p.line || null) === x.line && p.price > 1) x.books.push({ provider: b.provider, open: p.open_price, current: p.price, change_pct: pct(p.open_price, p.price), history: [], ...(detail ? { first: p.open_price, checked_at: p.checked_at ?? null } : {}) });
      x.books.sort((p, q) => q.current - p.current); if (x.books[0]) x.best = { provider: x.books[0].provider, odds: x.books[0].current };
    }
    return { sport: "cs2" as const, match_key: String(r.id), league: [r.league, r.tournament].filter(Boolean).join(" · ").slice(0, 160), home: r.home, away: r.away, home_key: String(r.home_id), away_key: String(r.away_id), start_at: new Date(r.start_at).toISOString(),
      refs: [{ provider: "pandascore", id: String(r.id) }], markets };
  });
}

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
export async function loadOffers(sql: Sql, sport: Sport, detail = false, scope: Scope = HOME_COUNTRY): Promise<Offer[]> {
  const country = scope === "all" ? HOME_COUNTRY : scope;  // „all” liczą tylko NFL i Euroliga (Market Edge ze wszystkich firm); CS2 i F1 mamy tylko z Polski
  if (sport === "cs2") {
    const books = await sql`SELECT m.provider, m.home, m.away, m.start_at,
        (SELECT json_agg(json_build_object('provider', o.provider, 'pick', o.pick, 'line', o.line::float8, 'price', o.price::float8, 'open_line', o.line::float8, 'open_price', o.open_price::float8, 'checked_at', o.checked_at)) FROM public.cs2_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.cs2_book_matches m WHERE m.start_at > now() AND m.last_seen > now() - interval '6 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active)`;
    return buildCs2Offers(await sql`
    SELECT id::text, league, tournament, home, away, home_id::text, away_id::text, start_at, best_of FROM public.cs2_matches
    WHERE start_at > now() AND start_at < now() + interval '14 days' AND status = 'not_started' ORDER BY start_at LIMIT 300`, books as Cs2BookRow[], detail);
  }
  if (sport === "f1") {
    const [rows, races] = await Promise.all([sql`
      SELECT m.provider, m.provider_match_id AS id, m.kind, m.name, m.start_at,
        (SELECT json_agg(json_build_object('market', o.market, 'runner', o.runner, 'price', o.price::float8, 'open_price', o.open_price::float8, 'checked_at', o.checked_at)) FROM public.f1_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.f1_events m WHERE m.start_at > now() AND m.last_seen > now() - interval '12 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.provider, m.provider_match_id`,
      sql`SELECT season, race, start_at FROM public.f1_races WHERE race <> 'championship' AND start_at > now() - interval '7 days'`]);
    return buildF1Offers(rows as F1Row[], races as RaceRow[], detail);
  }
  if (sport === "nfl") return buildOffers("nfl", await scoped(scope, async (country) => await sql`
      SELECT m.provider, m.provider_match_id AS id, m.home AS home_key, m.away AS away_key, m.start_at,
        (SELECT json_agg(json_build_object('provider', o.provider, 'pick', o.pick, 'line', o.line::float8, 'price', o.price::float8, 'open_line', o.open_line::float8, 'open_price', o.open_price::float8, 'checked_at', o.checked_at)) FROM public.nfl_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.nfl_matches m WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.provider, m.provider_match_id` as any[]) as OddsRow[], detail);
  if (sport === "euroleague") return buildOffers("euroleague", await scoped(scope, async (country) => await sql`
      SELECT m.provider, m.provider_match_id AS id, m.home AS home_key, m.away AS away_key, m.start_at,
        (SELECT json_agg(json_build_object('provider', o.provider, 'pick', o.pick, 'line', o.line::float8, 'price', o.price::float8, 'open_line', o.open_line::float8, 'open_price', o.open_price::float8, 'checked_at', o.checked_at)) FROM public.euroleague_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.euroleague_matches m WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.provider, m.provider_match_id` as any[]) as OddsRow[], detail);
  const rows = sport === "football" && country !== HOME_COUNTRY ? (await footballRows(sql, country)).map((r) => ({ ...r, home_key: r.home_team, away_key: r.away_team, prices: (r.prices ?? []).map((p) => ({ ...p, provider: r.provider, line: null, open_line: null })) }))
    : sport === "football" ? await sql`
      SELECT DISTINCT ON (m.provider, m.provider_match_id) m.provider, m.provider_match_id AS id, m.league, p.home_team AS home_key, p.away_team AS away_key, m.home, m.away, m.start_at, p.p_home::float8 AS p_home, p.p_away::float8 AS p_away,
        (SELECT json_agg(json_build_object('provider', o.provider, 'pick', o.pick, 'line', null, 'price', o.price::float8, 'open_line', null, 'open_price', o.open_price::float8, 'checked_at', o.checked_at)) FROM public.football_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.football_matches m JOIN public.football_predictions p USING (provider, provider_match_id) WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.provider, m.provider_match_id, p.predicted_at DESC`
    : sport === "nba" ? await sql`
      SELECT m.provider, m.provider_match_id AS id, m.home AS home_key, m.away AS away_key, m.start_at,
        (SELECT json_agg(json_build_object('provider', o.provider, 'pick', o.pick, 'line', o.line::float8, 'price', o.price::float8, 'open_line', o.open_line::float8, 'open_price', o.open_price::float8, 'checked_at', o.checked_at)) FROM public.nba_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.nba_matches m WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.provider, m.provider_match_id`
    : await sql`
      SELECT m.provider, m.provider_match_id AS id, m.home AS home_key, m.away AS away_key, m.start_at,
        (SELECT json_agg(json_build_object('provider', o.provider, 'pick', o.pick, 'line', o.line::float8, 'price', o.price::float8, 'open_line', o.open_line::float8, 'open_price', o.open_price::float8, 'checked_at', o.checked_at)) FROM public.nhl_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.nhl_matches m WHERE m.start_at > now() AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.provider, m.provider_match_id`;
  return buildOffers(sport, rows as OddsRow[], detail);
}

/** Kursy z chwili publikacji w tym samym kształcie co kursy tenisowe z katalogu. */
export function frozenOdds(snapshot: Record<string, any>, marketKey: string, line: unknown) {
  const books = Array.isArray(snapshot.books) ? snapshot.books : [];
  const best = books[0] ? { provider: String(books[0].provider), odds: Number(books[0].current) } : Number(snapshot.odds) > 1 ? { provider: String(snapshot.odds_source ?? ""), odds: Number(snapshot.odds) } : null;
  return best ? { market: marketKey, line: line == null ? null : Number(line), side: "A", books, best, frozen: true, massive_alert: { active: false, dropped: 0, books: books.length, min_books: 3, min_pct: 5 } } : null;
}

/** Bieżące kursy opublikowanych typów spoza tenisa, liczone po każdej partii. Gdy linii już nie ma w ofercie, zostają kursy z publikacji. */
export const LIVE_TIP_ODDS_KEY = "tips/live-odds.json";
type Bucket = { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> };
export async function refreshLiveTipOdds(sql: Sql, bucket: Bucket, now = new Date(), country: Country = HOME_COUNTRY, tennis: Array<Pick<Offer, "match_key" | "markets">> = []): Promise<number> {
  const tips = await sql`SELECT p.id::text, m.sport, m.match_key, p.market_key, p.selection_key, p.line_value::float8 AS line FROM public.published_tips p JOIN public.sport_matches m ON m.id = p.match_id WHERE p.status = 'published' AND m.start_at > now()`;
  // Tenis poza Polską: polskie kursy tenisa czyta trasa /tips z katalogu, tu dochodzą kursy innego kraju.
  if (tennis.length) tips.push(...await sql`SELECT p.id::text, 'tennis' AS sport, p.event_id::text AS match_key, p.market_key, p.selection_key, p.line_value::float8 AS line FROM public.published_tips p JOIN public.tennis_events e ON e.id = p.event_id WHERE p.status = 'published' AND e.scheduled_at > now()`);
  const live: Record<string, unknown> = {};
  for (const sport of new Set(tips.map((t) => t.sport as Sport | "tennis"))) {
    const list = (sport === "tennis" ? tennis : await loadOffers(sql, sport, false, country)) as Offer[], players = country === HOME_COUNTRY && tips.some((t) => t.sport === sport && isPlayerMarket(t.market_key));
    const offers = new Map((players ? await withPlayerMarkets(sql, list) : list).map((o) => [o.match_key, o]));
    for (const t of tips.filter((x) => x.sport === sport)) {
      const books = offers.get(t.match_key)?.markets.filter((m) => m.market_key === t.market_key).flatMap((m) => m.selections).find((s) => s.selection_key === t.selection_key && s.line === (t.line ?? null))?.books;
      if (books?.length) live[t.id] = { ...frozenOdds({ books }, t.market_key, t.line), frozen: false };
    }
  }
  await bucket.put(countryKey(LIVE_TIP_ODDS_KEY, country), JSON.stringify({ generated_at: now.toISOString(), tips: live }), { httpMetadata: { contentType: "application/json" } });
  return Object.keys(live).length;
}
export async function readLiveTipOdds(bucket: Pick<Bucket, "get">, now = Date.now(), country: Country = HOME_COUNTRY): Promise<Record<string, any>> {
  const o = await bucket.get(countryKey(LIVE_TIP_ODDS_KEY, country)); if (!o) return {};
  const d = JSON.parse(await o.text()) as { generated_at: string; tips: Record<string, any> };
  return now - Date.parse(d.generated_at) < 8 * 3600e3 ? d.tips ?? {} : {};
}

export const isSportTipRoute = (path: string) => path === "/admin/tips/sport-matches" || path === "/admin/tips/sport";
type Deps = { json(body: unknown, status?: number): Response; error(status: number, code: string, message: string): Response; readJson(): Promise<Record<string, unknown> | null>; userId: string };

export async function handleSportTips(request: Request, url: URL, sql: Sql, d: Deps): Promise<Response | null> {
  if (url.pathname === "/admin/tips/sport-matches" && request.method === "GET") {
    const sport = url.searchParams.get("sport") as Sport;
    if (!SPORTS.includes(sport)) return d.error(400, "invalid_sport", "Unknown sport");
    // Jeden mecz (match_key): razem z zakładami na zawodników. Na liście meczów ich nie ma, bo jest ich kilkaset na mecz.
    const one = url.searchParams.get("match_key"), offers = await loadOffers(sql, sport);
    return d.json({ sport, matches: (one === null ? offers : await withPlayerMarkets(sql, offers.filter((o) => o.match_key === one))).map(({ draw: _draw, p_draw: _p, total_moves: _moves, ...o }) => o) });
  }
  if (url.pathname !== "/admin/tips/sport" || request.method !== "POST") return null;
  const b = await d.readJson();
  const allowed = ["sport", "match_key", "market_key", "selection_key", "line_value", "access_tier", "analysis_text", "publish", "odds", "odds_source"];
  if (!b || Object.keys(b).some((k) => !allowed.includes(k)) || !SPORTS.includes(b.sport as Sport) || typeof b.match_key !== "string" || b.match_key.length > 200
    || typeof b.market_key !== "string" || typeof b.selection_key !== "string" || !["free", "premium"].includes(String(b.access_tier)) || typeof b.publish !== "boolean"
    || (b.line_value != null && (typeof b.line_value !== "number" || !Number.isFinite(b.line_value)))
    || (b.analysis_text != null && (typeof b.analysis_text !== "string" || b.analysis_text.length > 4000))) return d.error(400, "invalid_tip", "Invalid tip payload");
  const sport = b.sport as Sport, line = (b.line_value as number | null | undefined) ?? null;
  const found = (await loadOffers(sql, sport)).filter((o) => o.match_key === b.match_key), offer = (isPlayerMarket(b.market_key) ? await withPlayerMarkets(sql, found) : found)[0];
  if (!offer) return d.error(409, "match_not_available", "The match has already started or is not in the offer");
  const pick = offer.markets.filter((m) => m.market_key === b.market_key).flatMap((m) => m.selections).find((s) => s.selection_key === b.selection_key && s.line === line);
  if (!pick) return d.error(409, "selection_not_available", "This selection is no longer in the offer");
  let odds = pick.best?.odds ?? null, source = pick.best?.provider ?? null;
  if (sport === "cs2" && !pick.best) {
    if (typeof b.odds !== "number" || !(b.odds > 1 && b.odds <= 1000) || !BOOKS.includes(String(b.odds_source))) return d.error(400, "odds_required", "Enter the odds and the bookmaker");
    odds = Math.round(b.odds * 1000) / 1000; source = String(b.odds_source);
  } else if (b.odds !== undefined || b.odds_source !== undefined) return d.error(400, "invalid_tip", "Odds for this selection come from the database");
  const { tip, duplicate } = await saveSportTip(sql, offer, b.market_key, pick, { odds: odds!, source: source!, tier: String(b.access_tier), publish: b.publish, analysis: b.analysis_text as string | null | undefined, userId: d.userId });
  return d.json({ tip, label: pick.label, odds, duplicate }, duplicate ? 200 : 201);
}

/** Zapis typu spoza tenisa z zamrożonymi kursami. Ten sam zakład drugi raz nie powstaje: zwracamy istniejący. */
export async function saveSportTip(sql: Sql, offer: Offer, marketKey: string, pick: Selection, o: { odds: number; source: string; tier: string; publish: boolean; analysis?: string | null; userId: string | null; origin?: string; extra?: Record<string, unknown> }): Promise<{ tip: { id: string; status: string } | null; duplicate: boolean }> {
  const sport = offer.sport, line = pick.line;
  const books = pick.books.length ? pick.books : [{ provider: o.source, open: o.odds, current: o.odds, change_pct: 0, history: [] }];
  const statistics = await safeTipStats(sql, offer, marketKey, pick.selection_key, line);
  const prediction = await safePrediction(sql, offer, marketKey, line, pick.selection_key);
  const snapshot = { odds: o.odds, odds_source: o.source, odds_observed_at: new Date().toISOString(), canonical_market_id: marketKey, selection_label: pick.label, source: o.origin ?? "admin_manual", sport, books, ...(statistics ? { statistics } : {}), ...(prediction ? { model_event: prediction } : {}), ...o.extra };
  const key = [o.origin === "community" ? "community" : "sport", sport, offer.match_key, marketKey, line ?? "", pick.selection_key].join(":").slice(0, 180), status = o.publish ? "published" : "draft";
  const analysis = o.analysis?.trim() || null;
  const rows = await sql`
    WITH m AS (
      INSERT INTO public.sport_matches AS x (sport, match_key, league, home, away, home_key, away_key, start_at, refs)
      VALUES (${sport}, ${offer.match_key}, ${offer.league}, ${offer.home}, ${offer.away}, ${offer.home_key}, ${offer.away_key}, ${offer.start_at}::timestamptz, ${JSON.stringify(offer.refs)}::jsonb)
      ON CONFLICT (sport, match_key) DO UPDATE SET start_at = excluded.start_at, refs = excluded.refs, updated_at = now()
      RETURNING id
    ), tip AS (
      INSERT INTO public.published_tips (match_id, source_model_family, tip_type, market_key, selection_key, line_value, access_tier, publication_snapshot, analysis_text, analysis_metadata, idempotency_key, created_by, status, published_at)
      SELECT m.id, 'manual', 'standard', ${marketKey}::text, ${pick.selection_key}::text, ${line}::numeric, ${o.tier}::text, ${JSON.stringify(snapshot)}::jsonb, ${analysis}::text, '{}'::jsonb, ${key}::text, ${o.userId}::uuid, ${status}::text, CASE WHEN ${status}::text = 'published' THEN now() END
      FROM m ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, status
    ), audit AS (
      INSERT INTO public.published_tip_audit (tip_id, actor_user_id, action, after_state)
      SELECT id, ${o.userId}::uuid, CASE WHEN status = 'published' THEN 'published' ELSE 'created' END, jsonb_build_object('status', status, 'sport', ${sport}::text) FROM tip RETURNING tip_id
    )
    SELECT tip.id::text, tip.status FROM tip JOIN audit ON audit.tip_id = tip.id`;
  if (rows.length) return { tip: rows[0], duplicate: false };
  const existing = await sql`SELECT id::text, status FROM public.published_tips WHERE idempotency_key = ${key} LIMIT 1`;
  return { tip: existing[0] ?? null, duplicate: true };
}
