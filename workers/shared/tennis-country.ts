// Tenis poza Polską (25.12.2026): łączy ten sam mecz u kilku bukmacherów jednego kraju i liczy spadki kursów.
// Gdy mecz jest w naszym katalogu, bierze jego nazwiska i numer (turniej, szansa Owl). Polski katalog tenisa bez zmian.
import { COUNTRY_BOOKS, countryKey, HOME_COUNTRY, scoped, type Scope } from "./bookmakers";
import { otherOdds, sameCanonicalPlayer, type DroppingOddsEvent, type OtherOdds } from "./dropping-odds";
import { fairProbs, type TennisDecision } from "./value-differences";

export const TENNIS_DROPS_KEY = "value/tennis-drops.json";
const MIN_BOOKS = 3, MIN_PCT = 5, NEAR_MS = 12 * 3600e3, MAX_AGE_MS = 12 * 3600e3;
type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;
interface Bucket { get(key: string): Promise<{ text(): Promise<string> } | null>; put(key: string, value: string, options?: any): Promise<unknown> }

export type BookPrice = { pick: string; line: number; price: number; open: number; at: string | null; checked_at: string };
export type BookRow = { provider: string; id: string; start_at: string; tournament: string; home: string; away: string; prices: BookPrice[] | null };
export type KnownEvent = { id: string; start_at: string; tournament: string | null; home: string; away: string };
/** Jeden mecz: ceny każdego bukmachera już w kolejności graczy A i B. */
export type TennisGame = { event_id: string; start_at: string; tournament: string; home: string; away: string; books: Array<{ provider: string; prices: BookPrice[] }> };

/** „H. Hurkacz”, „Hurkacz, Hubert” i „Hubert Hurkacz” to ta sama osoba; samo nazwisko nie wystarcza. */
export const samePlayer = (a: string, b: string) => sameCanonicalPlayer(a, b) || sameCanonicalPlayer(b, a);
type Pair = { home: string; away: string; start_at: string };
/** 1 = ta sama kolejność, −1 = odwrotna, 0 = inny mecz. */
export function sameGame(a: Pair, b: Pair): 1 | -1 | 0 {
  if (Math.abs(Date.parse(a.start_at) - Date.parse(b.start_at)) > NEAR_MS) return 0;
  return samePlayer(a.home, b.home) && samePlayer(a.away, b.away) ? 1 : samePlayer(a.home, b.away) && samePlayer(a.away, b.home) ? -1 : 0;
}
const TURN: Record<string, string> = { home: "away", away: "home", sets_hcp_home: "sets_hcp_away", sets_hcp_away: "sets_hcp_home" };
const turn = (p: BookPrice): BookPrice => ({ ...p, pick: TURN[p.pick] ?? p.pick.replace(/^score_(\d)_(\d)$/, "score_$2_$1") });

export function buildTennisGames(rows: BookRow[], known: KnownEvent[]): TennisGame[] {
  const games: TennisGame[] = [];
  for (const r of rows) {
    if (!r.prices?.length) continue;
    const find = <T extends Pair>(list: T[]) => { const hits = list.flatMap((g) => { const d = sameGame(g, r); return d ? [{ g, d }] : []; }); return hits.length === 1 ? hits[0]! : hits.length ? null : undefined; };
    let hit = find(games); if (hit === null) continue;  // pasuje do dwóch meczów: nie zgadujemy
    if (!hit) {
      const event = find(known);
      const g: TennisGame = event ? { event_id: event.g.id, start_at: event.g.start_at, tournament: event.g.tournament || r.tournament, home: event.g.home, away: event.g.away, books: [] }
        : { event_id: "tennis:" + r.provider + ":" + r.id, start_at: r.start_at, tournament: r.tournament, home: r.home, away: r.away, books: [] };
      games.push(g); hit = { g, d: event ? event.d : 1 };
    }
    if (hit.g.books.some((b) => b.provider === r.provider)) continue;
    hit.g.books.push({ provider: r.provider, prices: hit.d === 1 ? r.prices : r.prices.map(turn) });
  }
  return games;
}

