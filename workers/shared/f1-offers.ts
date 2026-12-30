// Formuła 1: ten sam wyścig u kilku bukmacherów -> jedna oferta. Zamiast dwóch stron jest nazwa wydarzenia, a każdy kierowca lub zespół to osobny wybór.
import type { Book, Market, Offer, Selection } from "../user-api/sport-tips";
import type { DroppingOddsEvent } from "./dropping-odds";
import { DROP_MIN_BOOKS, DROP_MIN_PCT } from "./football-drops";
import type { F1Market } from "./f1";

export type F1Row = { provider: string; id: string; kind: "race" | "season"; name: string; start_at: string; prices: Array<{ market: F1Market; runner: string; price: number; open_price: number; checked_at?: string | null }> | null };
export type RaceRow = { season: number; race: string; start_at: string };
/** Nazwy wyścigów po numerach z F1DB; nowy wyścig dostaje nazwę z numeru. */
export const RACE_NAMES: Record<string, string> = { "abu-dhabi": "GP Abu Zabi", australia: "GP Australii", austria: "GP Austrii", azerbaijan: "GP Azerbejdżanu", bahrain: "GP Bahrajnu", "barcelona-catalunya": "GP Barcelony-Katalonii", belgium: "GP Belgii", canada: "GP Kanady", china: "GP Chin", "great-britain": "GP Wielkiej Brytanii",
  hungary: "GP Węgier", italy: "GP Włoch", japan: "GP Japonii", "las-vegas": "GP Las Vegas", mexico: "GP Meksyku", miami: "GP Miami", monaco: "GP Monako", netherlands: "GP Holandii", portugal: "GP Portugalii", qatar: "GP Kataru", "sao-paulo": "GP São Paulo", "saudi-arabia": "GP Arabii Saudyjskiej", singapore: "GP Singapuru", spain: "GP Hiszpanii", turkey: "GP Turcji", "united-states": "GP Stanów Zjednoczonych" };
const TEAM: Record<string, string> = { mclaren: "McLaren", "red-bull": "Red Bull", "racing-bulls": "Racing Bulls", "aston-martin": "Aston Martin" };
const title = (id: string) => TEAM[id] ?? id.split("-").filter((w) => w !== "jr").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
export const runnerName = (runner: string) => title(runner);
const DEFS: Array<{ m: F1Market; key: string; name: string; label: (r: string) => string }> = [
  { m: "winner", key: "F1_WINNER", name: "Zwycięzca wyścigu", label: (r) => r + " wygra wyścig" }, { m: "podium", key: "F1_PODIUM", name: "Miejsce na podium", label: (r) => r + " na podium" },
  ...([2, 4, 5] as const).map((n) => ({ m: ("top" + n) as F1Market, key: "F1_TOP" + n, name: "Miejsce w top " + n, label: (r: string) => r + " w top " + n })),
  { m: "top6", key: "F1_TOP6", name: "Miejsce w top 6", label: (r) => r + " w pierwszej szóstce" }, { m: "top8", key: "F1_TOP8", name: "Miejsce w top 8", label: (r) => r + " w top 8" }, { m: "top10", key: "F1_TOP10", name: "Miejsce w top 10", label: (r) => r + " w pierwszej dziesiątce" },
  { m: "pole", key: "F1_POLE", name: "Pole position", label: (r) => r + " z pole position" }, { m: "fastest_lap", key: "F1_FASTEST_LAP", name: "Najszybsze okrążenie", label: (r) => r + " z najszybszym okrążeniem" },
  { m: "car", key: "F1_CAR", name: "Zwycięski zespół", label: (r) => r + " wygra wyścig" }, { m: "duel", key: "F1_DUEL", name: "Pojedynek kierowców", label: (r) => r },
  { m: "quali_duel", key: "F1_QUALI_DUEL", name: "Pojedynek w kwalifikacjach", label: (r) => r },
  { m: "champion", key: "F1_CHAMPION", name: "Mistrz świata kierowców", label: (r) => r + " mistrzem świata" }, { m: "team_champion", key: "F1_TEAM_CHAMPION", name: "Mistrz świata konstruktorów", label: (r) => r + " mistrzem świata" },
];
const pct = (open: number, now: number) => Number(((now - open) / open * 100).toFixed(2));

