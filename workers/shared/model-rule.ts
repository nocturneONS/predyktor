// Propozycje typów z modelu: hokej, NFL, Counter-Strike i Formuła 1 (zasady przyjęte przez właściciela 29.12.2026, 21:45), Euroliga (22:57).
//   1. Model daje co najmniej 5 pp więcej niż bukmacherzy (mediana szans bez marży), a rynek ma co najmniej 3 bukmacherów.
//   2. Najlepszy kurs od 1,50 do 3,50. Od 30.12.2026, 9:44 bez limitu jednego typu na mecz: każdy zakład, który spełnia zasady.
//   3. Remis nigdy nie jest typem.
//   4. Wynik to PROPOZYCJA do poczekalni; publikuje tylko admin.
//   5. Dyscyplina proponuje dopiero po włączeniu w panelu. Przed włączeniem zakłady spełniające zasady zapisujemy tylko jako próbę (app_private.model_trials).
import type { Offer, Selection } from "../user-api/sport-tips";
import { MIN_BOOKS, median, type Evidence, type Proposal } from "./drop-rules";
import { fairProbs, MIN_DIFF_PP } from "./value-differences";

export const MODEL_SPORTS = ["euroleague", "nhl", "f1", "nfl", "cs2"] as const;
export type ModelSport = (typeof MODEL_SPORTS)[number];
export const isModelSport = (s: unknown): s is ModelSport => MODEL_SPORTS.includes(s as ModelSport);
export const MODEL_ODDS = [1.5, 3.5] as const;
export const MODEL_RULE = "Model";
/** Zwycięzca meczu z dogrywką; w Formule 1 rynki, na których model sprawdził się w egzaminie. Zwycięzcy wyścigu tu nie ma celowo. */
const WINNER: Record<string, string> = { euroleague: "EUROLEAGUE_WINNER", nhl: "NHL_WINNER", nfl: "NFL_WINNER", cs2: "CS2_WINNER" };
export const F1_PLACES: Record<string, { market: string; places: number }> = { F1_PODIUM: { market: "podium", places: 3 }, ...Object.fromEntries([2, 4, 5, 6, 8, 10].map((n) => ["F1_TOP" + n, { market: "top" + n, places: n }])) };
export const F1_DUELS: Record<string, string> = { F1_DUEL: "duel", F1_QUALI_DUEL: "quali_duel" };
/** Tylu kierowców musi mieć kurs u bukmachera, żeby dało się odjąć jego marżę na rynku miejsc. */
const F1_FIELD = 18;

/** Predykcje jednego meczu: klucz „rynek:wybór” -> szansa. */
export type ModelProbs = { model: string; p: Map<string, number> };
export type Candidate = { offer: Offer; market_key: string; selection: Selection; model: string; p_model: number; p_market: number; books: number; /** Szansa bez marży u każdego bukmachera. */ fair: Map<string, number>; /** Zdanie dla admina zamiast domyślnego. */ note?: string };
const E = 1e-9;

/** Szanse z kursów na miejsce w pierwszej n-ce: razem dają n. Potęgowo jak na rynku dwustronnym, żeby marża nie trafiała po równo na faworyta i outsidera. */
export function fairPlaces(odds: number[], places: number): number[] | null {
  if (odds.length < F1_FIELD || odds.some((o) => !(o > 1))) return null;
  const q = odds.map((o) => 1 / o), sum = q.reduce((a, b) => a + b, 0); if (sum < places * 0.95 || sum > places * 1.6) return null;
  let lo = 0.3, hi = 5; for (let i = 0; i < 60; i++) { const k = (lo + hi) / 2; if (q.reduce((a, b) => a + b ** k, 0) > places) lo = k; else hi = k; }
  return q.map((v) => v ** lo);
}

