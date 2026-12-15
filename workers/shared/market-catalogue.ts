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
  bestOf?: unknown;
  best_of?: unknown;
  status?: unknown;
  marketStatus?: unknown;
  market_status?: unknown;
  raw?: unknown;
};

export type ApprovedMarketKind = "match_winner" | "total_sets" | "correct_score" | "total_games" | "first_set_winner" | "first_set_total_games" | "game_handicap" | "set_handicap" | "first_set_game_handicap";

/** Keep market-level source metadata only; never duplicate an unfiltered selection array in raw_payload. */
export function marketStoragePayload(market: MarketLike): Record<string, unknown> {
  const row = market as Record<string, unknown>;
  const raw = row.raw && typeof row.raw === "object" && !Array.isArray(row.raw)
    ? row.raw as Record<string, unknown> : {};
  const result: Record<string, unknown> = {};
  for (const key of ["status", "marketStatus", "market_status", "state", "suspended", "closed", "active", "isSuspended", "isClosed", "displayStatus", "display_status"]) {
    const value = row[key] ?? raw[key];
    if (value !== undefined && value !== null) result[key] = value;
  }
  return result;
}

export const DEFAULT_MIN_TOTAL_GAMES_ODDS = 1.5;
export const DEFAULT_MAX_TOTAL_GAMES_ODDS = 2.5;

export type MarketCatalogueOptions = {
  minTotalGamesOdds?: number;
  maxTotalGamesOdds?: number;
  bestOf?: 3 | 5;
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
    if (match && Number(match[1]) > 0) return match[1];
  }
  const match = marketLabel(market).match(/(?:^|[^0-9])(\d{1,2}\.\d+)(?:$|[^0-9])/);
  if (match) return match[1];
  const pair = overUnderPair(market);
  if (!pair) return null;
  const overLine = outcomeLineValue(pair.over);
  const underLine = outcomeLineValue(pair.under);
  return overLine && overLine === underLine ? overLine : null;
}

