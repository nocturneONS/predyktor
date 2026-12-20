// OwlTips — Market-First Pick Selection Engine (specyfikacja właściciela 20.12.2026).
//
// Zasada: rynek jest punktem odniesienia. Model ML nie „wybiera faworytów” — szukamy błędów
// w wycenie rynku, które da się wykorzystać przy dostępnym kursie. Brak wartości = NO BET.
// Nigdy nie wymuszamy liczby typów.
//
// Silnik jest niezależny od modelu: czyta zapisane predykcje (ML v2) i katalog kursów, nic nie
// zmienia w modelu ani w pipeline. Zwraca decyzję z pełnym śladem (kursy, prawdopodobieństwa,
// EV, odchylenie, progi, kontrole, powód). Tryb SHADOW: decyzje i propozycje dla admina,
// bez automatycznej publikacji.

import { providerTimeline } from "./market-move";

export type Category = "NO_BET" | "OBSERVATION" | "MARKET_AGREEMENT" | "MARKET_DISAGREEMENT" | "VALUE_CONFIRMED" | "PREMIUM";
export type Side = "A" | "B";
export type Segment = "ATP" | "WTA" | "CHALLENGER" | "ITF";

export interface SegmentConfig { enabled: boolean; uncertainty: number }
export interface PickEngineConfig {
  version: number;
  mode: "shadow" | "live";
  model_family: string;
  min_ev: number;              // VALUE CONFIRMED: EV ≥ (0.04 = +4%)
  min_deviation_pp: number;    // odchylenie modelu od rynku w pp (3)
  min_books: number;           // źródła kursów (3)
  min_odds: number;
  max_odds: number;
  max_quote_age_hours: number;
  max_prediction_age_hours: number;
  max_feature_missing_share: number;
  outlier_pct: number;          // kurs > mediana × (1 + outlier) = odstający, nie służy do EV
  adverse_move_pp: number;      // rynek przesunął się przeciw stronie o ≥ pp w 24 h → nie VALUE
  observation_pp: number;       // ciekawa rozbieżność (OBSERVATION)
  require_conservative_ev: boolean; // VALUE wymaga także EV ostrożnego ≥ 0
  premium: { min_ev: number; min_ev_low: number; min_deviation_pp: number; min_books: number; require_stable: boolean };
  hybrid_weights: number[];     // eksperyment P_final = w·P_market + (1−w)·P_model (tylko w śladzie)
  max_hours_ahead: number;
  segments: Record<Segment, SegmentConfig>;
}