/** Polskie kursy tenisa w tym samym kształcie: do średnich spadków liczonych z firm ze wszystkich krajów. */
export function homeBookRows(rows: HomeTennisRow[]): BookRow[] {
  const out = new Map<string, BookRow>();
  for (const r of rows) {
    const side = r.selection === "PARTICIPANT_A" ? "home" : r.selection === "PARTICIPANT_B" ? "away" : null, over = r.selection === "OVER" ? "over" : r.selection === "UNDER" ? "under" : null;
    const pick = r.market === "TENNIS_MATCH_WINNER" ? side : r.market === "TENNIS_MATCH_TOTAL_GAMES" && over && r.line !== null ? "games_" + over : r.market === "TENNIS_MATCH_TOTAL_SETS" && over && r.line !== null ? "sets_" + over
      : r.market === "TENNIS_MATCH_SET_SCORE" && /^[0-3]-[0-3]$/.test(r.value ?? "") ? "score_" + r.value!.replace("-", "_") : null;
    if (!pick || !(r.odds > 1)) continue;
    const key = r.provider + "|" + r.event_id, b = out.get(key) ?? { provider: r.provider, id: r.event_id, start_at: new Date(r.start_at).toISOString(), tournament: r.league, home: r.player_a, away: r.player_b, prices: [] }; out.set(key, b);
    b.prices!.push({ pick, line: r.line ?? 0, price: r.odds, open: r.open, at: r.checked_at ?? null, checked_at: String(r.checked_at ?? "") });
  }
  return [...out.values()];
}
type HomeTennisRow = { event_id: string; start_at: string; league: string; player_a: string; player_b: string; provider: string; market: string; line: number | null; selection: string; value: string | null; odds: number; open: number; checked_at?: string | null };

/** Polskie kursy tenisa z katalogu, po jednym wierszu na kurs. */
export async function tennisQuotes(sql: Sql): Promise<any[]> {
  return await sql`
    SELECT e.id::text AS event_id, e.scheduled_at AS start_at, COALESCE(e.tournament_name, e.competition_label, 'Tenis') AS league, pa.display_name AS player_a, pb.display_name AS player_b, e.player_a_id::text,
      ep.provider, m.canonical_market_id AS market, COALESCE(o.canonical_line, m.canonical_line)::float8 AS line, o.canonical_selection_id AS selection, o.canonical_selection_value AS value, o.canonical_subject_player_id::text AS subject,
      o.odds::float8 AS odds, COALESCE(f.first_update_odds, o.odds)::float8 AS open, o.updated_at AS checked_at
    FROM public.tennis_events e JOIN public.tennis_players pa ON pa.id = e.player_a_id JOIN public.tennis_players pb ON pb.id = e.player_b_id
      JOIN public.tennis_event_provider_ids ep ON ep.event_id = e.id JOIN public.tennis_event_markets m ON m.event_provider_id = ep.id JOIN public.tennis_event_outcomes o ON o.market_id = m.id
      LEFT JOIN public.tennis_event_odds_first_update f ON f.outcome_id = o.id
    WHERE e.scheduled_at > now() AND e.scheduled_at < now() + interval '14 days' AND e.status = 'scheduled' AND ep.last_seen_at > now() - interval '8 hours'
      AND m.approved_market_kind IS NOT NULL AND m.canonical_market_id IS NOT NULL AND o.approved_selection AND o.canonical_selection_id IS NOT NULL AND o.odds > 1` as any[];
}
/** Polska firma pokazywana także za granicą (Betclic w Portugalii): jej tenis jest w polskim katalogu, a nie w tennis_book_*. */
const fromHome = (scope: Scope) => (scope === "all" || scope === HOME_COUNTRY ? [] : COUNTRY_BOOKS[scope].filter((p) => COUNTRY_BOOKS[HOME_COUNTRY].includes(p)));

