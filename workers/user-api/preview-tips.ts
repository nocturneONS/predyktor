// Włączone ponownie na chwilę (właściciel, 28.12.2026, 18:16): tylko tenis, NBA i NHL, do przejrzenia wyglądu. Same znikają 30.12.2026 o północy.
// TYMCZASOWE (właściciel, 27.12.2026, 10:42): po jednym typie testowym z tenisa, koszykówki i hokeja, żeby dopracować zawartość typów w etapie 7.
// Nie ma ich w bazie: dokleja je GET /tips tylko adminowi. Dlatego nie wchodzą do statystyk, rankingu, historii, Telegrama, social media ani artykułów,
// a opublikowanego typu nie dałoby się potem usunąć. Żeby je skasować: usuń ten plik, jego test i jedną linię w index.ts.
import { TEAM_NAMES } from "./sport-tips";
type Row = Record<string, any>;
/** Dawne typy właściciela: mecz, statystyki i kursy są prawdziwe, zmieniona jest tylko data. */
const TENNIS = "fb9ba9f0-e80c-4214-ab74-6d3d7af92d38", NBA = "539a9b2d-4273-4b14-9899-9154290a1d51";
const NOTE = "Typ testowy. Widzi go tylko administrator, a wynik nie liczy się do statystyk. W tym miejscu będzie analiza.";
const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const odds = (market: string, list: [string, number, number][]) => {
  const books = list.map(([provider, open, current]) => ({ provider, open, current, change_pct: Number(((current - open) / open * 100).toFixed(2)), history: [] })).sort((a, b) => b.current - a.current);
  return { market, line: null, side: "A", books, best: { provider: books[0]!.provider, odds: books[0]!.current }, frozen: false, massive_alert: { active: false, dropped: 0, books: books.length, min_books: 3, min_pct: 5 } };
};
// Alexandrova – Garland: kursy z 20.12.2026, 08:47 (public.ml_v2_predictions.odds_snapshot). Kursów otwarcia tam nie ma, więc zmiana to 0.
const TENNIS_ODDS = odds("TENNIS_MATCH_WINNER", [["sts", 1.65, 1.65], ["efortuna", 1.51, 1.51], ["betclic", 1.5, 1.5], ["betfan", 1.48, 1.48], ["lvbet", 1.45, 1.45]]);
// Columbus – Edmonton: kursy z 27.12.2026, ok. 10:50 (public.nhl_odds).
const NHL_ODDS = odds("NHL_WINNER", [["sts", 1.67, 1.6], ["efortuna", 1.64, 1.6], ["lvbet", 1.6, 1.6], ["superbet", 1.59, 1.59], ["betfan", 1.63, 1.58], ["betclic", 1.61, 1.56]]);

// Kilmarnock – Falkirk (public.football_odds) i LUNTIKI – Team Nemesis (public.cs2_odds): kursy z 27.12.2026, ok. 13:30.
const FOOTBALL_ODDS = odds("FOOTBALL_1X2", [["lvbet", 2.02, 1.85], ["superbet", 1.95, 1.83], ["sts", 1.98, 1.82], ["betfan", 1.97, 1.82], ["efortuna", 1.94, 1.79], ["betclic", 1.9, 1.75]]);
// Houston – Oklahoma City (public.nba_odds): kursy z 27.12.2026, ok. 14:35; kurs na Houston spadł od otwarcia z 1,35 na 1,09.
const HOU_ODDS = odds("NBA_WINNER", [["lvbet", 1.35, 1.09], ["efortuna", 1.33, 1.09], ["betclic", 1.28, 1.08], ["betfan", 1.32, 1.08], ["sts", 1.33, 1.07], ["superbet", 1.07, 1.06]]);
const HOU_TOTAL = odds("NBA_TOTAL_POINTS", [["superbet", 1.92, 1.92], ["sts", 1.9, 1.9], ["efortuna", 1.88, 1.88], ["betclic", 1.87, 1.87], ["betfan", 1.87, 1.87]]);
const CS2_ODDS = odds("CS2_WINNER", [["sts", 1.57, 1.5], ["superbet", 1.57, 1.5]]);
/** Klucze drużyn w meczach testowych: do statystyk. at: prawdziwy początek meczu, do predykcji modelu (data typu testowego się przesuwa). */
const MATCHES: { n: number; sport: string; home: string; away: string; at?: string }[] = [{ n: 2, sport: "nba", home: "MIN", away: "OKC" }, { n: 3, sport: "nhl", home: "CBJ", away: "EDM", at: "2026-12-27T23:00:00Z" }, { n: 10, sport: "football", home: "Kilmarnock", away: "Falkirk", at: "2026-12-30T19:45:00Z" },
  { n: 12, sport: "nba", home: "HOU", away: "OKC", at: "2026-12-27T20:30:00Z" }, { n: 13, sport: "nba", home: "HOU", away: "OKC", at: "2026-12-27T20:30:00Z" }, { n: 11, sport: "cs2", home: "139594", away: "137289" }];

