// Zakłady na zawodników z naszego modelu (właściciel, 30.12.2026, 9:44). Na razie NFL: nfl/players.py daje szansę powyżej dowolnej linii (public.player_predictions).
// Bukmacherzy wystawiają różne linie (85,5 i 87,5), więc szansę każdego sprowadzamy do wspólnej linii kształtem rozkładu z modelu. Zasady jak w całym silniku: 5 pp, 3 bukmacherów, kurs 1,50–3,50.
import { HOME_COUNTRY } from "../shared/bookmakers";
import { median } from "../shared/drop-rules";
import { MODEL_ODDS, type Candidate } from "../shared/model-rule";
import { fairProbs } from "../shared/value-differences";
import { playerLabel, playerMarketKey, type LinesRow } from "./player-markets";
import type { Book, Offer } from "./sport-tips";

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;
export const PLAYER_SPORTS = ["nfl"] as const;
export type PlayerSport = (typeof PLAYER_SPORTS)[number];
export const isPlayerSport = (s: string): s is PlayerSport => (PLAYER_SPORTS as readonly string[]).includes(s);
export type PlayerPrediction = { model: string; home: string; away: string; start_at: string; player: string; stat: string; name: string; team: string; mean: number; x0: number; step: number; over_p: number[] };

/** Szansa na wynik powyżej linii; poza siatką null, bo tam model nic nie wie. */
export function overAt(p: Pick<PlayerPrediction, "x0" | "step" | "over_p">, line: number): number | null {
  const i = (line - p.x0) / p.step, a = Math.floor(i + 1e-9); if (i < -1e-9 || a >= p.over_p.length) return null;
  const x = p.over_p[a]!, y = p.over_p[a + 1]; return y === undefined ? (Math.abs(i - a) < 1e-6 ? x : null) : x + (y - x) * Math.max(0, i - a);
}
const logit = (v: number) => Math.log(v / (1 - v)), expit = (v: number) => 1 / (1 + Math.exp(-v)), safe = (v: number) => Math.min(0.995, Math.max(0.005, v));

/** Najlepszy zakład każdego zawodnika w każdej statystyce i po każdej stronie. */
export function comparePlayers(o: Offer, rows: LinesRow[], preds: PlayerPrediction[], minBooks = 3): Candidate[] {
  const mine = rows.filter((r) => o.refs.some((f) => f.provider === r.provider && f.id === r.id)), out: Candidate[] = [];
  for (const p of preds) {
    const id = p.player + "|" + p.stat, quotes = mine.flatMap((r) => {
      const c = r.current[id], fair = c?.[1] && c[2] ? fairProbs([c[1], c[2]]) : null, here = c ? overAt(p, c[0]) : null;
      return c && fair && here !== null ? [{ provider: r.provider, line: c[0], odds: [c[1]!, c[2]!] as const, open: r.open[id], shift: logit(safe(fair[0]!)) - logit(safe(here)) }] : [];
    });
    if (quotes.length < minBooks) continue;
    const lines = quotes.map((q) => q.line), range = Math.min(...lines) === Math.max(...lines) ? "" : ` Linie bukmacherów: ${String(Math.min(...lines)).replace(".", ",")}–${String(Math.max(...lines)).replace(".", ",")}.`;
    for (const [i, side] of [[0, "over"], [1, "under"]] as const) {
      const at = quotes.map((q) => { const over = overAt(p, q.line)!, model = i ? 1 - over : over; return { q, model, odds: q.odds[i]!, ev: model * q.odds[i]! }; });
      const best = at.filter((x) => x.odds >= MODEL_ODDS[0] && x.odds <= MODEL_ODDS[1]).sort((a, b) => b.ev - a.ev)[0]; if (!best) continue;
      const base = logit(safe(overAt(p, best.q.line)!)), fair = new Map(quotes.map((q) => { const v = expit(base + q.shift); return [q.provider, i ? 1 - v : v] as const; }));
      const books = quotes.filter((q) => q.line === best.q.line).map((q): Book => { const now = q.odds[i]!, was = q.open?.[0] === q.line ? q.open[i + 1] : null, open = was && was > 1 ? was : now; return { provider: q.provider, open, current: now, change_pct: Number(((now - open) / open * 100).toFixed(2)), history: [] }; }).sort((a, b) => b.current - a.current);
      out.push({ offer: o, market_key: playerMarketKey(p.stat, o.sport), selection: { selection_key: p.player + "|" + side, line: best.q.line, label: playerLabel(p.name, p.stat, side, best.q.line), best: { provider: books[0]!.provider, odds: books[0]!.current }, books },
        model: p.model, p_model: best.model, p_market: median([...fair.values()]), books: quotes.length, fair, note: `Model przewiduje średnio ${p.mean.toFixed(1).replace(".", ",")}.${range} Nie zna zmian roli ani kontuzji z ostatniej chwili; gdy zawodnik nie zagra, zakład jest zwykle zwracany.` });
    }
  }
  return out;
}

export async function playerCandidates(sql: Sql, sport: PlayerSport, offers: Offer[]): Promise<Candidate[]> {
  if (!offers.length) return [];
  const [rows, preds] = await Promise.all([
    sql`SELECT p.provider, p.provider_match_id AS id, p.open, p.current, p.checked_at FROM public.nfl_player_lines p JOIN public.nfl_matches m USING (provider, provider_match_id) WHERE m.start_at > now() AND p.checked_at > now() - interval '8 hours' AND m.provider IN (SELECT provider FROM public.bookmakers WHERE country = ${HOME_COUNTRY} AND active)`,
    sql`SELECT model, home, away, start_at, player, stat, name, team, mean::float8 AS mean, x0::float8 AS x0, step::float8 AS step, over_p::float8[] AS over_p FROM public.player_predictions WHERE sport = ${sport} AND start_at > now() - interval '1 hour' AND predicted_at > now() - interval '48 hours'`]);
  return offers.flatMap((o) => comparePlayers(o, rows as LinesRow[], (preds as PlayerPrediction[]).filter((p) => p.home === o.home_key && p.away === o.away_key && Math.abs(Date.parse(p.start_at) - Date.parse(o.start_at)) < 12 * 3600e3)));
}