function classify(market: MarketLike): ApprovedMarketKind | null {
  const label = text(marketLabel(market));
  const normalizedKind = text(market.kind ?? market.market_kind);
  const specifiers = market.specifiers && typeof market.specifiers === "object"
    ? market.specifiers as Record<string, unknown> : {};
  // Player-specific game totals are not the approved match Total Games market.
  const normalizedLabel = text(label);
  const rawLabel = String(label ?? "").toLocaleLowerCase("pl-PL");
  const namedTotalMatch = normalizedLabel.match(/^(.+?) (?:total games|games total|liczba gemow|suma gemow|gem total)(?: |$)/);
  const namedTotalPrefix = namedTotalMatch?.[1] ?? "";
  const genericTotalPrefix = /^(?:total|match|mecz|liczba|suma|laczna|lacznie|tennis|game|games|gem|gemy|gemow|set|sets)(?: |$)/.test(namedTotalPrefix);
  const namedPlayerTotal = Boolean(namedTotalPrefix && !genericTotalPrefix && namedTotalPrefix.split(" ").length >= 2);
  const playerSpecific = namedPlayerTotal
    || normalizedKind.includes("player_total")
    || normalizedKind.includes("player total")
    || normalizedKind.includes("zaklady specjalne na zawodnikow")
    || normalizedKind.includes("zakłady specjalne na zawodników")
    || ["gracz 1", "gracz 2", "player 1", "player 2", "zawodnik 1", "zawodnik 2"].some(part => normalizedLabel.includes(part) || rawLabel.includes(part))
    || specifiers.player != null;
  if (playerSpecific) return null;
  if (!label && !normalizedKind) return null;
  // Additional pre-match markets confirmed in current provider feeds.
  if (/(?:1st|first|1\. set|pierwszy set|pierwszego seta).*?(?:total games|liczba gemow|suma gemow)/.test(label)) return "first_set_total_games";
  if (/(?:1st|first|1\. set|pierwszy set|pierwszego seta).*?(?:winner|zwyciezca)/.test(label)) return "first_set_winner";
  if (/(?:1st|first|1\. set).*?handicap.*?(?:games|gemow|gemowy)/.test(label)) return "first_set_game_handicap";
  if (/(?:game handicap|handicap games|handicap gemowy|handicap w gemach)/.test(label)) return "game_handicap";
  if (/(?:set handicap|handicap sets|handicap setowy)/.test(label) || normalizedKind === "handicap") return "set_handicap";
  if (/(?:set\s*[1-5]|second set|third set|fourth set|fifth set|set score|score in set|score of set|set winner|winner of set|zwyciezca seta|wynik seta|wynik w secie|dokladny wynik seta)/.test(label)) return null;
  // Betclic normalizes the source market taxonomy to this explicit kind even when its Polish label is "Wynik w setach".
  if (normalizedKind === "correct score") return "correct_score";
  if (/(correct score|exact score|dokladny wynik meczu|dokladny rezultat meczu|wynik dokladny meczu)/.test(label)) return "correct_score";
  if (/(total games|games total|liczba gemow|suma gemow|gemow lacznie|laczna liczba gemow|gem total)/.test(label)) return "total_games";
  if (/(total sets|total number of sets|sets total|sets over under|sets o u|liczba setow|suma setow|setow lacznie|laczna liczba setow|set total)/.test(label)) return "total_sets";
  if (/(match winner|match result|moneyline|1x2|to win the match|to win match|zwyciezca meczu|zwyciezca spotkania|wynik meczu|winner of match)/.test(label)) return "match_winner";
  if (/^(winner|to win|game winner|zwyciezca)(?:\s|$)/.test(label)) return "match_winner";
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

function possibleCorrectScoreOutcomes(market: MarketLike, bestOf?: number): MarketOutcomeLike[] {
  const outcomes = Array.isArray(market.outcomes) ? market.outcomes : [];
  const targets = bestOf === 5 ? [3] : [2];
  return outcomes.filter((outcome) => {
    const label = String(outcome.name ?? outcome.outcome_name ?? outcome.outcomeName ?? outcome.longName ?? "");
    const match = label.match(/(?:^|[^0-9])([0-3])\s*[:\-–]\s*([0-3])(?:$|[^0-9])/);
    if (!match) return false;
    const a = Number(match[1]);
    const b = Number(match[2]);
    return targets.some((target) => (a === target && b < target) || (b === target && a < target));
  });
}

function bestOfFor(market: MarketLike, options: MarketCatalogueOptions): number | undefined {
  const spec = market.specifiers && typeof market.specifiers === "object"
    ? market.specifiers as Record<string, unknown> : {};
  for (const raw of [market.bestOf, market.best_of, spec.bestOf, spec.best_of, options.bestOf]) {
    const parsed = Number(raw);
    if (parsed === 3 || parsed === 5) return parsed;
  }
  return undefined;
}

export function marketCatalogueOptionsForFixture(
  options: MarketCatalogueOptions,
  fixture: unknown,
): MarketCatalogueOptions {
  const row = fixture && typeof fixture === "object" ? fixture as Record<string, unknown> : {};
  const raw = row.raw && typeof row.raw === "object" ? row.raw as Record<string, unknown> : {};
  const format = row.matchFormat ?? row.match_format ?? raw.matchFormat ?? raw.match_format ?? raw.format;
  const formatRow = format && typeof format === "object" ? format as Record<string, unknown> : {};
  const candidates = [
    row.bestOf, row.best_of, row.matchFormat, row.match_format,
    raw.bestOf, raw.best_of, raw.matchFormat, raw.match_format, raw.format,
    formatRow.bestOf, formatRow.best_of,
  ];
  for (const candidate of candidates) {
    const parsed = Number(candidate);
    if (parsed === 3 || parsed === 5) return { ...options, bestOf: parsed };
    const match = String(candidate ?? "").match(/(?:best[\s_-]*of|bo)?[\s_-]*(3|5)/i);
    if (match) return { ...options, bestOf: Number(match[1]) as 3 | 5 };
  }
  const tour = String(row.categoryName ?? row.category_name ?? row.category ?? row.competitionName ?? "").toLowerCase();
  const tournament = String(row.tournamentName ?? row.tournament_name ?? row.competitionName ?? "").toLowerCase();
  const grandSlam = /australian open|roland[- ]garros|french open|wimbledon|us open/.test(tournament);
  const qualifying = /qualif|qualification|qualifying/.test(tournament);
  if (grandSlam && !qualifying && /\batp\b/.test(tour)) return { ...options, bestOf: 5 };
  return { ...options, bestOf: 3 };
}

function outcomeLineValue(outcome: MarketOutcomeLike): string | null {
  const label = String(outcome.name ?? outcome.outcome_name ?? outcome.outcomeName ?? outcome.longName ?? "");
  const match = label.match(/(?:^|[^0-9])(\d{1,2}\.\d+)(?:$|[^0-9])/);
  return match?.[1] ?? null;
}
function totalGamesLineValue(market: MarketLike): string | null {
  const direct = lineValue(market);
  if (direct) return direct;
  const pair = overUnderPair(market);
  if (!pair) return null;
  const overLine = outcomeLineValue(pair.over);
  const underLine = outcomeLineValue(pair.under);
  return overLine && overLine === underLine ? overLine : null;
}
function overUnderPair(market: MarketLike): { over: MarketOutcomeLike; under: MarketOutcomeLike } | null {
  const outcomes = Array.isArray(market.outcomes) ? market.outcomes : [];
  const over = outcomes.filter(item => side(item.name ?? item.outcome_name ?? item.outcomeName ?? item.longName) === "over");
  const under = outcomes.filter(item => side(item.name ?? item.outcome_name ?? item.outcomeName ?? item.longName) === "under");
  return over.length === 1 && under.length === 1 ? { over: over[0], under: under[0] } : null;
}

function hasValidMatchWinnerPair(market: MarketLike): boolean {
  const outcomes = Array.isArray(market.outcomes) ? market.outcomes : [];
  if (outcomes.length !== 2) return false;
  return outcomes.every((item) => {
    const label = String(item.name ?? item.outcome_name ?? item.outcomeName ?? item.longName ?? "").trim().toLowerCase();
    return label !== "" && !["draw", "remis", "tie", "x"].includes(label);
  });
}

function hasValidHandicapPair(market: MarketLike): boolean {
  const outcomes = Array.isArray(market.outcomes) ? market.outcomes : [];
  if (outcomes.length !== 2) return false;
  const parsed = outcomes.map((item) => {
    const name = String(item.name ?? item.outcome_name ?? item.outcomeName ?? item.longName ?? "");
    const match = name.match(/\(([+-])\s*(\d+(?:[.,]\d+)?)\)\s*$/);
    const price = odds(item);
    return match && price !== null && price > 1
      ? { sign: match[1], line: Number(match[2].replace(",", ".")) }
      : null;
  });
  return parsed.every(Boolean)
    && parsed[0]!.sign !== parsed[1]!.sign
    && parsed[0]!.line === parsed[1]!.line;
}

function hasValidFirstSetWinnerPair(market: MarketLike): boolean {
  return hasValidMatchWinnerPair(market)
    && (market.outcomes ?? []).every((item) => {
      const price = odds(item);
      return price !== null && price > 1;
    });
}

function hasValidTotalSetsPair(market: MarketLike): boolean {
  const pair = overUnderPair(market);
  if (!pair) return false;
  const marketLine = lineValue(market);
  const overLine = outcomeLineValue(pair.over);
  const underLine = outcomeLineValue(pair.under);
  return marketLine
    ? (!overLine || overLine === marketLine) && (!underLine || underLine === marketLine)
    : Boolean(overLine && overLine === underLine);
}

function hasValidTotalGamesPair(market: MarketLike, minOdds: number, maxOdds: number): boolean {
  const pair = overUnderPair(market);
  if (!pair) return false;
  const overOdds = odds(pair.over);
  const underOdds = odds(pair.under);
  const marketLine = lineValue(market);
  const overLine = outcomeLineValue(pair.over);
  const underLine = outcomeLineValue(pair.under);
  const sameLine = marketLine
    ? (!overLine || overLine === marketLine) && (!underLine || underLine === marketLine)
    : Boolean(overLine && overLine === underLine);
  return sameLine && overOdds !== null && underOdds !== null
    && overOdds >= minOdds && overOdds <= maxOdds
    && underOdds >= minOdds && underOdds <= maxOdds;
}

export function classifyApprovedMarket(market: MarketLike, options: MarketCatalogueOptions = {}): ApprovedMarketKind | null {
  const minOdds = options.minTotalGamesOdds ?? DEFAULT_MIN_TOTAL_GAMES_ODDS;
  const maxOdds = options.maxTotalGamesOdds ?? DEFAULT_MAX_TOTAL_GAMES_ODDS;
  if (!Number.isFinite(minOdds) || !Number.isFinite(maxOdds) || minOdds > maxOdds) return null;
  const kind = classify(market);
  if (!kind) return null;
  if (kind === "match_winner" && !hasValidMatchWinnerPair(market)) return null;
  if (kind === "first_set_winner" && !hasValidFirstSetWinnerPair(market)) return null;
  if (kind === "game_handicap" || kind === "set_handicap" || kind === "first_set_game_handicap") {
    if (!hasValidHandicapPair(market)) return null;
  }
  const allowedTotalSetsLines = options.bestOf === 5 ? ALLOWED_TOTAL_SETS_LINES : new Set(["2.5"]);
  if (kind === "total_sets" && !allowedTotalSetsLines.has(lineValue(market) ?? "")) return null;
  if (kind === "total_sets" && !hasValidTotalSetsPair(market)) return null;
  if ((kind === "total_games" || kind === "first_set_total_games") && !totalGamesLineValue(market)) return null;
  if ((kind === "total_games" || kind === "first_set_total_games") && !hasValidTotalGamesPair(market, minOdds, maxOdds)) return null;
  if (kind === "correct_score" && !possibleCorrectScoreOutcomes(market, bestOfFor(market, options)).length) return null;
  return kind;
}

/** Fail-closed allowlist shared by all provider persistence paths. Source IDs, names and specifiers are preserved. */
export function filterApprovedMarkets<T extends MarketLike>(markets: T[], options: MarketCatalogueOptions = {}): T[] {
  const approved: T[] = [];
  for (const market of Array.isArray(markets) ? markets : []) {
    const kind = classifyApprovedMarket(market, options);
    if (!kind) continue;
    if (kind === "correct_score") {
      const outcomes = possibleCorrectScoreOutcomes(market, bestOfFor(market, options));
      approved.push({ ...market, outcomes } as T);
    } else if (kind === "total_sets" || kind === "total_games" || kind === "first_set_total_games") {
      const pair = overUnderPair(market);
      if (!pair) continue;
      if (kind === "total_games" || kind === "first_set_total_games") {
        const specifiers = market.specifiers && typeof market.specifiers === "object"
          ? { ...(market.specifiers as Record<string, unknown>) } : {};
        if (specifiers.line == null || String(specifiers.line).trim() === "") {
          specifiers.line = totalGamesLineValue(market);
        }
        approved.push({ ...market, specifiers, outcomes: [pair.over, pair.under] } as T);
      } else {
        const specifiers = market.specifiers && typeof market.specifiers === "object"
          ? { ...(market.specifiers as Record<string, unknown>) } : {};
        if (specifiers.line == null || String(specifiers.line).trim() === "") {
          specifiers.line = lineValue(market);
        }
        approved.push({ ...market, specifiers, outcomes: [pair.over, pair.under] } as T);
      }
    } else {
      approved.push(market);
    }
  }
  return approved;
}


export type MarketCatalogueKindSummary = {
  received: number;
  approved: number;
  rejected: number;
  outcomes_received: number;
  outcomes_approved: number;
  outcomes_rejected: number;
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
  invalid_correct_score_outcomes: number;
  rejected_by_reason: Record<string, number>;
  by_kind: Record<ApprovedMarketKind, MarketCatalogueKindSummary>;
};

const MARKET_KINDS: ApprovedMarketKind[] = [
  "match_winner",
  "total_sets",
  "correct_score",
  "total_games",
  "first_set_winner",
  "first_set_total_games",
  "game_handicap",
  "set_handicap",
  "first_set_game_handicap",
];

function emptyKindSummary(): MarketCatalogueKindSummary {
  return { received: 0, approved: 0, rejected: 0, outcomes_received: 0, outcomes_approved: 0, outcomes_rejected: 0 };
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
    invalid_correct_score_outcomes: 0,
    rejected_by_reason: {},
    by_kind: {
      match_winner: emptyKindSummary(),
      total_sets: emptyKindSummary(),
      correct_score: emptyKindSummary(),
      total_games: emptyKindSummary(),
      first_set_winner: emptyKindSummary(),
      first_set_total_games: emptyKindSummary(),
      game_handicap: emptyKindSummary(),
      set_handicap: emptyKindSummary(),
      first_set_game_handicap: emptyKindSummary(),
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
    const approvedOutcomeCount = !approvedKind ? 0
      : kind === "correct_score" ? possibleCorrectScoreOutcomes(market, bestOfFor(market, options)).length
        : kind === "total_sets" || kind === "total_games" || kind === "first_set_total_games" ? 2 : outcomeCount;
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
      summary.outcomes_approved += approvedOutcomeCount;
      kindSummary.approved++;
      kindSummary.outcomes_approved += approvedOutcomeCount;
      kindSummary.outcomes_rejected += outcomeCount - approvedOutcomeCount;
      if (kind === "correct_score") summary.invalid_correct_score_outcomes += outcomeCount - approvedOutcomeCount;
      continue;
    }

    summary.rejected++;
    kindSummary.rejected++;
    kindSummary.outcomes_rejected += outcomeCount;
    const reason = kind === "match_winner"
      ? "match_winner_pair_incomplete_or_draw"
      : kind === "total_sets"
      ? (!ALLOWED_TOTAL_SETS_LINES.has(lineValue(market) ?? "") ? "unsupported_total_sets_line" : "total_sets_over_under_pair_incomplete")
      : kind === "total_games" || kind === "first_set_total_games"
        ? (!totalGamesLineValue(market) ? "total_games_line_missing" : "total_games_pair_outside_band_or_incomplete")
        : kind === "game_handicap" || kind === "set_handicap" || kind === "first_set_game_handicap"
          ? "handicap_pair_incomplete_or_invalid"
        : kind === "first_set_winner"
          ? "first_set_winner_pair_incomplete_or_invalid"
        : kind === "correct_score"
          ? "correct_score_no_possible_selections"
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
    merged.invalid_correct_score_outcomes += item.invalid_correct_score_outcomes ?? 0;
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
      merged.by_kind[kind].outcomes_rejected += source.outcomes_rejected ?? 0;
    }
  }
  merged.outcomes_rejected = merged.outcomes_received - merged.outcomes_approved;
  return merged;
}
