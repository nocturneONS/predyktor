export type Row = Record<string, any>;

export const STS_ALLOWED_TENNIS_CATEGORIES = {
  "2": "ATP",
  "5": "WTA",
  "70": "CHALLENGER",
  "868": "WTA_125",
} as const;

/** United Cup ma w STS własną kategorię, której numeru nie znamy, więc poznajemy go po nazwie turnieju albo kategorii (właściciel, 31.12.2026, 22:14). ATP czy WTA ustala sync.ts po zawodnikach. */
export const UNITED_CUP = "United Cup";
export const isUnitedCup = (...names: unknown[]): boolean => names.some((n) => /\bunited cup\b/.test(normalizeName(n)));

export const STS_MATCH_WINNER_MARKET_ID = "259";
export const STS_OUTRIGHT_MARKET_ID = "1240";

export interface StsFixture {
  id: string;
  startDatetime: string;
  name: string;
  participants: string[];
  home: string;
  away: string;
  categoryId: string;
  categoryName: string;
  tournamentId: string;
  tournamentName: string;
  raw: Row;
}

export interface StsMarket {
  id: string;
  marketTypeId: string;
  name: string;
  label: string | null;
  kind: string | null;
  specifiers: Row;
  outcomes: Array<{ id: string; name: string; odds: number | null; previousOdds: number | null; status: string | null; raw: Row }>;
  raw: Row;
}

export function normalizeName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function nameLookupCandidates(value: unknown): string[] {
  const normalized = normalizeName(value);
  if (!normalized) return [];
  const parts = normalized.split(" ").filter(Boolean);
  const rotations = parts.map((_, index) => [...parts.slice(index), ...parts.slice(0, index)].join(" "));
  return [...new Set(rotations)];
}

const object = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const text = (v: unknown): string => v == null ? "" : String(v).trim();
const first = (...values: unknown[]): unknown => values.find(v => v !== undefined && v !== null && v !== "");

export function numericOdds(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 1 ? n : null;
}

function participantName(value: unknown): string {
  if (typeof value === "string") return value.trim();
  const row = object(value);
  return text(first(row.n, row.name, row.t, row.N));
}

