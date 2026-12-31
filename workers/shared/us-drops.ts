// Dropping odds: NBA, NHL, NFL, Euroliga i Formuła 1. Zasada wspólna: co najmniej 3 bukmacherów obniżyło kurs o min. 5% od pierwszego zapisanego u nich kursu.
// Handicap i suma tylko wtedy, gdy linia się nie zmieniła i jest ta sama u wszystkich liczonych bukmacherów: kurs na −3,5 i na −5,5 to różne zakłady.
// Remis po 60 minutach pominięty, jak w piłce. Nie wpływa na Value Bets ani na wybór typów.
import { countryKey, HOME_COUNTRY, scoped, type Scope } from "./bookmakers";
import { otherOdds, type DroppingOddsEvent, type OtherOdds } from "./dropping-odds";
import { DROP_MIN_BOOKS, DROP_MIN_PCT } from "./football-drops";
import type { League } from "./nba";

export const US_DROPS_KEY = "value/us-drops.json";
const MAX_AGE_MS = 12 * 3600e3;
/** Nazwa ligi na kafelku. */
export const LEAGUE_NAME: Record<League, string> = { nba: "NBA", nhl: "NHL", nfl: "NFL", euroleague: "Euroliga" };
export const TEAM_NAMES: Record<League, Record<string, string>> = {
  euroleague: { ASV: "ASVEL", BAR: "Barcelona", BAS: "Baskonia", BAY: "Bayern", BES: "Beşiktaş", CZV: "Crvena zvezda", DUB: "Dubai Basketball", EFS: "Anadolu Efes", FEN: "Fenerbahçe", HTA: "Hapoel Tel Aviv", MIL: "Olimpia Milano", MTA: "Maccabi Tel Aviv", OLY: "Olympiacos", PAO: "Panathinaikos", PRS: "Paris Basketball", PTZ: "Partizan", RMA: "Real Madrid", VAL: "Valencia Basket", VIR: "Virtus Bologna", ZAL: "Žalgiris" },
  nba: { ATL: "Atlanta Hawks", BOS: "Boston Celtics", BKN: "Brooklyn Nets", CHA: "Charlotte Hornets", CHI: "Chicago Bulls", CLE: "Cleveland Cavaliers", DAL: "Dallas Mavericks", DEN: "Denver Nuggets", DET: "Detroit Pistons", GSW: "Golden State Warriors", HOU: "Houston Rockets", IND: "Indiana Pacers", LAC: "Los Angeles Clippers", LAL: "Los Angeles Lakers", MEM: "Memphis Grizzlies", MIA: "Miami Heat", MIL: "Milwaukee Bucks", MIN: "Minnesota Timberwolves", NOP: "New Orleans Pelicans", NYK: "New York Knicks", OKC: "Oklahoma City Thunder", ORL: "Orlando Magic", PHI: "Philadelphia 76ers", PHX: "Phoenix Suns", POR: "Portland Trail Blazers", SAC: "Sacramento Kings", SAS: "San Antonio Spurs", TOR: "Toronto Raptors", UTA: "Utah Jazz", WAS: "Washington Wizards" },
  nhl: { ANA: "Anaheim Ducks", BOS: "Boston Bruins", BUF: "Buffalo Sabres", CAR: "Carolina Hurricanes", CBJ: "Columbus Blue Jackets", CGY: "Calgary Flames", CHI: "Chicago Blackhawks", COL: "Colorado Avalanche", DAL: "Dallas Stars", DET: "Detroit Red Wings", EDM: "Edmonton Oilers", FLA: "Florida Panthers", LAK: "Los Angeles Kings", MIN: "Minnesota Wild", MTL: "Montreal Canadiens", NJD: "New Jersey Devils", NSH: "Nashville Predators", NYI: "New York Islanders", NYR: "New York Rangers", OTT: "Ottawa Senators", PHI: "Philadelphia Flyers", PIT: "Pittsburgh Penguins", SEA: "Seattle Kraken", SJS: "San Jose Sharks", STL: "St. Louis Blues", TBL: "Tampa Bay Lightning", TOR: "Toronto Maple Leafs", UTA: "Utah Mammoth", VAN: "Vancouver Canucks", VGK: "Vegas Golden Knights", WPG: "Winnipeg Jets", WSH: "Washington Capitals" },
  nfl: { ARI: "Arizona Cardinals", ATL: "Atlanta Falcons", BAL: "Baltimore Ravens", BUF: "Buffalo Bills", CAR: "Carolina Panthers", CHI: "Chicago Bears", CIN: "Cincinnati Bengals", CLE: "Cleveland Browns", DAL: "Dallas Cowboys", DEN: "Denver Broncos", DET: "Detroit Lions", GB: "Green Bay Packers", HOU: "Houston Texans", IND: "Indianapolis Colts", JAX: "Jacksonville Jaguars", KC: "Kansas City Chiefs", LA: "Los Angeles Rams", LAC: "Los Angeles Chargers", LV: "Las Vegas Raiders", MIA: "Miami Dolphins", MIN: "Minnesota Vikings", NE: "New England Patriots", NO: "New Orleans Saints", NYG: "New York Giants", NYJ: "New York Jets", PHI: "Philadelphia Eagles", PIT: "Pittsburgh Steelers", SEA: "Seattle Seahawks", SF: "San Francisco 49ers", TB: "Tampa Bay Buccaneers", TEN: "Tennessee Titans", WAS: "Washington Commanders" },
};
const MARKET: Record<string, [id: string, name: string]> = { home: ["WINNER", "Zwycięzca meczu"], away: ["WINNER", "Zwycięzca meczu"], home60: ["REGULATION", "Wynik po 60 minutach"], away60: ["REGULATION", "Wynik po 60 minutach"],
  hcp_home: ["HANDICAP", "Handicap"], hcp_away: ["HANDICAP", "Handicap"], over: ["TOTAL", "Suma"], under: ["TOTAL", "Suma"], over60: ["TOTAL60", "Suma po 60 minutach"], under60: ["TOTAL60", "Suma po 60 minutach"] };