export const DEFAULT_PICK_ENGINE_CONFIG: PickEngineConfig = {
  version: 1,
  mode: "shadow",
  model_family: "ml_v2",
  min_ev: 0.04,
  min_deviation_pp: 3,
  min_books: 3,
  min_odds: 1.30,
  max_odds: 6.00,
  max_quote_age_hours: 6,
  max_prediction_age_hours: 48,
  max_feature_missing_share: 0.2,
  outlier_pct: 0.12,
  adverse_move_pp: 3,
  observation_pp: 2,
  require_conservative_ev: false,
  premium: { min_ev: 0.08, min_ev_low: 0.04, min_deviation_pp: 5, min_books: 4, require_stable: true },
  hybrid_weights: [0.7, 0.8, 0.9],
  max_hours_ahead: 72,
  segments: {
    ATP: { enabled: true, uncertainty: 0.03 },
    WTA: { enabled: true, uncertainty: 0.035 },
    CHALLENGER: { enabled: true, uncertainty: 0.04 },
    ITF: { enabled: false, uncertainty: 0.05 },
  },
};

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/** Scala zapisaną konfigurację z domyślną i odrzuca wartości spoza bezpiecznych zakresów. */
export function normalizeConfig(raw: unknown): { config: PickEngineConfig; errors: string[] } {
  const d = DEFAULT_PICK_ENGINE_CONFIG;
  const r = isObj(raw) ? raw : {};
  const errors: string[] = [];
  const pick = (key: string, min: number, max: number, def: number, src: Record<string, any> = r, path = key) => {
    if (src[key] === undefined) return def;
    const n = num(src[key]);
    if (n === null || n < min || n > max) { errors.push(`${path} must be between ${min} and ${max}`); return def; }
    return n;
  };
  const p = isObj(r.premium) ? r.premium : {};
  const segs = isObj(r.segments) ? r.segments : {};
  const segments = {} as Record<Segment, SegmentConfig>;
  for (const s of Object.keys(d.segments) as Segment[]) {
    const src = isObj(segs[s]) ? segs[s] : {};
    segments[s] = {
      enabled: typeof src.enabled === "boolean" ? src.enabled : d.segments[s].enabled,
      uncertainty: pick("uncertainty", 0, 0.2, d.segments[s].uncertainty, src, `segments.${s}.uncertainty`),
    };
  }
  const weights = Array.isArray(r.hybrid_weights) ? r.hybrid_weights.map(Number).filter((w: number) => Number.isFinite(w) && w >= 0 && w <= 1).slice(0, 5) : d.hybrid_weights;
  const config: PickEngineConfig = {
    version: Math.trunc(pick("version", 1, 1e6, d.version)),
    mode: r.mode === "live" ? "live" : "shadow",
    model_family: typeof r.model_family === "string" && /^ml_v[12]$/.test(r.model_family) ? r.model_family : d.model_family,
    min_ev: pick("min_ev", 0, 0.5, d.min_ev),
    min_deviation_pp: pick("min_deviation_pp", 0, 50, d.min_deviation_pp),
    min_books: Math.trunc(pick("min_books", 1, 10, d.min_books)),
    min_odds: pick("min_odds", 1.01, 20, d.min_odds),
    max_odds: pick("max_odds", 1.01, 50, d.max_odds),
    max_quote_age_hours: pick("max_quote_age_hours", 1, 48, d.max_quote_age_hours),
    max_prediction_age_hours: pick("max_prediction_age_hours", 1, 240, d.max_prediction_age_hours),
    max_feature_missing_share: pick("max_feature_missing_share", 0, 1, d.max_feature_missing_share),
    outlier_pct: pick("outlier_pct", 0.01, 1, d.outlier_pct),
    adverse_move_pp: pick("adverse_move_pp", 0, 50, d.adverse_move_pp),
    observation_pp: pick("observation_pp", 0, 50, d.observation_pp),
    require_conservative_ev: typeof r.require_conservative_ev === "boolean" ? r.require_conservative_ev : d.require_conservative_ev,
    premium: {
      min_ev: pick("min_ev", 0, 0.5, d.premium.min_ev, p, "premium.min_ev"),
      min_ev_low: pick("min_ev_low", -0.5, 0.5, d.premium.min_ev_low, p, "premium.min_ev_low"),
      min_deviation_pp: pick("min_deviation_pp", 0, 50, d.premium.min_deviation_pp, p, "premium.min_deviation_pp"),
      min_books: Math.trunc(pick("min_books", 1, 10, d.premium.min_books, p, "premium.min_books")),
      require_stable: typeof p.require_stable === "boolean" ? p.require_stable : d.premium.require_stable,
    },
    hybrid_weights: weights.length ? weights : d.hybrid_weights,
    max_hours_ahead: pick("max_hours_ahead", 1, 336, d.max_hours_ahead),
    segments,
  };
  if (config.min_odds >= config.max_odds) errors.push("min_odds must be below max_odds");
  return { config, errors };
}

export interface ModelInput {
  prediction_id: string;
  family: string;
  segment: string | null;
  probability_a: number;
  predicted_at: string | null;
  odds_are_verified_prematch?: boolean | null;
  feature_snapshot?: unknown;
}

export interface PreviousDecision { category: Category; side: Side | null }

export interface Check { id: string; ok: boolean; blocking: boolean; detail: string }

export interface BookQuote { provider: string; odds_a: number; odds_b: number; p_a: number; updated_at: string; outlier_a: boolean; outlier_b: boolean }

export interface SideEval {
  side: Side;
  p_model: number;
  p_market: number;
  p_low: number;
  deviation_pp: number;
  best_odds: number | null;
  best_provider: string | null;
  p_break_even: number | null;
  ev: number | null;
  ev_low: number | null;
  market_median_odds: number;
  move_24h_pp: number | null;
  hybrid: Record<string, number>;
}