function parseStart(event: Row): string | null {
  const raw = first(object(event.pr).t, event.t, event.start, event.start_time, event.startTime);
  if (raw == null) return null;
  if (typeof raw === "number" || /^\d{10,13}$/.test(String(raw))) {
    const n = Number(raw);
    const date = new Date(n < 1e12 ? n * 1000 : n);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  const date = new Date(String(raw));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function classifyStsEvent(sportId: unknown, categoryId: unknown, marketIds: string[] = []): "match" | "outright" | "unsupported" {
  if (text(sportId) !== "3" || !(text(categoryId) in STS_ALLOWED_TENNIS_CATEGORIES)) return "unsupported";
  if (marketIds.includes(STS_OUTRIGHT_MARKET_ID)) return "outright";
  return "match";
}

export function normalizeStsFixture(input: {
  sportId: unknown; categoryId: unknown; tournamentId: unknown; eventId: unknown;
  event: unknown; tournament?: unknown; categoryLabel?: string; now?: number; horizonMs?: number; allowMissingParticipants?: boolean;
}): StsFixture | null {
  const categoryId = text(input.categoryId);
  const tour = object(input.tournament), cup = isUnitedCup(first(tour.n, tour.name, tour.t), input.categoryLabel);
  const categoryName = STS_ALLOWED_TENNIS_CATEGORIES[categoryId as keyof typeof STS_ALLOWED_TENNIS_CATEGORIES] ?? (cup ? UNITED_CUP : undefined);
  if (text(input.sportId) !== "3" || !categoryName) return null;
  const event = object(input.event);
  const id = text(input.eventId);
  if (!/^f\d{5,}$/.test(id)) return null;
  const home = participantName(first(event.H, event.home, event.h));
  const away = participantName(first(event.A, event.away, event.a));
  if ((!home || !away) && !input.allowMissingParticipants) return null;
  if (home && away && home.toLowerCase() === away.toLowerCase()) return null;
  if (/[/,]|\b(doubles|debel)\b/i.test(home + " " + away)) return null;
  const startDatetime = parseStart(event);
  if (!startDatetime) return null;
  const startMs = new Date(startDatetime).getTime();
  const now = input.now ?? Date.now();
  const horizon = input.horizonMs ?? 168 * 60 * 60 * 1000;
  if (startMs <= now || startMs > now + horizon) return null;
  const tournament = object(input.tournament);
  const tournamentName = text(first(tournament.n, tournament.name, tournament.t, event.tournament_name, categoryName));
  if (/(^|\b)(itf|futures?|utr|exhibition|legends?|friendly|showmatch)(\b|$)/i.test(tournamentName)) return null;
  return {
    id, startDatetime, name: home && away ? home + " - " + away : "", participants: home && away ? [home, away] : [], home, away,
    categoryId, categoryName, tournamentId: text(input.tournamentId), tournamentName, raw: event,
  };
}

/** STS przy dokładnym wyniku podaje sam numer; nazwa jest w słowniku rynku (sprawdzone 24.12.2026), a do dwóch wygranych setów mamy też stałą kopię. */
const STS_SET_SCORES: Record<string, string> = { "1157": "2:0", "1158": "2:1", "1159": "1:2", "1160": "0:2" };
const scoreName = (name: string): string => /^[0-3]\s*:\s*[0-3]$/.test(name) ? name : "";

function getMarketName(market: Row, id: string): string {
  return text(first(market.n, market.name, market.t, market.N, market.label)) || "Market " + id;
}

/**
 * STS detail frames carry market definitions in m and prices in P. Keep the
 * source identifiers (f/m/l/o) intact and fail closed on unknown shapes.
 */
export function parseStsMarkets(frame: unknown, eventId: string): StsMarket[] {
  const root = object(frame);
  const sports = object(object(root.B).S);
  const tennis = object(sports["3"]);
  const definitions = object(tennis.m);
  const prices = object(root.P);
  const result: StsMarket[] = [];
  const seen = new Set<string>();

  for (const [priceKey, rawPrice] of Object.entries(prices)) {
    const price = object(rawPrice);
    if (text(price.f) !== eventId) continue;
    const nestedMarkets = object(price.m);
    for (const [marketId, rawMarket] of Object.entries(nestedMarkets)) {
      if (marketId === STS_OUTRIGHT_MARKET_ID) continue;
      const market = object(rawMarket);
      const lines = object(market.l);
      for (const [lineId, rawLine] of Object.entries(lines)) {
        const line = object(rawLine);
        const rawOutcomes = object(line.o);
        const known = object(object(definitions[marketId]).o);
        const outcomes = Object.entries(rawOutcomes).map(([outcomeId, rawOutcome]) => {
          const outcome = object(rawOutcome);
          const odds = numericOdds(outcome.O);
          return {
            id: outcomeId,
            name: text(outcome.n) || scoreName(text(object(known[outcomeId]).n)) || (marketId === "285" ? STS_SET_SCORES[outcomeId] : "") || outcomeId,
            odds,
            previousOdds: numericOdds(outcome.pO),
            status: odds === null ? "suspended" : "1",
            raw: { ...outcome, event_id: eventId, market_id: marketId, line_id: lineId, price_key: priceKey },
          };
        }).filter(outcome => outcome.name);
        if (!outcomes.length) continue;
        const id = marketId + ":" + lineId;
        if (seen.has(id)) continue;
        seen.add(id);
        const definition = object(definitions[marketId]);
        const name = text(first(line.n, market.n, definition.n, definition.name)) || "Market " + marketId;
        result.push({
          id,
          marketTypeId: marketId,
          name,
          label: name,
          kind: text(first(line.F, market.F, definition.F)) || null,
          specifiers: { line_id: lineId, line_label: text(line.F) || null, line_name: text(line.n) || null },
          outcomes,
          raw: { price_key: priceKey, market, line, definition },
        });
      }
    }
  }
  return result;
}

export function parseStsIndexFrame(frame: unknown): Array<{
  sportId: string; categoryId: string; categoryLabel: string; tournamentId: string; eventId: string; event: Row; tournament: Row;
}> {
  const root = object(frame);
  const sports = object(object(root.B).S);
  const rows: Array<{ sportId: string; categoryId: string; categoryLabel: string; tournamentId: string; eventId: string; event: Row; tournament: Row }> = [];
  for (const [sportId, sportValue] of Object.entries(sports)) {
    const categories = object(object(sportValue).C);
    for (const [categoryId, categoryValue] of Object.entries(categories)) {
      if (sportId !== "3") continue;
      const known = categoryId in STS_ALLOWED_TENNIS_CATEGORIES, category = object(categoryValue), categoryLabel = text(first(category.n, category.name, category.t));
      const tournaments = object(object(categoryValue).T);
      for (const [tournamentId, tournamentValue] of Object.entries(tournaments)) {
        const tournament = object(tournamentValue);
        if (!known && !isUnitedCup(first(tournament.n, tournament.name, tournament.t), categoryLabel)) continue;
        const fixtures = object(tournament.FX);
        for (const [eventId, eventValue] of Object.entries(fixtures)) {
          rows.push({ sportId, categoryId, categoryLabel, tournamentId, eventId, event: object(eventValue), tournament });
        }
      }
    }
  }
  return rows;
}
