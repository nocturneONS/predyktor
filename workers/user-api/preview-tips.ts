// TYMCZASOWE (właściciel, 27.12.2026, 10:42): po jednym typie testowym z tenisa, koszykówki i hokeja, żeby dopracować zawartość typów w etapie 7.
// Nie ma ich w bazie: dokleja je GET /tips tylko adminowi. Dlatego nie wchodzą do statystyk, rankingu, historii, Telegrama, social media ani artykułów,
// a opublikowanego typu nie dałoby się potem usunąć. Żeby je skasować: usuń ten plik, jego test i jedną linię w index.ts.
type Row = Record<string, any>;
/** Dawne typy właściciela: mecz, statystyki i kursy są prawdziwe, zmieniona jest tylko data. */
const TENNIS = "fb9ba9f0-e80c-4214-ab74-6d3d7af92d38", NBA = "539a9b2d-4273-4b14-9899-9154290a1d51";
const NOTE = "Typ testowy. Widzi go tylko administrator, a wynik nie liczy się do statystyk. W tym miejscu będzie analiza.";
const id = (n: number) => "00000000-0000-4000-8000-00000000000" + n;
const odds = (market: string, list: [string, number, number][]) => {
  const books = list.map(([provider, open, current]) => ({ provider, open, current, change_pct: Number(((current - open) / open * 100).toFixed(2)), history: [] })).sort((a, b) => b.current - a.current);
  return { market, line: null, side: "A", books, best: { provider: books[0]!.provider, odds: books[0]!.current }, frozen: false, massive_alert: { active: false, dropped: 0, books: books.length, min_books: 3, min_pct: 5 } };
};
// Alexandrova – Garland: kursy z 20.12.2026, 08:47 (public.ml_v2_predictions.odds_snapshot). Kursów otwarcia tam nie ma, więc zmiana to 0.
const TENNIS_ODDS = odds("TENNIS_MATCH_WINNER", [["sts", 1.65, 1.65], ["efortuna", 1.51, 1.51], ["betclic", 1.5, 1.5], ["betfan", 1.48, 1.48], ["lvbet", 1.45, 1.45]]);
// Columbus – Edmonton: kursy z 27.12.2026, ok. 10:50 (public.nhl_odds).
const NHL_ODDS = odds("NHL_WINNER", [["sts", 1.67, 1.6], ["efortuna", 1.64, 1.6], ["lvbet", 1.6, 1.6], ["superbet", 1.59, 1.59], ["betfan", 1.63, 1.58], ["betclic", 1.61, 1.56]]);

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

export function previewTips(tips: Row[], now = new Date()): Row[] {
  const start = (h: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 3, h)).toISOString();
  const common = { status: "published", access_tier: "premium", analysis: NOTE, published_at: "2026-12-27T09:42:00.000Z", votes_up: 0, votes_down: 0, my_vote: null, voting_open: true, trending: false, like_count: 0, liked_by_me: false, preview: true };
  const old = (from: string, n: number, h: number, extra: Row) => tips.filter((t) => t.id === from).map((t) => ({ ...t, ...common, ...extra, id: id(n), scheduled_at: start(h) }));
  const nba = tips.find((t) => t.id === NBA)?.market_odds;
  return [
    ...old(TENNIS, 1, 15, { market_odds: TENNIS_ODDS }).map((t: Row) => ({ ...t, publication_snapshot: withBreaks(t.publication_snapshot) })),
    ...old(NBA, 2, 20, nba ? { market_odds: { ...nba, frozen: false } } : {}),
    { ...common, id: id(3), event_id: null, match_id: null, author: null, source_model_family: "manual", source_prediction_ref: null, tip_type: "standard", sport: "nhl", tournament_name: "NHL", competition_label: null, surface: null, tournament: null, model_prediction: null,
      market_key: "NHL_WINNER", selection_key: "away", line_value: null, player_a: "Columbus Blue Jackets", player_b: "Edmonton Oilers", player_a_country: null, player_b_country: null, scheduled_at: start(23), statistics_available: true, market_odds: NHL_ODDS,
      publication_snapshot: { odds: 1.6, odds_source: "sts", sport: "nhl", source: "preview", selection_label: "Edmonton Oilers wygra", canonical_market_id: "NHL_WINNER", books: NHL_ODDS.books },
      users_choice: { active: false, top_voters_up: 0 } },
  ];
}