// Breakpointy (27.12.2026): dawny typ ma statystyki zamrożone sprzed tej zmiany, więc na podglądzie dokładamy wynik tego samego liczenia
// z archiwum na 20.12.2026 (src/match_intelligence.py). Kolejno od 2020 i z 5 ostatnich: wykorzystane, szanse, obronione, do obrony.
const BREAKS: Record<"a" | "b", Record<string, number[]>> = {a: {all: [1324, 2887, 1498, 2591, 16, 39, 22, 34], Hard: [849, 1840, 1016, 1733, 16, 39, 22, 34], Clay: [290, 653, 291, 546, 15, 50, 19, 43], Grass: [185, 394, 191, 312, 21, 58, 20, 31]}, b: {all: [42, 90, 64, 109, 20, 40, 14, 30], Hard: [34, 70, 40, 73, 20, 40, 14, 30], Clay: [8, 20, 20, 28, 8, 20, 20, 28], Grass: [0, 0, 4, 8, 0, 0, 4, 8]}};
const breaks = (v: number[]) => Object.fromEntries((["lifetime", "last5"] as const).flatMap((s, i) => { const [won, chances, saved, faced] = v.slice(i * 4) as [number, number, number, number], pct = (x: number, y: number) => (y ? Number((x / y * 100).toFixed(1)) : null);
  return [["bp_converted_pct_" + s, pct(won, chances)], ["bp_converted_" + s, won], ["bp_chances_" + s, chances], ["bp_saved_pct_" + s, pct(saved, faced)], ["bp_saved_" + s, saved], ["bp_faced_" + s, faced]]; }));
function withBreaks(snapshot: Row): Row {
  const st = snapshot?.statistics; if (!st?.players) return snapshot;
  const side = (k: "a" | "b") => { const p = st.players[k]; if (!p?.stats) return p; const by = p.stats.by_surface;
    return { ...p, stats: { ...p.stats, ...breaks(BREAKS[k].all!), ...(by ? { by_surface: Object.fromEntries(Object.entries(by).map(([n, x]) => [n, { ...(x as Row), ...(BREAKS[k][n] ? breaks(BREAKS[k][n]!) : {}) }])) } : {}) } }; };
  return { ...snapshot, statistics: { ...st, players: { a: side("a"), b: side("b") } } };
}