export async function loadTennisBooks(sql: Sql, scope: Scope, home: BookRow[] = []): Promise<TennisGame[]> {
  const lent = fromHome(scope);
  const [rows, known, more] = await Promise.all([
    scoped(scope, async (country) => country === HOME_COUNTRY ? home as any[] : await sql`SELECT m.provider, m.provider_match_id AS id, m.start_at, m.tournament, m.home, m.away,
        (SELECT json_agg(json_build_object('pick', o.pick, 'line', o.line::float8, 'price', o.price::float8, 'open', o.open_price::float8, 'at', o.changed_at, 'checked_at', o.checked_at)) FROM public.tennis_book_odds o
          WHERE o.provider = m.provider AND o.provider_match_id = m.provider_match_id AND o.active) AS prices
      FROM public.tennis_book_matches m WHERE m.start_at > now() AND m.last_seen > now() - interval '8 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${country} AND active) ORDER BY m.start_at, m.provider` as any[]),
    sql`SELECT e.id::text, e.scheduled_at AS start_at, COALESCE(e.tournament_name, e.competition_label) AS tournament, pa.display_name AS home, pb.display_name AS away
      FROM public.tennis_events e JOIN public.tennis_players pa ON pa.id = e.player_a_id JOIN public.tennis_players pb ON pb.id = e.player_b_id
      WHERE e.scheduled_at > now() - interval '12 hours' AND e.scheduled_at < now() + interval '9 days' AND e.status = 'scheduled'`,
    lent.length ? tennisQuotes(sql).then((r) => homeBookRows(r.filter((x) => lent.includes(x.provider)))) : [],
  ]);
  const iso = <T extends { start_at: unknown }>(x: T) => ({ ...x, start_at: new Date(x.start_at as string).toISOString() });
  return buildTennisGames([...rows, ...more].map((r) => iso(r as any)) as BookRow[], known.map((r) => iso(r as any)) as KnownEvent[]).filter((g) => Date.parse(g.start_at) > Date.now());
}

type Bet = { market: string; name: string; line: number | null; selection: string };
function bet(p: BookPrice): Bet | null {
  const m = (market: string, name: string, line: number | null, selection: string): Bet => ({ market, name, line, selection });
  if (p.pick === "home" || p.pick === "away") return m("TENNIS_MATCH_WINNER", "Zwycięzca meczu", null, p.pick === "home" ? "player_a" : "player_b");
  if (/^games_/.test(p.pick)) return m("TENNIS_MATCH_TOTAL_GAMES", "Liczba gemów", p.line, p.pick.slice(6));
  if (/^sets_(over|under)$/.test(p.pick)) return m("TENNIS_MATCH_TOTAL_SETS", "Liczba setów", p.line, p.pick.slice(5));
  if (/^sets_hcp_/.test(p.pick)) return m("TENNIS_MATCH_SET_HANDICAP", "Handicap setowy", p.line, p.pick.endsWith("home") ? "player_a" : "player_b");
  const s = /^score_(\d)_(\d)$/.exec(p.pick); return s ? m("TENNIS_MATCH_SET_SCORE", "Dokładny wynik", null, s[1] + ":" + s[2]) : null;
}

/** Wiersze w kształcie polskiego katalogu: dalej liczy je ten sam kod co w Polsce (rule-runner, late-runner). */
export function tennisRows(games: TennisGame[]) {
  const SIDE: Record<string, string> = { player_a: "PARTICIPANT_A", player_b: "PARTICIPANT_B", over: "OVER", under: "UNDER" };
  return games.flatMap((g) => g.books.flatMap((b) => b.prices.flatMap((p) => {
    const x = bet(p); if (!x) return [];
    return [{ event_id: g.event_id, start_at: g.start_at, league: g.tournament, player_a: g.home, player_b: g.away, player_a_id: "player_a", provider: b.provider, market: x.market, line: x.line,
      selection: SIDE[x.selection] ?? "EXACT_SCORE", value: SIDE[x.selection] ? null : x.selection.replace(":", "-"), subject: x.selection.startsWith("player_") ? x.selection : null, odds: p.price, open: p.open, checked_at: p.checked_at }];
  })));
}