export function buildF1Offers(rows: F1Row[], races: RaceRow[], detail = false): Offer[] {
  const groups = new Map<string, { rows: F1Row[]; home: string; race: string; season: string }>();
  for (const r of rows) {
    const t = Date.parse(r.start_at); let race = "championship", season = /\b(20\d\d)\b/.exec(r.name)?.[1] ?? String(new Date(t).getUTCFullYear());
    if (r.kind === "race") {
      // Wyścig poznajemy po dacie: w kalendarzu jest najwyżej jeden w tygodniu.
      const hit = races.map((x) => ({ x, gap: Math.abs(Date.parse(x.start_at) - t) })).sort((a, b) => a.gap - b.gap)[0]; if (!hit || hit.gap > 3.2 * 86400e3) continue;
      race = hit.x.race; season = String(hit.x.season);
    }
    const key = season + "|" + race, g = groups.get(key) ?? { rows: [], race, season, home: race === "championship" ? "Mistrzostwa świata " + season : RACE_NAMES[race] ?? "GP " + title(race) }; groups.set(key, g); g.rows.push(r);
  }
  return [...groups].map(([key, g]): Offer => {
    const markets: Market[] = [];
    for (const d of DEFS) {
      const picks = new Map<string, Selection>();
      for (const r of g.rows) for (const p of r.prices ?? []) {
        if (p.market !== d.m || !(p.price > 1)) continue; const [a, b] = p.runner.split(">") as [string, string?];
        const s = picks.get(p.runner) ?? { selection_key: p.runner, line: null, label: b ? `${title(a)} przed ${title(b)}` + (d.m === "quali_duel" ? " w kwalifikacjach" : "") : d.label(title(a)), best: null, books: [] as Book[] }; picks.set(p.runner, s);
        if (s.books.some((x) => x.provider === r.provider)) continue;
        s.books.push({ provider: r.provider, open: p.open_price, current: p.price, change_pct: pct(p.open_price, p.price), history: [], ...(detail ? { open_line: null, first: p.open_price, checked_at: p.checked_at ?? null } : {}) });
      }
      for (const s of picks.values()) { s.books.sort((a, b) => b.current - a.current); s.best = { provider: s.books[0]!.provider, odds: s.books[0]!.current }; }
      const all = [...picks.values()].sort((a, b) => a.best!.odds - b.best!.odds);
      if (!d.m.endsWith("duel")) { if (all.length) markets.push({ market_key: d.key, line: null, name: d.name, selections: all }); continue; }
      const pairs = new Map<string, Selection[]>(); for (const s of all) { const k = s.selection_key.split(">").sort().join(">"); pairs.set(k, [...(pairs.get(k) ?? []), s]); }
      for (const selections of pairs.values()) markets.push({ market_key: d.key, line: null, name: d.name, selections });
    }
    return { sport: "f1", match_key: key, league: "Formuła 1", home: g.home, away: "", home_key: g.race, away_key: g.season, start_at: new Date(Math.min(...g.rows.map((r) => Date.parse(r.start_at)))).toISOString(), refs: g.rows.map((r) => ({ provider: r.provider, id: r.id })), markets };
  }).filter((o) => o.markets.length).sort((a, b) => a.start_at.localeCompare(b.start_at));
}

export type F1DropEvent = DroppingOddsEvent & { sport: "f1" };
/** Spadki kursów w tym samym kształcie co pozostałe dyscypliny: co najmniej 3 bukmacherów i co najmniej 5%. */
export function buildF1Drops(offers: Offer[], now: number): F1DropEvent[] {
  return offers.flatMap((o) => {
    if (Date.parse(o.start_at) <= now) return [];
    const drops = o.markets.flatMap((m) => m.selections.flatMap((s) => {
      const books = s.books.map((b) => ({ provider: b.provider, opening_odds: b.open, current_odds: b.current, drop_pct: Number((-b.change_pct).toFixed(2)), updated_at: b.checked_at ?? new Date(now).toISOString() })).filter((b) => b.drop_pct >= DROP_MIN_PCT).sort((a, b) => b.drop_pct - a.drop_pct);
      if (books.length < DROP_MIN_BOOKS) return [];
      const others = s.books.filter((b) => !books.some((x) => x.provider === b.provider)).map((b) => ({ provider: b.provider, opening_odds: b.open, current_odds: b.current }));
      return [{ market: { kind: m.market_key.slice(3).toLowerCase(), name: m.name, canonical_market_id: m.market_key, canonical_line: null, label: s.label }, selection: s.selection_key, bookmaker_count: books.length, best_drop: books[0]!, bookmakers: books, others }];
    })).sort((x, y) => y.best_drop.drop_pct - x.best_drop.drop_pct);
    return drops.length ? [{ sport: "f1", event_id: "f1:" + o.match_key, event_start: o.start_at, event_name: o.home, home_player: o.home, away_player: "", tournament_name: "Formuła 1", tour: null, category_name: null, drops } as unknown as F1DropEvent] : [];
  });
}
