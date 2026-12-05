export type Row = Record<string, any>;

export const STS_ALLOWED_TENNIS_CATEGORIES = {
  "2": "ATP",
  "5": "WTA",
  "70": "CHALLENGER",
  "868": "WTA_125",
} as const;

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
  return String(value ?? "").normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\\s+/g, " ");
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
  event: unknown; tournament?: unknown; now?: number; horizonMs?: number;
}): StsFixture | null {
  const categoryId = text(input.categoryId);
  const categoryName = STS_ALLOWED_TENNIS_CATEGORIES[categoryId as keyof typeof STS_ALLOWED_TENNIS_CATEGORIES];
  if (text(input.sportId) !== "3" || !categoryName) return null;
  const event = object(input.event);
  const id = text(input.eventId);
  if (!/^f\d{5,}$/.test(id)) return null;
  const home = participantName(first(event.H, event.home, event.h));
  const away = participantName(first(event.A, event.away, event.a));
  if (!home || !away || home.toLowerCase() === away.toLowerCase()) return null;
  if (/[/,]|\b(doubles|debel)\b/i.test(home + " " + away)) return null;
  const startDatetime = parseStart(event);
  if (!startDatetime) return null;
  const startMs = new Date(startDatetime).getTime();
  const now = input.now ?? Date.now();
  const horizon = input.horizonMs ?? 48 * 60 * 60 * 1000;
  if (startMs < now - 30 * 60 * 1000 || startMs > now + horizon) return null;
  const tournament = object(input.tournament);
  const tournamentName = text(first(tournament.n, tournament.name, tournament.t, event.tournament_name, categoryName));
  return {
    id, startDatetime, name: home + " - " + away, participants: [home, away], home, away,
    categoryId, categoryName, tournamentId: text(input.tournamentId), tournamentName, raw: event,
  };
}

function getMarketName(market: Row, id: string): string {
  return text(first(market.n, market.name, market.t, market.N, market.label)) || "Market " + id;
}

/**
 * STS detail frames carry market definitions in m and prices in P. Keep the
 * source identifiers (f/m/l/o) intact and fail closed on unknown shapes.
 */
export function parseStsMarkets(frame: unknown, eventId: string): StsMarket[] {
  const root = object(frame);
  const definitions = object(root.m);
  const prices = object(root.P);
  const grouped = new Map<string, { definition: Row; lineId: string; outcomes: Map<string, Row> }>();

  for (const [priceKey, rawPrice] of Object.entries(prices)) {
    const price = object(rawPrice);
    const fixtureId = text(first(price.f, price.F, price.event_id));
    if (fixtureId && fixtureId !== eventId) continue;
    const marketId = text(first(price.m, price.market_id, price.marketId));
    const outcomeId = text(first(price.o, price.outcome_id, price.outcomeId));
    const lineId = text(first(price.l, price.line_id, price.lineId)) || "default";
    if (!marketId || !outcomeId || marketId === STS_OUTRIGHT_MARKET_ID) continue;
    const definition = object(definitions[marketId]);
    const key = marketId + ":" + lineId;
    const group = grouped.get(key) ?? { definition, lineId, outcomes: new Map<string, Row>() };
    group.outcomes.set(outcomeId, { ...price, _price_key: priceKey });
    grouped.set(key, group);
  }

  const result: StsMarket[] = [];
  for (const [key, group] of grouped) {
    const marketId = key.split(":")[0];
    const outcomes = [...group.outcomes.entries()].map(([id, raw]) => {
      const odd = numericOdds(first(raw.O, raw.odds, raw.price));
      const outcomeDefinition = object(first(object(group.definition.o)[id], object(group.definition.O)[id]));
      const name = text(first(raw.on, raw.name, raw.n, raw.N, outcomeDefinition.n, outcomeDefinition.name, outcomeDefinition.t, id));
      return { id, name, odds: odd, previousOdds: numericOdds(first(raw.pO, raw.previous_odds)), status: text(first(raw.s, raw.status, "1")) || null, raw };
    }).filter(row => row.name);
    if (!outcomes.length) continue;
    const name = getMarketName(group.definition, marketId);
    result.push({
      id: key, marketTypeId: marketId, name, label: name, kind: null,
      specifiers: { line_id: group.lineId === "default" ? null : group.lineId },
      outcomes, raw: group.definition,
    });
  }
  return result;
}

export function parseStsIndexFrame(frame: unknown): Array<{
  sportId: string; categoryId: string; tournamentId: string; eventId: string; event: Row; tournament: Row;
}> {
  const root = object(frame);
  const sports = object(object(root.B).S);
  const rows: Array<{ sportId: string; categoryId: string; tournamentId: string; eventId: string; event: Row; tournament: Row }> = [];
  for (const [sportId, sportValue] of Object.entries(sports)) {
    const categories = object(object(sportValue).C);
    for (const [categoryId, categoryValue] of Object.entries(categories)) {
      if (sportId !== "3" || !(categoryId in STS_ALLOWED_TENNIS_CATEGORIES)) continue;
      const tournaments = object(object(categoryValue).T);
      for (const [tournamentId, tournamentValue] of Object.entries(tournaments)) {
        const tournament = object(tournamentValue);
        const fixtures = object(tournament.FX);
        for (const [eventId, eventValue] of Object.entries(fixtures)) {
          rows.push({ sportId, categoryId, tournamentId, eventId, event: object(eventValue), tournament });
        }
      }
    }
  }
  return rows;
}
