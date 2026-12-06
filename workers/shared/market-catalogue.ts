export type MarketOutcomeLike = {
  name?: unknown;
  outcome_name?: unknown;
  outcomeName?: unknown;
  longName?: unknown;
  odds?: unknown;
  price?: unknown;
  outcomeOdds?: unknown;
};

export type MarketLike = {
  name?: unknown;
  market_name?: unknown;
  label?: unknown;
  marketTypeName?: unknown;
  market_type_name?: unknown;
  kind?: unknown;
  market_kind?: unknown;
  specifiers?: unknown;
  line?: unknown;
  total?: unknown;
  argument?: unknown;
  special_bet_value?: unknown;
  outcomes?: MarketOutcomeLike[];
};

export type ApprovedMarketKind = "match_winner" | "total_sets" | "correct_score" | "total_games";

export const DEFAULT_MIN_TOTAL_GAMES_ODDS = 1.5;
export const DEFAULT_MAX_TOTAL_GAMES_ODDS = 2.5;

export type MarketCatalogueOptions = {
  minTotalGamesOdds?: number;
  maxTotalGamesOdds?: number;
};

export type MarketCatalogueOptionsEnv = {
  TOTAL_GAMES_MIN_ODDS?: unknown;
  TOTAL_GAMES_MAX_ODDS?: unknown;
};

/** Read runtime thresholds from Worker environment bindings; omitted values use the documented defaults. */
export function marketCatalogueOptionsFromEnv(env: MarketCatalogueOptionsEnv): MarketCatalogueOptions {
  const parse = (value: unknown, fallback: number, name: string): number => {
    if (value === undefined || value === null || String(value).trim() === "") return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 1) {
      throw new Error(name + " must be a finite decimal odds value greater than 1");
    }
    return parsed;
  };
  const minTotalGamesOdds = parse(env.TOTAL_GAMES_MIN_ODDS, DEFAULT_MIN_TOTAL_GAMES_ODDS, "TOTAL_GAMES_MIN_ODDS");
  const maxTotalGamesOdds = parse(env.TOTAL_GAMES_MAX_ODDS, DEFAULT_MAX_TOTAL_GAMES_ODDS, "TOTAL_GAMES_MAX_ODDS");
  if (minTotalGamesOdds > maxTotalGamesOdds) {
    throw new Error("TOTAL_GAMES_MIN_ODDS must not exceed TOTAL_GAMES_MAX_ODDS");
  }
  return { minTotalGamesOdds, maxTotalGamesOdds };
}
const ALLOWED_TOTAL_SETS_LINES = new Set(["2.5", "3.5", "4.5"]);

function text(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/ł/g, "l").replace(/[_-]+/g, " ").replace(/[^a-z0-9.]+/g, " ").trim().replace(/\s+/g, " ");
}

function marketLabel(market: MarketLike): string {
  return [market.name, market.market_name, market.label, market.marketTypeName, market.market_type_name, market.kind, market.market_kind]
    .filter(value => value != null && String(value).trim()).map(String).join(" ");
}

function lineValue(market: MarketLike): string | null {
  const spec = market.specifiers && typeof market.specifiers === "object"
    ? market.specifiers as Record<string, unknown> : {};
  for (const key of ["line", "total", "points", "handicap", "special_bet_value", "line_value", "line_label", "line_name"]) {
    const value = spec[key] ?? (market as Record<string, unknown>)[key];
    const match = String(value ?? "").match(/(?:^|[^0-9])(\d{1,2}(?:\.\d+)?)(?:$|[^0-9])/);
    if (match) return match[1];
  }
  const match = marketLabel(market).match(/(?:^|[^0-9])(\d{1,2}\.\d+)(?:$|[^0-9])/);
  return match?.[1] ?? null;
}

