export type MarketOutcomeLike = {
  name?: unknown;
  outcome_name?: unknown;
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
  outcomes?: MarketOutcomeLike[];
};

export type ApprovedMarketKind = "match_winner" | "total_sets" | "correct_score" | "total_games";

export const DEFAULT_MIN_TOTAL_GAMES_ODDS = 1.5;
export const DEFAULT_MAX_TOTAL_GAMES_ODDS = 2.5;

export type MarketCatalogueOptions = {
  minTotalGamesOdds?: number;
  maxTotalGamesOdds?: number;
};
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
    const value = spec[key];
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
  if (/(correct score|exact score|dokladny wynik|dokladny rezultat|wynik dokladny)/.test(label)) return "correct_score";
  if (/(total games|games total|liczba gemow|suma gemow|gemow lacznie|laczna liczba gemow|gem total)/.test(label)) return "total_games";
  if (/(total sets|sets total|liczba setow|suma setow|setow lacznie|laczna liczba setow|set total)/.test(label)) return "total_sets";
  if (/(match winner|game winner|match result|moneyline|1x2|to win(?: the)?(?: match)?|zwyciezca meczu|zwyciezca spotkania|wynik meczu|winner of match)/.test(label)) return "match_winner";
  if (/^winner$/.test(label) || /^zwyciezca$/.test(label)) return "match_winner";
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
  const over = outcomes.filter(item => side(item.name ?? item.outcome_name) === "over");
  const under = outcomes.filter(item => side(item.name ?? item.outcome_name) === "under");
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
