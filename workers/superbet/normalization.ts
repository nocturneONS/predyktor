export type Row = Record<string, any>;

const ALLOWED_CATEGORIES = new Set(["united cup", "atp", "wta", "wta 125", "wta 125x", "wta 125 x", "wta-125x", "wta-125-x", "challenger"]);

export interface SuperbetFixture {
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

export interface SuperbetMarket {
  id: string;
  marketTypeId: string;
  name: string;
  label: string | null;
  kind: string | null;
  specifiers: Row;
  outcomes: Array<{
    id: string;
    name: string;
    odds: number | null;
    previousOdds: number | null;
    status: string | null;
    raw: Row;
  }>;
  raw: Row;
}

export interface TournamentRef {
  id: string;
  categoryId: string;
  categoryName: string;
  name: string;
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

export function sortTournamentIds(ids: string[]): string[] {
  return [...ids].sort((a, b) => Number(a) - Number(b));
}

export function wholeHourIso(timestamp: number, direction: "floor" | "ceil"): string {
  const hourMs = 60 * 60 * 1000;
  const rounded = direction === "ceil"
    ? Math.ceil(timestamp / hourMs) * hourMs
    : Math.floor(timestamp / hourMs) * hourMs;
  return new Date(rounded).toISOString();
}

function localName(value: Row | undefined): string {
  if (!value || typeof value !== "object") return "";
  return String(value["pl-PL"] ?? value["en-GB"] ?? Object.values(value)[0] ?? "").trim();
}

export function parseTournamentCatalog(payload: unknown): {
  tournaments: TournamentRef[];
  categories: Map<string, string>;
} {
  const root = payload && typeof payload === "object" ? payload as Row : {};
  const rows = root.data;
  if (root.error || !Array.isArray(rows)) throw new Error("Superbet tournament catalog has an unexpected shape");
  const tournaments: TournamentRef[] = [];
  const categories = new Map<string, string>();
  for (const category of rows) {
    if (!category || typeof category !== "object") continue;
    const categoryId = String(category.categoryId ?? "").trim();
    const categoryName = localName(category.localNames).toLowerCase();
    if (!categoryId || !ALLOWED_CATEGORIES.has(categoryName)) continue;
    categories.set(categoryId, categoryName);
    for (const competition of Array.isArray(category.competitions) ? category.competitions : []) {
      const id = String(competition?.tournamentId ?? "").trim();
      const name = localName(competition?.localNames);
      if (id && name) tournaments.push({ id, categoryId, categoryName, name });
    }
  }
  return {
    tournaments: [...new Map(tournaments.map((item) => [item.id, item])).values()],
    categories,
  };
}

export function parseEventList(payload: unknown): Row[] {
  if (payload && typeof payload === "object" && Array.isArray((payload as Row).events)) {
    return (payload as Row).events.filter((row: unknown) => row && typeof row === "object") as Row[];
  }
  throw new Error("Superbet events response has an unexpected shape");
}

export function normalizeFixture(
  event: Row,
  tournamentById: Map<string, TournamentRef>,
  now = Date.now(),
  horizonMs = 168 * 60 * 60 * 1000,
): SuperbetFixture | null {
  const raw = event?.fixture;
  if (!raw || typeof raw !== "object" || String(raw.sport_id) !== "2") return null;
  const id = String(event.event_id ?? "").trim();
  const categoryId = String(raw.category_id ?? "").trim();
  const tournamentId = String(raw.tournament_id ?? "").trim();
  const tournament = tournamentById.get(tournamentId);
  if (!/^\d+$/.test(id) || !tournament || tournament.categoryId !== categoryId) return null;
  const categoryName = tournament.categoryName.toLowerCase();
  if (!ALLOWED_CATEGORIES.has(categoryName)) return null;
  if (/(^|\b)(itf|futures?|utr|exhibition|legends?|friendly|showmatch)(\b|$)/i.test(tournament.name)) return null;

  const startValue = raw.utc_date ?? raw.event_date ?? "";
  const startText = String(startValue);
  const start = new Date(startText.includes("T") ? startText : startText.replace(" ", "T") + "Z");
  const startMs = start.getTime();
  if (!Number.isFinite(startMs) || startMs <= now || startMs > now + horizonMs) return null;

  const eventName = String(raw.event_name ?? "");
  const participants = eventName.split("·").map((name) => name.trim()).filter(Boolean);
  if (participants.length !== 2 || participants.some((name) => /[/,]|\b(doubles|debel)\b/i.test(name))) return null;
  const home = participants[0];
  const away = participants[1];
  if (!home || !away || normalizeName(home) === normalizeName(away)) return null;

  return {
    id,
    startDatetime: start.toISOString(),
    name: home + " - " + away,
    participants,
    home,
    away,
    categoryId,
    categoryName,
    tournamentId,
    tournamentName: tournament.name,
    raw,
  };
}

export function parseDetailedEvent(payload: unknown, eventId: string): Row {
  const events = parseEventList(payload);
  const event = events.find((row) => String(row.event_id) === eventId);
  if (!event) throw new Error("Superbet detail response did not contain event " + eventId);
  // An eligible fixture remains persistable when Superbet omits the markets field entirely.
  if (!Array.isArray(event.markets)) return { ...event, markets: [] };
  return event;
}

export function parseMarkets(payload: unknown, eventId: string): SuperbetMarket[] {
  const event = payload && typeof payload === "object" ? payload as Row : {};
  const rows = Array.isArray(event.markets) ? event.markets : null;
  if (!rows) throw new Error("Superbet event " + eventId + " has an unexpected markets shape");
  const result: SuperbetMarket[] = [];

  for (const market of rows) {
    if (!market || typeof market !== "object") continue;
    const marketTypeId = String(market.id ?? "").trim();
    if (!marketTypeId) continue;
    const oddsRows = Array.isArray(market.odds) ? market.odds : [];
    const byLine = new Map<string, Row[]>();
    for (const odd of oddsRows) {
      if (!odd || typeof odd !== "object") continue;
      const metadata = odd.metadata && typeof odd.metadata === "object" ? odd.metadata : {};
      const lineId = String(metadata.market_line_uuid ?? "default");
      const bucket = byLine.get(lineId) ?? [];
      bucket.push(odd);
      byLine.set(lineId, bucket);
    }

    for (const [lineId, lineOdds] of byLine) {
      const firstMetadata = lineOdds[0]?.metadata ?? {};
      const outcomes = lineOdds.map((odd) => {
        const metadata = odd.metadata && typeof odd.metadata === "object" ? odd.metadata : {};
        const status = odd.status == null ? null : String(odd.status);
        const price = numericOdds(odd.price);
        return {
          id: String(odd.uuid ?? "").trim(),
          name: String(metadata.info ?? metadata.name ?? metadata.code ?? "").trim(),
          odds: status === "1" && odd.display !== false && price !== null && price > 1 ? price : null,
          previousOdds: null,
          status,
          raw: odd,
        };
      }).filter((outcome) => outcome.id && outcome.name);

      if (!outcomes.length) continue;
      result.push({
        id: marketTypeId + ":" + lineId,
        marketTypeId,
        name: String(market.name ?? "Market " + marketTypeId),
        label: String(market.name ?? "").trim() || null,
        kind: String(market.metadata?.tags ?? "").trim() || null,
        specifiers: {
          market_line_uuid: lineId === "default" ? null : lineId,
          market_line_code: firstMetadata.market_line_code ?? null,
          special_bet_value: firstMetadata.special_bet_value ?? null,
          specifiers: firstMetadata.specifiers ?? {},
          market_tags: market.metadata?.tags ?? null,
        },
        outcomes,
        raw: market,
      });
    }
  }
  return result;
}

export function isAllowedCategoryName(value: unknown): boolean {
  return ALLOWED_CATEGORIES.has(String(value ?? "").trim().toLowerCase());
}


export function isValidSyncEventRef(value: unknown): value is Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Row;
  const id = String(row.event_id ?? "").trim();
  const categoryId = String(row.category_id ?? "").trim();
  const tournamentId = String(row.tournament_id ?? "").trim();
  const categoryName = String(row.category_name ?? "").trim().toLowerCase();
  const tournamentName = String(row.tournament_name ?? "").trim();
  return /^\d+$/.test(id) && /^\d+$/.test(categoryId) && /^\d+$/.test(tournamentId)
    && isAllowedCategoryName(categoryName) && Boolean(tournamentName);
}