function classify(market: MarketLike): ApprovedMarketKind | null {
  const label = text(marketLabel(market));
  const normalizedKind = text(market.kind ?? market.market_kind);
  if (!label && !normalizedKind) return null;
  // Betclic normalizes the source market taxonomy to this explicit kind even when its Polish label is "Wynik w setach".
  if (normalizedKind === "correct score") return "correct_score";
  if (/(correct score|exact score|dokladny wynik meczu|dokladny rezultat meczu|wynik dokladny meczu)/.test(label)) return "correct_score";
  if (/(total games|games total|liczba gemow|suma gemow|gemow lacznie|laczna liczba gemow|gem total)/.test(label)) return "total_games";
  if (/(total sets|sets total|liczba setow|suma setow|setow lacznie|laczna liczba setow|set total)/.test(label)) return "total_sets";
  if (/(match winner|match result|moneyline|1x2|to win the match|to win match|zwyciezca meczu|zwyciezca spotkania|wynik meczu|winner of match)/.test(label)) return "match_winner";
  if (/^(winner|to win|game winner|zwyciezca)$/.test(label)) return "match_winner";
  return null;
}

function side(name: unknown): "over" | "under" | null {
  const value = text(name);
  if (/^(over|o|powyzej|powyzej niz|ponad)(?:\s|$)/.test(value)) return "over";
  if (/^(under|u|ponizej|ponizej niz|ponizej)(?:\s|$)/.test(value)) return "under";
  return null;
}