/** Wszystkie wybory meczu, dla których jest predykcja i kursy (domyślnie u co najmniej 3 bukmacherów). */
export function compare(o: Offer, probs: ModelProbs | undefined, minBooks = MIN_BOOKS): Candidate[] {
  if (!probs) return []; const out: Candidate[] = [];
  for (const m of o.markets) {
    const place = F1_PLACES[m.market_key], duel = m.market_key in F1_DUELS; if (m.market_key !== WINNER[o.sport] && !place && !duel) continue;
    if (!place && m.selections.length !== 2) continue;
    const fair = new Map<string, Map<string, number>>();
    for (const provider of new Set(m.selections.flatMap((s) => s.books.map((b) => b.provider)))) {
      const at = m.selections.flatMap((s) => { const b = s.books.find((x) => x.provider === provider); return b ? [{ s, odds: b.current }] : []; });
      const p = place ? fairPlaces(at.map((x) => x.odds), place.places) : at.length === 2 ? fairProbs(at.map((x) => x.odds)) : null;
      if (p) at.forEach((x, i) => (fair.get(x.s.selection_key) ?? fair.set(x.s.selection_key, new Map()).get(x.s.selection_key)!).set(provider, p[i]!));
    }
    for (const s of m.selections) {
      const p = probs.p.get(m.market_key + ":" + s.selection_key), k = fair.get(s.selection_key) ?? new Map<string, number>();
      if (p !== undefined && s.best && k.size >= minBooks) out.push({ offer: o, market_key: m.market_key, selection: s, model: probs.model, p_model: p, p_market: median([...k.values()]), books: k.size, fair: k });
    }
  }
  return out;
}
export const qualifies = (c: Candidate) => (c.p_model - c.p_market) * 100 >= MIN_DIFF_PP - E && c.selection.best!.odds >= MODEL_ODDS[0] - E && c.selection.best!.odds <= MODEL_ODDS[1] + E;
/** Wszystkie zakłady meczu, które spełniają zasady; największa różnica pierwsza. */
export const goodPicks = (list: Candidate[]): Candidate[] => list.filter(qualifies).sort((a, b) => b.p_model - b.p_market - (a.p_model - a.p_market));

const pct = (v: number) => (v * 100).toFixed(1).replace(".", ",") + "%";
/** Zakład na zawodnika ma jeden klucz niezależnie od linii: gdy bukmacher ją przesunie, propozycja zostaje ta sama, a odrzucona nie wraca. */
export const betKey = (c: Candidate) => [c.offer.sport, c.offer.match_key, c.market_key, c.selection.selection_key, /_PLAYER_/.test(c.market_key) ? "" : c.selection.line ?? ""].join(":");
export function modelProposal(c: Candidate): Proposal {
  const evidence: Evidence = { rule: MODEL_RULE, text: `nasz model ${pct(c.p_model)}, kursy bez marży ${pct(c.p_market)} (mediana ${c.books} bukmacherów): różnica ${((c.p_model - c.p_market) * 100).toFixed(1).replace(".", ",")} pp`, signal: null, open: null, current: null, drop_pct: null, books: [],
    note: c.note ?? (c.offer.sport === "euroleague" ? "Model nie zna kontuzji ani składu." : c.offer.sport === "nhl" ? "Model nie zna kontuzji ani bramkarza." : c.offer.sport === "nfl" ? "Model zna spodziewanego rozgrywającego, nie zna innych kontuzji." : c.offer.sport === "cs2" ? "Model nie zna zmian w składach." : "Model nie zna wyników treningów i kwalifikacji.") };
  return { bet_key: betKey(c), sport: c.offer.sport, offer: c.offer, market_key: c.market_key, selection: c.selection, rules: [MODEL_RULE], evidence: [evidence] };
}
/** Ten sam zakład z reguły spadków i z modelu to jedna propozycja z dwoma powodami. */
export function mergeProposals(a: Proposal[], b: Proposal[]): Proposal[] {
  const out = new Map(a.map((p) => [p.bet_key, p]));
  for (const p of b) { const x = out.get(p.bet_key); out.set(p.bet_key, x ? { ...x, rules: [...x.rules, ...p.rules], evidence: [...x.evidence, ...p.evidence] } : p); }
  return [...out.values()];
}