/** Zakłady na zawodników: prawdziwe linie i kursy z 27.12.2026 (public.nba_player_lines), po jednym z każdego rodzaju. */
export const PREVIEW_PLAYERS: { n: number; market: string; stat: string; sel: string; line: number; label: string; home: string; away: string; books: [string, number, number][] }[] = [
  { n: 4, market: "NBA_PLAYER_POINTS", stat: "pts", sel: "james lebron|over", line: 19.5, label: "LeBron James powyżej 19,5 punktu", home: "LAL", away: "PHI", books: [["lvbet", 1.9, 1.9], ["betfan", 1.88, 1.88], ["efortuna", 1.86, 1.86], ["superbet", 1.95, 1.85], ["sts", 1.9, 1.85]] },
  { n: 5, market: "NBA_PLAYER_REB", stat: "reb", sel: "jokic nikola|over", line: 11.5, label: "Nikola Jokić powyżej 11,5 zbiórki", home: "DEN", away: "IND", books: [["superbet", 2.05, 2.05], ["betfan", 2.05, 2.05], ["efortuna", 2.03, 2.03], ["sts", 2, 2]] },
  { n: 6, market: "NBA_PLAYER_AST", stat: "ast", sel: "jokic nikola|over", line: 9.5, label: "Nikola Jokić powyżej 9,5 asysty", home: "DEN", away: "IND", books: [["superbet", 2.05, 2.05], ["sts", 2, 2], ["betfan", 1.92, 1.95], ["efortuna", 1.9, 1.93]] },
  { n: 7, market: "NBA_PLAYER_3PT", stat: "3pt", sel: "curry stephen|over", line: 4.5, label: "Stephen Curry powyżej 4,5 trójki", home: "GSW", away: "MIN", books: [["sts", 2.2, 2.2], ["superbet", 2.2, 2.2], ["lvbet", 2.12, 2.17], ["efortuna", 2.15, 2.15], ["betfan", 2.15, 2.15], ["betclic", 2.15, 2.15]] },
  { n: 8, market: "NBA_PLAYER_BLK", stat: "blk", sel: "victor wembanyama|under", line: 3.5, label: "Victor Wembanyama poniżej 3,5 bloku", home: "NYK", away: "SAS", books: [["lvbet", 1.6, 1.6], ["superbet", 1.58, 1.58], ["betclic", 1.56, 1.56], ["sts", 1.55, 1.55]] },
  { n: 9, market: "NBA_PLAYER_STL", stat: "stl", sel: "daniels dyson|under", line: 2.5, label: "Dyson Daniels poniżej 2,5 przechwytu", home: "ATL", away: "CHA", books: [["sts", 1.75, 1.85], ["lvbet", 2.07, 1.85], ["superbet", 1.78, 1.83], ["betclic", 1.76, 1.81]] },
];
/** Statystyki do podglądu; stats: tipStats na roli panelu admina. Bez nich typ jest pokazany bez statystyk. */
export async function withStats(tips: Row[], stats: (offer: { sport: string; home: string; away: string; home_key: string; away_key: string }, market: string, selection: string, line: number | null) => Promise<Row | null>,
  predict?: (offer: { sport: string; home: string; away: string; home_key: string; away_key: string; start_at: string }, market: string, line: number | null) => Promise<Row | null>): Promise<Row[]> {
  return Promise.all(tips.map(async (t) => {
    const p = PREVIEW_PLAYERS.find((x) => id(x.n) === t.id); const m = MATCHES.find((x) => id(x.n) === t.id); if (!p && !m) return t;
    const st = p ? await stats({ sport: "nba", home: "", away: "", home_key: p.home, away_key: p.away }, p.market, p.sel, p.line).catch(() => null) : await stats({ sport: m!.sport, home: t.player_a, away: t.player_b, home_key: m!.home, away_key: m!.away }, t.market_key, String(t.selection_key), t.line_value ?? null).catch(() => null);
    const model = m?.at ? await predict?.({ sport: m.sport, home: t.player_a, away: t.player_b, home_key: m.home, away_key: m.away, start_at: m.at }, t.market_key, t.line_value ?? null).catch(() => null) : null;
    return st || model ? { ...t, publication_snapshot: { ...t.publication_snapshot, ...(st ? { statistics: st } : {}), ...(model ? { model_event: model } : {}) } } : t;
  }));
}