export type UsDropRow = { league: League; id: string; provider: string; start_at: string; home: string; away: string; pick: string; line: number | null; open_line: number | null; price: number; open_price: number; changed_at: string };
export type UsDropEvent = DroppingOddsEvent & { sport: League | "f1" };
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> }

export function buildUsDrops(rows: UsDropRow[], now: number): UsDropEvent[] {
  const games = new Map<string, { row: UsDropRow; bets: Map<string, any[]>; offers: Map<string, OtherOdds[]> }>();
  for (const r of rows) {
    const start = Date.parse(r.start_at), pct = (r.open_price - r.price) / r.open_price * 100;
    if (!(start > now) || !MARKET[r.pick] || !(r.price > 1)) continue;
    // Mecze w USA zaczynają się około północy UTC, a bukmacherzy podają godzinę z różnicą kilku minut.
    const key = [r.league, r.home, r.away, new Date(start - 8 * 3600e3).toISOString().slice(0, 10)].join("|");
    const g = games.get(key) ?? { row: r, bets: new Map<string, any[]>(), offers: new Map<string, OtherOdds[]>() }; games.set(key, g);
    const bet = r.pick + "|" + (r.line ?? ""), same = r.line === r.open_line;
    g.offers.set(bet, [...(g.offers.get(bet) ?? []), { provider: r.provider, opening_odds: same ? r.open_price : null, current_odds: r.price }]);
    if (!same || !(pct >= DROP_MIN_PCT)) continue;
    const list: any[] = g.bets.get(bet) ?? []; g.bets.set(bet, list);
    if (!list.some((b) => b.provider === r.provider)) list.push({ provider: r.provider, opening_odds: r.open_price, current_odds: r.price, drop_pct: Number(pct.toFixed(2)), updated_at: r.changed_at });
  }
  return [...games.values()].flatMap(({ row: m, bets, offers }) => {
    const drops = [...bets].filter(([, b]) => b.length >= DROP_MIN_BOOKS).map(([bet, b]) => {
      const [pick, line] = bet.split("|") as [string, string], [id, name] = MARKET[pick]!; b.sort((x, y) => y.drop_pct - x.drop_pct);
      return { market: { kind: id.toLowerCase(), name, canonical_market_id: m.league.toUpperCase() + "_" + id, canonical_line: line === "" ? null : Number(line) }, selection: pick, bookmaker_count: b.length, best_drop: b[0], bookmakers: b, others: otherOdds(offers.get(bet) ?? [], b) };
    }).sort((x, y) => y.best_drop.drop_pct - x.best_drop.drop_pct);
    const h = TEAM_NAMES[m.league][m.home] ?? m.home, a = TEAM_NAMES[m.league][m.away] ?? m.away;
    return drops.length ? [{ sport: m.league, event_id: m.league + ":" + m.provider + ":" + m.id, event_start: new Date(m.start_at).toISOString(), event_name: h + " - " + a, home_player: h, away_player: a, tournament_name: LEAGUE_NAME[m.league], tour: null, category_name: null, drops }] : [];
  }).sort((x, y) => y.drops[0]!.best_drop.drop_pct - x.drops[0]!.best_drop.drop_pct);
}

