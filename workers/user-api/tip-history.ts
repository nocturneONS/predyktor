// Owltips OT-13: public history of settled/withdrawn tips and its summary.
// Methodology (docs/owltips/02, pkt 7):
// - hit rate = won / (won + lost); voids are counted and shown, never hidden;
// - profit at a flat 1-unit stake on the publication odds: won = odds - 1,
//   lost = -1, void = 0; yield = profit / (won + lost);
// - withdrawn tips are listed in the history but do not enter the rates.

const DAY_MS = 24 * 60 * 60 * 1000;
const EARLIEST = "2026-01-01T00:00:00.000Z";

export function parseHistoryRange(url: URL, now = new Date()): { from: string; to: string } | null {
  const fromRaw = url.searchParams.get("from");
  const toRaw = url.searchParams.get("to");
  const from = fromRaw ? Date.parse(fromRaw) : Date.parse(EARLIEST);
  const to = toRaw ? Date.parse(toRaw) : now.getTime() + DAY_MS;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return null;
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

export interface HistoryRow {
  result: string | null;
  status: string;
  publication_odds: number | string | null;
}

export function summariseTipHistory(rows: HistoryRow[]) {
  let won = 0, lost = 0, voided = 0, withdrawn = 0, profit = 0, missingOdds = 0;
  for (const row of rows) {
    if (row.status === "withdrawn") { withdrawn += 1; continue; }
    const odds = Number(row.publication_odds);
    if (row.result === "won") {
      won += 1;
      if (Number.isFinite(odds) && odds > 1) profit += odds - 1; else missingOdds += 1;
    } else if (row.result === "lost") {
      lost += 1;
      profit -= 1;
    } else if (row.result === "void") {
      voided += 1;
    }
  }
  const decided = won + lost;
  const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;
  return {
    methodology: "hit_rate = won/(won+lost); profit at 1 unit flat stake on publication odds; yield = profit/(won+lost); void and withdrawn shown separately",
    counts: { total: rows.length, settled: won + lost + voided, won, lost, void: voided, withdrawn },
    hit_rate: decided ? round(won / decided) : null,
    profit_units: round(profit, 2),
    yield: decided ? round(profit / decided) : null,
    won_without_odds: missingOdds,
  };
}

// Sekcja „Statystyki” (25.12.2026): publiczna, same zbiorcze liczby z rozliczonych typów. Bez listy typów, bez trwających typów i bez analiz.
export interface StatsRow extends HistoryRow { sport: string | null; market: string | null; at: string | Date }
export function marketKind(market: unknown): "winner" | "handicap" | "total" | "btts" | "score" | "other" {
  const m = String(market ?? "").toUpperCase();
  if (/SCORE/.test(m)) return "score";
  if (/WINNER.*TOTAL|WINNER.*AND/.test(m)) return "other";
  if (/BTTS/.test(m)) return "btts";
  if (/HANDICAP|SPREAD/.test(m)) return "handicap";
  if (/WINNER|REGULATION|MONEYLINE/.test(m)) return "winner";
  return /TOTAL|GOALS|GAMES|SETS|POINTS/.test(m) ? "total" : "other";
}
const ODDS_BANDS: Array<[number, string]> = [[1.5, "-1.50"], [1.8, "1.51-1.80"], [2.2, "1.81-2.20"], [3, "2.21-3.00"], [Infinity, "3.01-"]];
const warsaw = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" });
export function tipStatistics(rows: StatsRow[], now = new Date()) {
  const settled = rows.filter((r) => r.status !== "withdrawn" && ["won", "lost", "void"].includes(String(r.result))).sort((a, b) => +new Date(a.at) - +new Date(b.at));
  const line = (key: string, list: HistoryRow[]) => { const s = summariseTipHistory(list), odds = list.map((r) => Number(r.publication_odds)).filter((o) => o > 1);
    return { key, won: s.counts.won, lost: s.counts.lost, void: s.counts.void, hit_rate: s.hit_rate, profit_units: s.profit_units, yield: s.yield, average_odds: odds.length ? Math.round(odds.reduce((a, b) => a + b, 0) / odds.length * 100) / 100 : null }; };
  const group = (of: (r: StatsRow) => string | null) => { const m = new Map<string, StatsRow[]>(); for (const r of settled) { const k = of(r); if (k) m.set(k, [...(m.get(k) ?? []), r]); } return [...m].map(([k, l]) => line(k, l)); };
  const bySize = (a: { won: number; lost: number; void: number }, b: { won: number; lost: number; void: number }) => b.won + b.lost + b.void - a.won - a.lost - a.void;
  const days = new Map<string, { units: number; hit_rate: number | null }>(); let units = 0, won = 0, lost = 0;
  // Skuteczność narastająco: trafione z wszystkich rozstrzygniętych od pierwszego typu do danego dnia.
  for (const r of settled) { units += summariseTipHistory([r]).profit_units; won += Number(r.result === "won"); lost += Number(r.result === "lost"); days.set(warsaw.format(new Date(r.at)), { units: Math.round(units * 100) / 100, hit_rate: won + lost ? Math.round(won / (won + lost) * 10000) / 10000 : null }); }
  return { generated_at: now.toISOString(), first: settled.length ? warsaw.format(new Date(settled[0]!.at)) : null, withdrawn: rows.filter((r) => r.status === "withdrawn").length, total: line("all", settled),
    form: settled.slice(-10).map((r) => r.result), series: [...days].map(([day, total]) => ({ day, ...total })),
    sports: group((r) => r.sport ?? "tennis").sort(bySize), markets: group((r) => marketKind(r.market)).sort(bySize),
    odds: group((r) => { const o = Number(r.publication_odds); return o > 1 ? ODDS_BANDS.find(([max]) => o <= max)![1] : null; }).sort((a, b) => ODDS_BANDS.findIndex((x) => x[1] === a.key) - ODDS_BANDS.findIndex((x) => x[1] === b.key)),
    months: group((r) => warsaw.format(new Date(r.at)).slice(0, 7)).sort((a, b) => a.key < b.key ? 1 : -1) };
}

export interface TipOfDayRow { id: string; scheduled_at: string | Date; up: number; down: number; result: string | null }
/** Typ dnia (właściciel, 28.12.2026): najwięcej kciuków w górę po odjęciu kciuków w dół. Remis: więcej głosów w górę, potem wcześniejszy mecz. */
export function tipOfTheDay(rows: TipOfDayRow[]): TipOfDayRow | null {
  return [...rows].sort((a, b) => (b.up - b.down) - (a.up - a.down) || b.up - a.up || +new Date(a.scheduled_at) - +new Date(b.scheduled_at) || (a.id < b.id ? -1 : 1))[0] ?? null;
}

export interface VoteRow { sport?: string | null; vote: string; start_at: string | Date | null; result: string | null }
/** Moja skuteczność: trafiony kciuk to w górę przy wygranym zakładzie albo w dół przy przegranym. Dzień liczy się od startu meczu, w strefie czytelnika.
 *  days: dzień → [trafione, nietrafione], do wykresu; sports: to samo osobno dla każdego sportu. waiting: mecz przed nami albo świeżo po (do 4 dni);
 *  unsettled: zwroty, typy wycofane i zakłady, których nie umiemy rozliczyć. */
type Days = Record<string, [number, number]>;
export function voteStats(rows: VoteRow[], tz: string, now = new Date()) {
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const out = { votes: 0, hits: 0, waiting: 0, unsettled: 0, days: {} as Days, sports: {} as Record<string, Days> };
  for (const r of rows) {
    const start = r.start_at ? new Date(r.start_at) : null;
    if (r.result === "won" || r.result === "lost") {
      const hit = (r.vote === "up") === (r.result === "won"); out.votes += 1; out.hits += Number(hit);
      if (start) for (const days of r.sport ? [out.days, out.sports[r.sport] ??= {}] : [out.days]) (days[day.format(start)] ??= [0, 0])[hit ? 0 : 1] += 1;
    } else if (!r.result && start && +start > +now - 4 * DAY_MS) out.waiting += 1; else out.unsettled += 1;
  }
  return out;
}