function odds(outcome: MarketOutcomeLike): number | null {
  const value = outcome.odds ?? outcome.price ?? outcome.outcomeOdds;
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function hasValidTotalGamesPair(market: MarketLike, minOdds: number, maxOdds: number): boolean {
  const outcomes = Array.isArray(market.outcomes) ? market.outcomes : [];
  const over = outcomes.filter(item => side(item.name ?? item.outcome_name ?? item.outcomeName ?? item.longName) === "over");
  const under = outcomes.filter(item => side(item.name ?? item.outcome_name ?? item.outcomeName ?? item.longName) === "under");
  if (over.length !== 1 || under.length !== 1) return false;
  const overOdds = odds(over[0]);
  const underOdds = odds(under[0]);
  return overOdds !== null && underOdds !== null
    && overOdds >= minOdds && overOdds <= maxOdds
    && underOdds >= minOdds && underOdds <= maxOdds;
}

export function classifyApprovedMarket(market: MarketLike, options: MarketCatalogueOptions = {}): ApprovedMarketKind | null {
  const minOdds = options.minTotalGamesOdds ?? DEFAULT_MIN_TOTAL_GAMES_ODDS;
  const maxOdds = options.maxTotalGamesOdds ?? DEFAULT_MAX_TOTAL_GAMES_ODDS;
  if (!Number.isFinite(minOdds) || !Number.isFinite(maxOdds) || minOdds > maxOdds) return null;
  const kind = classify(market);
  if (!kind) return null;
  if (kind === "total_sets" && !ALLOWED_TOTAL_SETS_LINES.has(lineValue(market) ?? "")) return null;
  if (kind === "total_games" && !hasValidTotalGamesPair(market, minOdds, maxOdds)) return null;
  return kind;
}

/** Fail-closed allowlist shared by all provider persistence paths. Source IDs, names and specifiers are preserved. */
export function filterApprovedMarkets<T extends MarketLike>(markets: T[], options: MarketCatalogueOptions = {}): T[] {
  return (Array.isArray(markets) ? markets : []).filter(market => classifyApprovedMarket(market, options) !== null);
}


export type MarketCatalogueKindSummary = {
  received: number;
  approved: number;
  rejected: number;
  outcomes_received: number;
  outcomes_approved: number;
};

export type MarketCatalogueSummary = {
  received: number;
  approved: number;
  rejected: number;
  unrecognized: number;
  outcomes_received: number;
  outcomes_approved: number;
  outcomes_rejected: number;
  total_games_odds_band: { min: number; max: number };
  rejected_by_reason: Record<string, number>;
  by_kind: Record<ApprovedMarketKind, MarketCatalogueKindSummary>;
};

const MARKET_KINDS: ApprovedMarketKind[] = [
  "match_winner",
  "total_sets",
  "correct_score",
  "total_games",
];

function emptyKindSummary(): MarketCatalogueKindSummary {
  return { received: 0, approved: 0, rejected: 0, outcomes_received: 0, outcomes_approved: 0 };
}

export function emptyMarketCatalogueSummary(options: MarketCatalogueOptions = {}): MarketCatalogueSummary {
  return {
    received: 0,
    approved: 0,
    rejected: 0,
    unrecognized: 0,
    outcomes_received: 0,
    outcomes_approved: 0,
    outcomes_rejected: 0,
    total_games_odds_band: {
      min: options.minTotalGamesOdds ?? DEFAULT_MIN_TOTAL_GAMES_ODDS,
      max: options.maxTotalGamesOdds ?? DEFAULT_MAX_TOTAL_GAMES_ODDS,
    },
    rejected_by_reason: {},
    by_kind: {
      match_winner: emptyKindSummary(),
      total_sets: emptyKindSummary(),
      correct_score: emptyKindSummary(),
      total_games: emptyKindSummary(),
    },
  };
}

/** Summarize source markets before filtering; never logs or retains full provider payloads. */
export function summarizeMarketCatalogue(
  markets: MarketLike[],
  options: MarketCatalogueOptions = {},
): MarketCatalogueSummary {
  const summary = emptyMarketCatalogueSummary(options);
  for (const market of Array.isArray(markets) ? markets : []) {
    const outcomeCount = Array.isArray(market?.outcomes) ? market.outcomes.length : 0;
    const kind = classify(market);
    const approvedKind = classifyApprovedMarket(market, options);
    summary.received++;
    summary.outcomes_received += outcomeCount;

    if (!kind) {
      summary.unrecognized++;
      summary.rejected++;
      summary.rejected_by_reason.unrecognized_market_type =
        (summary.rejected_by_reason.unrecognized_market_type ?? 0) + 1;
      continue;
    }

    const kindSummary = summary.by_kind[kind];
    kindSummary.received++;
    kindSummary.outcomes_received += outcomeCount;
    if (approvedKind === kind) {
      summary.approved++;
      summary.outcomes_approved += outcomeCount;
      kindSummary.approved++;
      kindSummary.outcomes_approved += outcomeCount;
      continue;
    }

    summary.rejected++;
    kindSummary.rejected++;
    const reason = kind === "total_sets"
      ? "unsupported_total_sets_line"
      : kind === "total_games"
        ? "total_games_pair_outside_band_or_incomplete"
        : "invalid_catalogue_configuration";
    summary.rejected_by_reason[reason] = (summary.rejected_by_reason[reason] ?? 0) + 1;
  }
  summary.outcomes_rejected = summary.outcomes_received - summary.outcomes_approved;
  return summary;
}

export function mergeMarketCatalogueSummaries(
  summaries: Array<MarketCatalogueSummary | null | undefined>,
): MarketCatalogueSummary {
  const merged = emptyMarketCatalogueSummary();
  let oddsBandInitialized = false;
  for (const item of summaries) {
    if (!item) continue;
    merged.received += item.received;
    merged.approved += item.approved;
    merged.rejected += item.rejected;
    merged.unrecognized += item.unrecognized;
    merged.outcomes_received += item.outcomes_received;
    merged.outcomes_approved += item.outcomes_approved;
    if (!oddsBandInitialized && item.total_games_odds_band) {
      merged.total_games_odds_band = { ...item.total_games_odds_band };
      oddsBandInitialized = true;
    }
    for (const [reason, count] of Object.entries(item.rejected_by_reason ?? {})) {
      merged.rejected_by_reason[reason] = (merged.rejected_by_reason[reason] ?? 0) + count;
    }
    for (const kind of MARKET_KINDS) {
      const source = item.by_kind?.[kind];
      if (!source) continue;
      merged.by_kind[kind].received += source.received;
      merged.by_kind[kind].approved += source.approved;
      merged.by_kind[kind].rejected += source.rejected;
      merged.by_kind[kind].outcomes_received += source.outcomes_received;
      merged.by_kind[kind].outcomes_approved += source.outcomes_approved;
    }
  }
  merged.outcomes_rejected = merged.outcomes_received - merged.outcomes_approved;
  return merged;
}