/** f1: spadki Formuły 1 policzone z tych samych ofert co typy (f1-offers.ts). */
export async function refreshUsDrops(sql: Sql, bucket: Bucket, now = new Date(), scope: Scope = HOME_COUNTRY, f1: UsDropEvent[] = []): Promise<{ matches: number; drops: number }> {
  const rows = await scoped(scope, async (country) => await sql`SELECT 'nba' AS league, m.provider_match_id AS id, m.provider, m.start_at, m.home, m.away, o.pick, o.line::float8, o.open_line::float8, o.price::float8, o.open_price::float8, o.changed_at
      FROM public.nba_matches m JOIN public.nba_odds o USING (provider, provider_match_id) WHERE m.start_at > now() AND o.active AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active)
    UNION ALL SELECT 'nhl', m.provider_match_id, m.provider, m.start_at, m.home, m.away, o.pick, o.line::float8, o.open_line::float8, o.price::float8, o.open_price::float8, o.changed_at
      FROM public.nhl_matches m JOIN public.nhl_odds o USING (provider, provider_match_id) WHERE m.start_at > now() AND o.active AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active)
    UNION ALL SELECT 'nfl', m.provider_match_id, m.provider, m.start_at, m.home, m.away, o.pick, o.line::float8, o.open_line::float8, o.price::float8, o.open_price::float8, o.changed_at
      FROM public.nfl_matches m JOIN public.nfl_odds o USING (provider, provider_match_id) WHERE m.start_at > now() AND o.active AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active)
    UNION ALL SELECT 'euroleague', m.provider_match_id, m.provider, m.start_at, m.home, m.away, o.pick, o.line::float8, o.open_line::float8, o.price::float8, o.open_price::float8, o.changed_at
      FROM public.euroleague_matches m JOIN public.euroleague_odds o USING (provider, provider_match_id) WHERE m.start_at > now() AND o.active AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active)` as any[]);
  const events = [...buildUsDrops(rows as unknown as UsDropRow[], now.getTime()), ...f1].sort((x, y) => y.drops[0]!.best_drop.drop_pct - x.drops[0]!.best_drop.drop_pct);
  await bucket.put(countryKey(US_DROPS_KEY, scope), JSON.stringify({ generated_at: now.toISOString(), events }), { httpMetadata: { contentType: "application/json" } });
  return { matches: events.length, drops: events.reduce((s, e) => s + e.drops.length, 0) };
}
export async function readUsDrops(bucket: Pick<Bucket, "get">, now = Date.now(), scope: Scope = HOME_COUNTRY): Promise<UsDropEvent[]> {
  const o = await bucket.get(countryKey(US_DROPS_KEY, scope)); if (!o) return [];
  const d = JSON.parse(await o.text()) as { generated_at: string; events: UsDropEvent[] };
  return !Array.isArray(d.events) || now - Date.parse(d.generated_at) > MAX_AGE_MS ? [] : d.events.filter((e) => Date.parse(String(e.event_start)) > now);
}
