export type Row = Record<string, any>;

const ALLOWED_CATEGORIES = new Map<string, string>([
  ["atp", "atp"],
  ["wta", "wta"],
  ["challenger", "challenger"],
  ["wta 125k", "wta 125"],
  ["wta 125", "wta 125"],
]);

export interface CategoryRef {
  id: string;
  name: string;
  normalizedName: string;
}

export interface IForBetFixture {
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

export interface IForBetMarket {
  id: string;
  marketTypeId: string;
  name: string;
  kind: string | null;
  specifiers: Row;
  outcomes: Array<{
    id: string;
    name: string;
    odds: number | null;
    status: string | null;
    raw: Row;
  }>;
  raw: Row;
}

export function normalizeName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function numericOdds(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function categoryName(value: unknown): string {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function parseCategories(payload: unknown): CategoryRef[] {
  const root = payload && typeof payload === "object" ? payload as Row : {};
  if (root.code !== 200 || !Array.isArray(root.data)) {
    throw new Error("iForBet categories response has an unexpected shape");
  }
  const categories = root.data as Row[];
  const tennisRoot = categories.find((row) =>
    Number(row.level) === 1 && Number(row.sportId) === 5 &&
    categoryName(row.categoryName) === "tenis"
  );
  if (!tennisRoot) throw new Error("iForBet tennis category root was not found");

  const result: CategoryRef[] = [];
  for (const row of categories) {
    if (Number(row.level) !== 2 || Number(row.parentCategory) !== Number(tennisRoot.categoryId)) continue;
    const rawName = categoryName(row.categoryName);
    const normalizedName = ALLOWED_CATEGORIES.get(rawName);
    const id = String(row.categoryId ?? "").trim();
    if (id && normalizedName) {
      result.push({ id, name: String(row.categoryName).trim(), normalizedName });
    }
  }
  return [...new Map(result.map((item) => [item.id, item])).values()];
}

export function parseEventList(payload: unknown): Row[] {
  const root = payload && typeof payload === "object" ? payload as Row : {};
  if (root.code !== 200 || !Array.isArray(root.data)) {
    throw new Error("iForBet category events response has an unexpected shape");
  }
  return root.data.filter((row: unknown) => row && typeof row === "object") as Row[];
}

function isDoubles(event: Row, names: string[]): boolean {
  const label = categoryName(event.category3Name);
  return /\b(debel|doubles|double)\b/.test(label) ||
    names.some((name) => /\/|\\|\b(debel|doubles)\b/i.test(name));
}

function tournamentLabel(value: unknown): string {
  return String(value ?? "").trim()
    .replace(/\s*,\s*(singiel|debel|doubles?)\s*$/i, "")
    .trim();
}

export function normalizeFixture(
  event: Row,
  now = Date.now(),
  horizonMs = 48 * 60 * 60 * 1000,
): IForBetFixture | null {
  const id = String(event?.eventId ?? "").trim();
  const categoryId = String(event?.category2Id ?? "").trim();
  const tournamentId = String(event?.category3Id ?? "").trim();
  const rawCategory = categoryName(event?.category2Name);
  const normalizedCategory = ALLOWED_CATEGORIES.get(rawCategory);
  const startMs = Number(event?.eventStart);
  if (!/^\d+$/.test(id) || !/^\d+$/.test(categoryId) || !/^\d+$/.test(tournamentId)) return null;
  if (!normalizedCategory || !Number.isFinite(startMs) || startMs <= now || startMs > now + horizonMs) return null;

  const participants = Array.isArray(event.participants)
    ? event.participants.map((row: Row) => String(row?.name ?? "").trim()).filter(Boolean)
    : [];
  if (participants.length !== 2 || isDoubles(event, participants)) return null;
  const [home, away] = participants;
  if (!home || !away || normalizeName(home) === normalizeName(away)) return null;
  if (Number(event.category1Id) !== 5 || categoryName(event.category1Name) !== "tenis") return null;

  const tournamentName = tournamentLabel(event.category3Name);
  if (!tournamentName || /klasyfikacja końcowa|outright/i.test(tournamentName)) return null;

  return {
    id,
    startDatetime: new Date(startMs).toISOString(),
    name: home + " - " + away,
    participants,
    home,
    away,
    categoryId,
    categoryName: normalizedCategory,
    tournamentId,
    tournamentName,
    raw: event,
  };
}

export function parseDetailedEvent(payload: unknown, eventId: string): Row {
  const root = payload && typeof payload === "object" ? payload as Row : {};
  const event = root.data;
  if (root.code !== 200 || !event || typeof event !== "object" ||
      String(event.eventId) !== eventId || !Array.isArray(event.eventGames)) {
    throw new Error("iForBet event detail response is incomplete for event " + eventId);
  }
  return event;
}

export function parseMarkets(event: Row): IForBetMarket[] {
  if (!Array.isArray(event?.eventGames)) throw new Error("iForBet event has no eventGames array");
  const result: IForBetMarket[] = [];
  for (const game of event.eventGames as Row[]) {
    if (!game || typeof game !== "object") continue;
    const gameId = String(game.gameId ?? "").trim();
    if (!/^\d+$/.test(gameId)) continue;
    const outcomes = (Array.isArray(game.outcomes) ? game.outcomes : [])
      .map((outcome: Row) => {
        const status = outcome?.status == null ? null : String(outcome.status);
        const price = numericOdds(outcome?.outcomeOdds);
        return {
          id: String(outcome?.outcomeId ?? "").trim(),
          name: String(outcome?.outcomeName ?? "").trim(),
          odds: status === "100" && price !== null && price > 1 ? price : null,
          status,
          raw: outcome,
        };
      })
      .filter((outcome) => /^\d+$/.test(outcome.id) && outcome.name);
    if (!outcomes.length) continue;
    result.push({
      id: gameId,
      marketTypeId: String(game.gameType ?? ""),
      name: String(game.gameName ?? ("Market " + gameId)).trim(),
      kind: Array.isArray(game.marketTypes) ? game.marketTypes.join(",") : null,
      specifiers: {
        argument: game.argument ?? null,
        game_code: game.gameCode ?? null,
        combination_type: game.combinationType ?? null,
        market_types: Array.isArray(game.marketTypes) ? game.marketTypes : [],
        game_layout: game.gameLayout ?? null,
        event_layout: game.eventLayout ?? null,
      },
      outcomes,
      raw: game,
    });
  }
  return result;
}

export function isAllowedCategory(value: unknown): boolean {
  return ALLOWED_CATEGORIES.has(categoryName(value));
}