export interface PickDecision {
  event_id: string;
  category: Category;
  side: Side | null;
  selection_key: "player_a" | "player_b" | null;
  market_key: "TENNIS_MATCH_WINNER";
  segment: string | null;
  model: { prediction_id: string | null; family: string | null; p_a: number | null; predicted_at: string | null };
  market: { p_a: number | null; books: number; favorite: Side | null; quotes: BookQuote[] };
  model_favorite: Side | null;
  agreement: boolean | null;
  sides: SideEval[];
  chosen: SideEval | null;
  min_odds_profitable: number | null; // 1 / p_model: poniżej tego kursu propozycja wygasa
  checks: Check[];
  reasons: string[];
  config_version: number;
  mode: "shadow" | "live";
  decided_at: string;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const ts = (v: unknown) => { const n = Date.parse(String(v ?? "")); return Number.isFinite(n) ? n : NaN; };
const r4 = (n: number) => Number(n.toFixed(4));
const r2 = (n: number) => Number(n.toFixed(2));

/** Udział brakujących wartości w zapisanym wektorze cech predykcji. */
export function featureMissingShare(snapshot: unknown): number | null {
  if (!isObj(snapshot)) return null;
  const values = Object.values(isObj(snapshot.features) ? snapshot.features : snapshot);
  if (!values.length) return null;
  const missing = values.filter((v) => v === null || v === undefined || (typeof v === "number" && !Number.isFinite(v))).length;
  return missing / values.length;
}

export function segmentOf(model: ModelInput | null, event: Record<string, any>): Segment | null {
  const raw = String(model?.segment ?? event.tour ?? event.category_name ?? "").toUpperCase();
  if (raw.includes("CHALLENGER")) return "CHALLENGER";
  if (raw.includes("ITF")) return "ITF";
  if (raw.includes("WTA")) return "WTA";
  if (raw.includes("ATP")) return "ATP";
  return null;
}

function matchWinnerQuotes(event: Record<string, any>, nowMs: number, maxAgeMs: number) {
  const quotes: Array<{ provider: string; a: Record<string, any>; b: Record<string, any>; odds_a: number; odds_b: number; updated: number }> = [];
  for (const [provider, bm] of Object.entries(event.bookmakers ?? {}) as Array<[string, any]>) {
    const m = (bm?.markets ?? []).find((x: any) => x?.canonical_market_id === "TENNIS_MATCH_WINNER" && x.canonical_line == null);
    if (!m) continue;
    const a = (m.outcomes ?? []).find((o: any) => o?.canonical_selection === "PARTICIPANT_A");
    const b = (m.outcomes ?? []).find((o: any) => o?.canonical_selection === "PARTICIPANT_B");
    const oa = num(a?.odds), ob = num(b?.odds);
    const updated = Math.min(ts(a?.updated_at), ts(b?.updated_at));
    if (!a || !b || oa === null || ob === null || oa <= 1 || ob <= 1 || !Number.isFinite(updated)) continue;
    if (nowMs - updated > maxAgeMs) continue;
    quotes.push({ provider, a, b, odds_a: oa, odds_b: ob, updated });
  }
  return quotes;
}

export function evaluateEvent(
  event: Record<string, any>,
  model: ModelInput | null,
  config: PickEngineConfig,
  previous: PreviousDecision | null = null,
  now = new Date(),
  context: { identityIssue?: string | null; newsCount?: number } = {},
): PickDecision {
  const nowMs = now.getTime();
  const checks: Check[] = [];
  const reasons: string[] = [];
  const add = (id: string, ok: boolean, blocking: boolean, detail: string) => { checks.push({ id, ok, blocking, detail }); };
  const segment = segmentOf(model, event);
  const start = ts(event.event_start);

  add("event_scheduled", Number.isFinite(start) && start > nowMs && String(event.status ?? "scheduled").toLowerCase() === "scheduled", true,
    Number.isFinite(start) ? `start ${new Date(start).toISOString()}` : "brak godziny startu");
  add("event_window", Number.isFinite(start) && start - nowMs <= config.max_hours_ahead * 3600e3, true, `do ${config.max_hours_ahead} h przed meczem`);
  add("identity", !context.identityIssue, true, context.identityIssue ? `identyfikacja: ${context.identityIssue}` : "mecz i zawodnicy zidentyfikowani");
  const segCfg = segment ? config.segments[segment] : null;
  add("segment_enabled", !!segCfg?.enabled, true, segment ? `${segment}${segCfg?.enabled ? "" : " — wyłączony (brak kalibracji)"}` : "nieznany segment");

  // Rynek
  const raw = matchWinnerQuotes(event, nowMs, config.max_quote_age_hours * 3600e3);
  const devig = raw.map((q) => { const ra = 1 / q.odds_a, rb = 1 / q.odds_b; return ra / (ra + rb); });
  const medA = raw.length ? median(raw.map((q) => q.odds_a)) : 0;
  const medB = raw.length ? median(raw.map((q) => q.odds_b)) : 0;
  const quotes: BookQuote[] = raw.map((q, i) => ({
    provider: q.provider, odds_a: q.odds_a, odds_b: q.odds_b, p_a: r4(devig[i]), updated_at: new Date(q.updated).toISOString(),
    outlier_a: q.odds_a > medA * (1 + config.outlier_pct), outlier_b: q.odds_b > medB * (1 + config.outlier_pct),
  }));
  const pMarketA = raw.length ? median(devig) : null;
  add("books", raw.length >= config.min_books, true, `${raw.length} bukmacherów z aktualnym kursem (min. ${config.min_books}, kursy do ${config.max_quote_age_hours} h)`);

  // Model
  const pA = model ? num(model.probability_a) : null;
  add("model_prediction", pA !== null && pA > 0 && pA < 1, true, model ? `${model.family} ${model.prediction_id}` : "brak predykcji modelu");
  const predAge = model?.predicted_at ? nowMs - ts(model.predicted_at) : NaN;
  add("prediction_fresh", Number.isFinite(predAge) && predAge <= config.max_prediction_age_hours * 3600e3, true,
    Number.isFinite(predAge) ? `predykcja sprzed ${(predAge / 3600e3).toFixed(1)} h (max ${config.max_prediction_age_hours} h)` : "brak czasu predykcji");
  const missing = featureMissingShare(model?.feature_snapshot);
  add("data_quality", missing === null || missing <= config.max_feature_missing_share, true,
    missing === null ? "brak zapisanego wektora cech — bez oceny" : `brakujące cechy ${(missing * 100).toFixed(0)}% (max ${(config.max_feature_missing_share * 100).toFixed(0)}%)`);
  if (model?.odds_are_verified_prematch === false) add("prematch_odds", false, false, "kursy predykcji nie są zweryfikowane jako przedmeczowe");
  if (context.newsCount) add("news", false, false, `${context.newsCount} informacji prasowych o meczu — sprawdź kontuzje i wycofania`);

  const base = {
    event_id: String(event.event_id), market_key: "TENNIS_MATCH_WINNER" as const, segment,
    model: { prediction_id: model?.prediction_id ?? null, family: model?.family ?? null, p_a: pA, predicted_at: model?.predicted_at ?? null },
    market: { p_a: pMarketA === null ? null : r4(pMarketA), books: raw.length, favorite: pMarketA === null ? null : (pMarketA >= 0.5 ? "A" : "B") as Side, quotes },
    config_version: config.version, mode: config.mode, decided_at: now.toISOString(),
  };
  const modelFav: Side | null = pA === null ? null : pA >= 0.5 ? "A" : "B";
  const blockingFail = checks.filter((c) => c.blocking && !c.ok);
  if (blockingFail.length || pA === null || pMarketA === null) {
    return { ...base, category: "NO_BET", side: null, selection_key: null, model_favorite: modelFav, agreement: null, sides: [], chosen: null,
      min_odds_profitable: null, checks, reasons: ["Niespełnione warunki jakości: " + blockingFail.map((c) => c.detail).join("; ")] };
  }

  // Ruch rynku 24 h (konsensus bez marży), żeby nie wchodzić w rynek przesuwający się przeciw nam.
  const shift24A = (() => {
    const shifts: number[] = [];
    for (const q of raw) {
      const tl = providerTimeline(q.a, q.b);
      if (tl.length < 2) continue;
      const cut = nowMs - 24 * 3600e3;
      let ref = tl[0];
      for (const p of tl) { if (p.at <= cut) ref = p; else break; }
      shifts.push(tl[tl.length - 1].pA - ref.pA);
    }
    return shifts.length ? median(shifts) : null;
  })();

  const sides: SideEval[] = (["A", "B"] as Side[]).map((side) => {
    const pm = side === "A" ? pA : 1 - pA;
    const pk = side === "A" ? pMarketA : 1 - pMarketA;
    const unc = segCfg!.uncertainty;
    const pLow = Math.max(0.001, pm - unc);
    // Najlepszy rzeczywisty kurs w zakresie, bez kursów odstających od mediany.
    const usable = quotes.filter((q) => !(side === "A" ? q.outlier_a : q.outlier_b))
      .map((q) => ({ provider: q.provider, odds: side === "A" ? q.odds_a : q.odds_b }))
      .filter((q) => q.odds >= config.min_odds && q.odds <= config.max_odds)
      .sort((x, y) => y.odds - x.odds);
    const best = usable[0] ?? null;
    const hybrid: Record<string, number> = {};
    for (const w of config.hybrid_weights) hybrid[`w${Math.round(w * 100)}`] = r4(w * pk + (1 - w) * pm);
    return {
      side, p_model: r4(pm), p_market: r4(pk), p_low: r4(pLow), deviation_pp: r2((pm - pk) * 100),
      best_odds: best?.odds ?? null, best_provider: best?.provider ?? null,
      p_break_even: best ? r4(1 / best.odds) : null,
      ev: best ? r4(pm * best.odds - 1) : null,
      ev_low: best ? r4(pLow * best.odds - 1) : null,
      market_median_odds: r2(side === "A" ? medA : medB),
      move_24h_pp: shift24A === null ? null : r2((side === "A" ? shift24A : -shift24A) * 100),
      hybrid,
    };
  });

  const chosen = [...sides].sort((x, y) => (y.ev ?? -9) - (x.ev ?? -9))[0];
  const agreement = modelFav === base.market.favorite;
  const out = (category: Category, why: string[], pickSide = true): PickDecision => ({
    ...base, category, side: pickSide ? chosen.side : null, selection_key: pickSide ? (chosen.side === "A" ? "player_a" : "player_b") : null,
    model_favorite: modelFav, agreement, sides, chosen, min_odds_profitable: r2(1 / chosen.p_model), checks, reasons: why,
  });

  const ev = chosen.ev ?? -1, evLow = chosen.ev_low ?? -1, dev = chosen.deviation_pp;
  const adverse = chosen.move_24h_pp !== null && chosen.move_24h_pp <= -config.adverse_move_pp;
  add("market_move", !adverse, false, chosen.move_24h_pp === null ? "brak historii ruchu" : `rynek ${chosen.move_24h_pp >= 0 ? "+" : ""}${chosen.move_24h_pp} pp w 24 h dla tej strony`);
  const valueOk = chosen.best_odds !== null && ev >= config.min_ev && dev >= config.min_deviation_pp
    && (!config.require_conservative_ev || evLow >= 0) && !adverse;

  if (valueOk) {
    const p = config.premium;
    const stable = !p.require_stable || (previous && (previous.category === "VALUE_CONFIRMED" || previous.category === "PREMIUM") && previous.side === chosen.side);
    const why = [`EV ${(ev * 100).toFixed(1)}% przy kursie ${chosen.best_odds} (${chosen.best_provider}) ≥ ${(config.min_ev * 100).toFixed(0)}%`,
      `model ${(chosen.p_model * 100).toFixed(1)}% vs rynek ${(chosen.p_market * 100).toFixed(1)}% (+${dev} pp ≥ ${config.min_deviation_pp} pp)`,
      `EV ostrożne ${(evLow * 100).toFixed(1)}% (niepewność ±${(segCfg!.uncertainty * 100).toFixed(1)} pp)`,
      `${raw.length} bukmacherów`];
    if (ev >= p.min_ev && evLow >= p.min_ev_low && dev >= p.min_deviation_pp && raw.length >= p.min_books && stable) {
      return out("PREMIUM", [...why, "spełnione progi PREMIUM i ten sam wynik w poprzedniej partii kursów"]);
    }
    return out("VALUE_CONFIRMED", why);
  }
  if (adverse && ev >= config.min_ev && dev >= config.min_deviation_pp) reasons.push(`rynek przesuwa się przeciw tej stronie (${chosen.move_24h_pp} pp w 24 h)`);
  if (chosen.best_odds === null) reasons.push(`brak kursu w zakresie ${config.min_odds}–${config.max_odds}`);
  else {
    if (ev < config.min_ev) reasons.push(`EV ${(ev * 100).toFixed(1)}% < ${(config.min_ev * 100).toFixed(0)}%`);
    if (dev < config.min_deviation_pp) reasons.push(`odchylenie ${dev} pp < ${config.min_deviation_pp} pp`);
    if (config.require_conservative_ev && evLow < 0) reasons.push(`EV ostrożne ${(evLow * 100).toFixed(1)}% < 0`);
  }
  if (!agreement) return out("MARKET_DISAGREEMENT", [`model wskazuje innego faworyta niż rynek`, ...reasons]);
  if (dev >= config.observation_pp || ev > 0) return out("OBSERVATION", [`rozbieżność ${dev} pp, EV ${(ev * 100).toFixed(1)}% — za mało na typ`, ...reasons]);
  return out("MARKET_AGREEMENT", ["model potwierdza kierunek rynku, brak opłacalnego zakładu", ...reasons], false);
}

export const PUBLISHABLE: Category[] = ["VALUE_CONFIRMED", "PREMIUM"];
