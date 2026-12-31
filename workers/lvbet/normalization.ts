export type Row = Record<string, any>;

export interface LvbetFixture {
  id: string;
  startDatetime: string;
  name: string;
  participants: string[];
  home: string;
  away: string;
  tournamentId: string | null;
  categoryId: string | null;
  raw: Row;
}

export interface LvbetMarket {
  id: string;
  marketTypeId: string | null;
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

export function normalizeName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function numericOdds(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function names(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => typeof item === "string" ? item.trim() :
    String((item as Row)?.name ?? (item as Row)?.label ?? "").trim()).filter(Boolean);
}

export function matchRejectionReasons(
  raw: Row,
  now = Date.now(),
  horizonMs = 168 * 60 * 60 * 1000,
): string[] {
  const reasons: string[] = [];
  const id = String(raw?.match_id ?? "").trim();
  const homeNames = names(raw?.home);
  const awayNames = names(raw?.away);
  const date = String(raw?.date ?? "").trim();
  const start = new Date(date);
  const state = raw?.state ?? {};
  if (!/^bc:[A-Za-z0-9_-]+$/.test(id)) reasons.push("invalid_match_id");
  if (homeNames.length !== 1) reasons.push("home_participant_count_not_one");
  if (awayNames.length !== 1) reasons.push("away_participant_count_not_one");
  if (!Number.isFinite(start.getTime())) reasons.push("invalid_date");
  if (!Array.isArray(raw?.sports_groups_ids)) reasons.push("missing_sports_groups_ids");
  if (state.is_pre !== true) reasons.push("not_prematch");
  if (state.is_live === true) reasons.push("live");
  if (String(state.status ?? "").toLowerCase() !== "open") reasons.push("status_not_open");
  if (homeNames.length === 1 && awayNames.length === 1) {
    const home = homeNames[0];
    const away = awayNames[0];
    if (!home || !away || home.includes("/") || away.includes("/")) reasons.push("invalid_or_doubles_participant");
    else if (normalizeName(home) === normalizeName(away)) reasons.push("same_participant");
  }
  if (Number.isFinite(start.getTime()) &&
      (start.getTime() <= now || start.getTime() > now + horizonMs)) {
    reasons.push("outside_upcoming_horizon");
  }
  return reasons;
}

export function normalizeMatch(raw: Row): LvbetFixture | null {
  const id = String(raw?.match_id ?? "").trim();
  const homeNames = names(raw?.home);
  const awayNames = names(raw?.away);
  const date = String(raw?.date ?? "").trim();
  const start = new Date(date);
  const state = raw?.state ?? {};
  if (!/^bc:[A-Za-z0-9_-]+$/.test(id) || homeNames.length !== 1 || awayNames.length !== 1 ||
      !Number.isFinite(start.getTime()) || !Array.isArray(raw?.sports_groups_ids) ||
      state.is_pre !== true || state.is_live === true || String(state.status ?? "").toLowerCase() !== "open") {
    return null;
  }
  const home = homeNames[0];
  const away = awayNames[0];
  if (!home || !away || home.includes("/") || away.includes("/") || normalizeName(home) === normalizeName(away)) return null;
  const groups = raw.sports_groups_ids.map((value: unknown) => String(value));
  return {
    id,
    startDatetime: start.toISOString(),
    name: `${home} - ${away}`,
    participants: [home, away],
    home,
    away,
    categoryId: groups.length > 1 ? groups[1] : null,
    tournamentId: groups.length > 2 ? groups[groups.length - 1] : null,
    raw,
  };
}

export function parseMatches(payload: unknown): Row[] {
  if (Array.isArray(payload)) return payload.filter((row) => row && typeof row === "object") as Row[];
  if (payload && typeof payload === "object" && Array.isArray((payload as Row).matches)) {
    return (payload as Row).matches.filter((row: unknown) => row && typeof row === "object");
  }
  throw new Error("LVBet matches response has an unexpected shape");
}

export function parseMarkets(payload: unknown, matchId: string): LvbetMarket[] {
  let rows: unknown[] = [];
  if (Array.isArray(payload)) rows = payload;
  else if (payload && typeof payload === "object") {
    const object = payload as Row;
    for (const key of ["markets", "items", "data"]) {
      if (Array.isArray(object[key])) { rows = object[key]; break; }
    }
  }
  if (!rows.length && !Array.isArray(payload) && !(payload && typeof payload === "object" &&
      ["markets", "items", "data"].some((key) => Array.isArray((payload as Row)[key])))) {
    throw new Error(`LVBet markets response has an unexpected shape for ${matchId}`);
  }
  return rows.filter((row): row is Row => !!row && typeof row === "object").map((market) => {
    const id = String(market.market_id ?? market.id ?? "").trim();
    if (!id) return null;
    const selections = Array.isArray(market.selections) ? market.selections : [];
    return {
      id,
      marketTypeId: market.markets_class_id == null ? null : String(market.markets_class_id),
      name: String(market.name ?? market.label ?? "Unknown market"),
      label: market.label == null ? null : String(market.label),
      kind: market.markets_group?.name == null ? null : String(market.markets_group.name),
      specifiers: {
        line: market.line ?? null,
        primary_column: market.primary_column ?? null,
        markets_group_id: market.markets_group?.markets_group_id ?? null,
        sports_group_id: market.markets_group?.sports_group_id ?? null,
      },
      outcomes: selections.map((selection: Row) => ({
        id: String(selection.selection_id ?? selection.id ?? "").trim(),
        name: String(selection.name ?? selection.label ?? "").trim(),
        odds: numericOdds(selection.rate?.decimal),
        previousOdds: numericOdds(selection.rate?.previous_decimal ?? selection.previous_rate?.decimal),
        status: selection.status == null ? null : String(selection.status),
        raw: selection,
      })).filter((selection: { id: string; name: string }) => selection.id && selection.name),
      raw: market,
    } as LvbetMarket;
  }).filter((market): market is LvbetMarket => market !== null);
}

export function isAllowedLvbetCompetition(categoryName: unknown, tournamentName: unknown): boolean {
  const normalize = (value: unknown) => String(value ?? "").normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
  const category = normalize(categoryName);
  const tournament = normalize(tournamentName);
  const excluded = /(^| )(itf|futures?|utr|exhibition|exhibitions|legends?|friendly|showmatch)( |$)/;
  if (excluded.test(category) || excluded.test(tournament)) return false;
  const allowedCategories = new Set(["atp", "wta", "wta 125", "wta125", "wta 125 x", "wta 125x", "challenger", "atp challenger", "atp challenger tour"]);
  if (allowedCategories.has(category) || /(^| )united cup( |$)/.test(category + " " + tournament)) return true;
  if (/(^| )challenger( |$)/.test(tournament) || tournament.startsWith("m atp chall")) return true;
  if (/^(wta|k wta)( |$)/.test(tournament) || tournament.startsWith("k wta ")) return true;
  if (/^atp( |$)/.test(tournament)) return true;
  return false;
}

export function isUpcomingFixture(fixture: LvbetFixture, now = Date.now(), horizonMs = 168 * 60 * 60 * 1000): boolean {
  const start = new Date(fixture.startDatetime).getTime();
  return Number.isFinite(start) && start > now && start <= now + horizonMs;
}

export function collectGroupIds(fixtures: LvbetFixture[]): string[] {
  return [...new Set(fixtures.flatMap((fixture) =>
    (Array.isArray(fixture.raw.sports_groups_ids) ? fixture.raw.sports_groups_ids : []).map((id: unknown) => String(id))
  ))];
}

export function parseSportsGroups(payload: unknown): Map<string, string> {
  const rows = Array.isArray(payload) ? payload :
    payload && typeof payload === "object" && Array.isArray((payload as Row).sports_groups)
      ? (payload as Row).sports_groups : [];
  const result = new Map<string, string>();
  for (const row of rows as Row[]) {
    const id = row?.sports_group_id ?? row?.id;
    const name = row?.name ?? row?.label;
    if (id != null && name != null) result.set(String(id), String(name));
  }
  return result;
}