export const PREVIEW_UNTIL = "2026-12-29T23:00:00Z";
export const previewTips = (tips: Row[], now = new Date()): Row[] => (now.toISOString() < PREVIEW_UNTIL ? allPreviews(tips, now).filter((t) => /^(tennis|nba|nhl)$/.test(t.sport)) : []);
function allPreviews(tips: Row[], now: Date): Row[] {
  const start = (h: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 3, h)).toISOString();
  const common = { status: "published", access_tier: "premium", analysis: NOTE, published_at: "2026-12-27T09:42:00.000Z", votes_up: 0, votes_down: 0, my_vote: null, voting_open: true, trending: false, like_count: 0, liked_by_me: false, preview: true };
  const old = (from: string, n: number, h: number, extra: Row) => tips.filter((t) => t.id === from).map((t) => ({ ...t, ...common, ...extra, id: id(n), scheduled_at: start(h) }));
  const nba = tips.find((t) => t.id === NBA)?.market_odds;
  return [
    ...old(TENNIS, 1, 15, { market_odds: TENNIS_ODDS }).map((t: Row) => ({ ...t, publication_snapshot: withBreaks(t.publication_snapshot) })),
    ...old(NBA, 2, 20, nba ? { market_odds: { ...nba, frozen: false } } : {}),
    ...([[3, "nhl", "NHL", "NHL_WINNER", "away", "Columbus Blue Jackets", "Edmonton Oilers", 23, NHL_ODDS], [10, "football", "Scottish Premiership", "FOOTBALL_1X2", "home", "Kilmarnock", "Falkirk", 19, FOOTBALL_ODDS], [11, "cs2", "Counter-Strike 2", "CS2_WINNER", "away", "LUNTIKI", "Team Nemesis", 13, CS2_ODDS],
      [12, "nba", "NBA", "NBA_WINNER", "home", "Houston Rockets", "Oklahoma City Thunder", 20, HOU_ODDS], [13, "nba", "NBA", "NBA_TOTAL_POINTS", "over", "Houston Rockets", "Oklahoma City Thunder", 20, HOU_TOTAL]] as const).map(([n, sport, league, market, side, a, b, h, o]): Row => ({
      ...common, id: id(n), event_id: null, match_id: null, author: null, source_model_family: "manual", source_prediction_ref: null, tip_type: "standard", sport, tournament_name: league, competition_label: null, surface: null, tournament: null, model_prediction: null,
      market_key: market, selection_key: side, line_value: side === "over" ? 219.5 : null, player_a: a, player_b: b, player_a_country: null, player_b_country: null, scheduled_at: start(h), statistics_available: true, market_odds: o,
      publication_snapshot: { odds: o.best.odds, odds_source: o.best.provider, sport, source: "preview", selection_label: side === "over" ? "Powyżej 219,5 punktu" : (side === "home" ? a : b) + " wygra", canonical_market_id: market, books: o.books }, users_choice: { active: false, top_voters_up: 0 } })),
    ...PREVIEW_PLAYERS.map((p): Row => { const o = odds(p.market, p.books); return { ...common, id: id(p.n), event_id: null, match_id: null, author: null, source_model_family: "manual", source_prediction_ref: null, tip_type: "standard", sport: "nba", tournament_name: "NBA", competition_label: null, surface: null, tournament: null, model_prediction: null,
      market_key: p.market, selection_key: p.sel, line_value: p.line, player_a: TEAM_NAMES.nba[p.home], player_b: TEAM_NAMES.nba[p.away], player_a_country: null, player_b_country: null, scheduled_at: start(22), statistics_available: true, market_odds: { ...o, line: p.line },
      publication_snapshot: { odds: o.best.odds, odds_source: o.best.provider, sport: "nba", source: "preview", selection_label: p.label, canonical_market_id: p.market, books: o.books }, users_choice: { active: false, top_voters_up: 0 } }; }),
  ];
}