/** Zasada jak w Polsce: co najmniej 3 bukmacherów obniżyło kurs o min. 5% od pierwszego zapisanego. Handicapu setów, jak w Polsce, na liście nie ma. */
export function buildTennisDrops(games: TennisGame[], now: number): DroppingOddsEvent[] {
  return games.filter((g) => Date.parse(g.start_at) > now).flatMap((g) => {
    const bets = new Map<string, { bet: Bet; offers: OtherOdds[]; books: any[] }>();
    for (const b of g.books) for (const p of b.prices) {
      const x = bet(p); if (!x || x.market === "TENNIS_MATCH_SET_HANDICAP" || !(p.open > 1) || !(p.price > 1)) continue;
      const key = [x.market, x.line ?? "", x.selection].join("|"), e = bets.get(key) ?? { bet: x, offers: [], books: [] }; bets.set(key, e);
      e.offers.push({ provider: b.provider, opening_odds: p.open, current_odds: p.price });
      const pct = (p.open - p.price) / p.open * 100;
      if (pct >= MIN_PCT) e.books.push({ provider: b.provider, opening_odds: p.open, current_odds: p.price, drop_pct: Number(pct.toFixed(2)), updated_at: p.at });
    }
    const drops = [...bets.values()].filter((e) => e.books.length >= MIN_BOOKS).map(({ bet: x, offers, books }) => { books.sort((a, b) => b.drop_pct - a.drop_pct);
      return { market: { kind: x.market.toLowerCase(), name: x.name, canonical_market_id: x.market, canonical_line: x.line }, selection: x.selection, bookmaker_count: books.length, best_drop: books[0], bookmakers: books, others: otherOdds(offers, books) }; })
      .sort((a, b) => b.best_drop.drop_pct - a.best_drop.drop_pct);
    return drops.length ? [{ event_id: g.event_id, event_start: g.start_at, event_name: g.home + " - " + g.away, home_player: g.home, away_player: g.away, tournament_name: g.tournament, tour: null, category_name: null, drops }] : [];
  }).sort((a, b) => b.drops[0]!.best_drop.drop_pct - a.drops[0]!.best_drop.drop_pct);
}
export async function refreshTennisDrops(sql: Sql, bucket: Bucket, scope: Scope, now = new Date(), home: BookRow[] = []): Promise<{ matches: number; drops: number }> {
  const games = await loadTennisBooks(sql, scope, home), events = buildTennisDrops(games, now.getTime());
  await bucket.put(countryKey(TENNIS_DROPS_KEY, scope), JSON.stringify({ generated_at: now.toISOString(), events }), { httpMetadata: { contentType: "application/json" } });
  return { matches: games.length, drops: events.length };
}
export async function readTennisDrops(bucket: Pick<Bucket, "get">, scope: Scope, now = Date.now()): Promise<{ generated_at: string | null; events: DroppingOddsEvent[] }> {
  const none = { generated_at: null, events: [] }; if (scope === HOME_COUNTRY) return none;  // Polska czyta katalog kursów
  const o = await bucket.get(countryKey(TENNIS_DROPS_KEY, scope)); if (!o) return none;
  const d = JSON.parse(await o.text()) as { generated_at: string; events: DroppingOddsEvent[] };
  return !Array.isArray(d.events) || now - Date.parse(d.generated_at) > MAX_AGE_MS ? none : { ...d, events: d.events.filter((e) => Date.parse(String(e.event_start)) > now) };
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
/** Szansa Owl z decyzji silnika, a kursy bukmacherów danego kraju. Mecz bez pełnej pary kursów odpada. */
/** home: do polskich kursów z decyzji dokładamy kursy z innych krajów, zamiast je zastąpić. */
export function attachDecisions(games: TennisGame[], decisions: TennisDecision[], home = false): TennisDecision[] {
  const byId = new Map(games.map((g) => [g.event_id, g]));
  return decisions.flatMap((d) => {
    const quotes = (byId.get(d.event_id)?.books ?? []).flatMap((b) => { const a = b.prices.find((p) => p.pick === "home")?.price, z = b.prices.find((p) => p.pick === "away")?.price; return a && z ? [{ provider: b.provider, odds_a: a, odds_b: z }] : []; });
    if (home) { const mine = d.market?.quotes ?? [], names = new Set(mine.map((q) => q.provider)); quotes.splice(0, quotes.length, ...mine, ...quotes.filter((q) => !names.has(q.provider))); }
    const fair = quotes.map((q) => fairProbs([q.odds_a, q.odds_b])?.[0]).filter((v): v is number => v !== undefined);
    return fair.length ? [{ ...d, market: { p_a: median(fair), quotes } }] : [];
  });
}
