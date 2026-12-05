import {
  decodeProtobuf, decodeFixed64Double, tryDecodeString,
  type ProtoFields, type ProtoValue, type GrpcFrame,
} from "./protobuf";

export type Row = Record<string, unknown>;

export interface BetclicMatch {
  id: string;
  name: string;
  startDatetime: string;
  isLive: boolean;
  competitionId: string | null;
  competitionName: string | null;
  home: string;
  away: string;
  participants: string[];
  raw: Row;
}

export interface BetclicSelection {
  id: string;
  name: string;
  odds: number | null;
  status: string;
  raw: Row;
}

export interface BetclicMarket {
  id: string;
  marketTypeId: string;
  name: string;
  label: string;
  kind: string | null;
  specifiers: Row;
  outcomes: BetclicSelection[];
  raw: Row;
}

function values(fields: ProtoFields, number: number): ProtoValue[] {
  return fields.get(number) ?? [];
}
function bytes(value: ProtoValue | undefined): Uint8Array | null {
  return value instanceof Uint8Array ? value : null;
}
function text(fields: ProtoFields, numbers: number[]): string | null {
  for (const number of numbers) {
    for (const value of values(fields, number)) {
      const decoded = tryDecodeString(value);
      if (decoded) return decoded.trim();
    }
  }
  return null;
}
function integer(fields: ProtoFields, number: number): number | null {
  const value = values(fields, number)[0];
  return typeof value === "number" ? value : typeof value === "bigint" && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}
function idString(fields: ProtoFields, number: number): string | null {
  const value = values(fields, number)[0];
  return typeof value === "number" || typeof value === "bigint" ? String(value) : null;
}
function nested(fields: ProtoFields, number: number): Uint8Array[] {
  return values(fields, number).filter((value): value is Uint8Array => value instanceof Uint8Array);
}
function parseDate(value: string | null): string | null {
  if (!value) return null;
  const source = /^\d{4}-\d\d-\d\d \d\d:\d\d/.test(value) ? value.replace(" ", "T") + "Z" : value;
  const timestamp = Date.parse(source);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}
function slug(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "unknown";
}

export function parseMatchMessage(data: Uint8Array): BetclicMatch | null {
  const fields = decodeProtobuf(data);
  const id = idString(fields, 1);
  if (!id) return null;

  const teams: string[] = [];
  for (const teamData of nested(fields, 12)) {
    const team = decodeProtobuf(teamData);
    const name = text(team, [3, 2, 1]);
    if (name) teams.push(name);
  }
  const rawName = text(fields, [2]) ?? "";
  let home = teams[0] ?? "";
  let away = teams[1] ?? "";
  if ((!home || !away) && rawName) {
    const split = rawName.split(/\s+(?:-|–|—|vs\.?)\s+/i).map(item => item.trim()).filter(Boolean);
    if (split.length === 2) {
      home ||= split[0];
      away ||= split[1];
    }
  }
  if (!home || !away || home === away || /[/,]|\b(doubles|debel)\b/i.test(home + " " + away)) return null;

  const startDatetime = parseDate(text(fields, [3]));
  if (!startDatetime) return null;
  const competitionData = nested(fields, 8)[0];
  const competition = competitionData ? decodeProtobuf(competitionData) : new Map<number, ProtoValue[]>();
  const competitionId = idString(competition, 1);
  const competitionName = text(competition, [2, 3]);
  const isLive = integer(fields, 6) !== null && integer(fields, 6) !== 0;

  return {
    id,
    name: home + " - " + away,
    startDatetime,
    isLive,
    competitionId,
    competitionName,
    home,
    away,
    participants: [home, away],
    raw: { id, raw_name: rawName, competition_id: competitionId, competition_name: competitionName },
  };
}

export function parseMatchesResponse(frames: GrpcFrame[]): { matches: BetclicMatch[]; total: number | null } {
  const matches = new Map<string, BetclicMatch>();
  let total: number | null = null;
  for (const frame of frames) {
    if ((frame.flags & 0x80) !== 0) continue;
    const root = decodeAt(frame.data, "response.root");
    const count = integer(root, 5);
    if (count !== null) total = count;
    for (const wrapperData of nested(root, 1)) {
      const wrapper = decodeAt(wrapperData, "response.wrapper.field1");
      for (const matchData of nested(wrapper, 3)) {
        const match = parseMatchMessage(matchData);
        if (match) matches.set(match.id, match);
      }
    }
  }
  return { matches: [...matches.values()], total };
}

function decodeAt(data: Uint8Array, context: string): ProtoFields {
  try {
    return decodeProtobuf(data);
  } catch (error) {
    throw new Error(context + ": " + (error instanceof Error ? error.message : String(error)));
  }
}

function tryDecodeAt(data: Uint8Array, context: string): ProtoFields | null {
  try { return decodeAt(data, context); } catch { return null; }
}

function parseSelection(data: Uint8Array, context = "selection"): BetclicSelection | null {
  const fields = decodeAt(data, context);
  const name = text(fields, [10, 11, 2, 3]);
  const rawOdds = decodeFixed64Double(values(fields, 12)[0]);
  if (!name) return null;
  const odds = rawOdds !== null && rawOdds > 1 && rawOdds < 10000 ? Math.round(rawOdds * 10000) / 10000 : null;
  return { id: slug(name), name, odds, status: odds === null ? "suspended_or_unavailable" : "active", raw: { name, odds: rawOdds } };
}

function extractSelections(marketData: Uint8Array, depth = 0, context = "market"): BetclicSelection[] {
  if (depth > 4) return [];
  const fields = decodeAt(marketData, context + ".fields");
  const result: BetclicSelection[] = [];

  for (const selectionData of nested(fields, 16)) {
    const selection = parseSelection(selectionData, context + ".selection");
    if (selection) result.push(selection);
  }

  if (!result.length) {
    for (const groupData of nested(fields, 10)) {
      const group = decodeAt(groupData, context + ".group");
      for (const itemData of nested(group, 1)) {
        const item = decodeAt(itemData, context + ".item");
        const subItems = nested(item, 1);
        if (subItems.length) {
          for (const subData of subItems) {
            const selection = parseSelection(subData, context + ".sub-selection");
            if (selection) result.push(selection);
          }
        } else {
          const selection = parseSelection(itemData, context + ".item-selection");
          if (selection) result.push(selection);
        }
      }
    }
  }

  if (!result.length) {
    for (const subMarket of nested(fields, 13)) result.push(...extractSelections(subMarket, depth + 1, context + ".submarket"));
  }
  return [...new Map(result.map(selection => [selection.id, selection])).values()];
}

export function parseMatchDetailResponse(frames: GrpcFrame[], requestedMarketCode: string): BetclicMarket[] {
  const markets = new Map<string, BetclicMarket>();
  let firstDecodeError: string | null = null;
  for (const frame of frames) {
    if ((frame.flags & 0x80) !== 0) continue;
    const root = decodeAt(frame.data, "response.root");
    for (const wrapperData of nested(root, 1)) {
      const wrapper = tryDecodeAt(wrapperData, "response.wrapper.field1");
      if (!wrapper) continue;
      for (const matchData of nested(wrapper, 1)) {
        const match = tryDecodeAt(matchData, "response.match.field1");
        if (!match) continue;
        let index = 0;
        for (const wrapperData2 of nested(match, 11)) {
          const marketWrapper = tryDecodeAt(wrapperData2, "response.match.market.field11");
          if (!marketWrapper) continue;
          const marketSources = [...nested(marketWrapper, 3), ...nested(marketWrapper, 1)];
          for (const marketData of marketSources) {
            const marketFields = tryDecodeAt(marketData, "response.market.source");
            if (!marketFields) {
              if (!firstDecodeError) {
                try { decodeAt(marketData, "response.market.source"); } catch (error) {
                  firstDecodeError = error instanceof Error ? error.message : String(error);
                }
              }
              continue;
            }
            const name = text(marketFields, [2, 3]);
            if (!name) continue;
            let selections: BetclicSelection[];
            try {
              selections = extractSelections(marketData, 0, "response.market[" + name + "]");
            } catch (error) {
              if (!firstDecodeError) firstDecodeError = error instanceof Error ? error.message : String(error);
              continue;
            }
            if (!selections.length) continue;
            const marketId = requestedMarketCode + ":" + String(index++) + ":" + slug(name);
            const suspended = integer(marketFields, 9) === 3;
            const outcomes = selections.map(selection => ({
              ...selection,
              odds: suspended ? null : selection.odds,
              status: suspended ? "suspended" : selection.status,
            }));
            markets.set(marketId, {
              id: marketId,
              marketTypeId: requestedMarketCode,
              name,
              label: name,
              kind: null,
              specifiers: { requested_market_code: requestedMarketCode },
              outcomes,
              raw: { requested_market_code: requestedMarketCode, source_market_name: name },
            });
          }
        }
      }
    }
  }
  if (!markets.size && firstDecodeError) throw new Error(firstDecodeError);
  return [...markets.values()];
}

export function filterPrematch(matches: BetclicMatch[], now = Date.now(), horizonHours = 48): BetclicMatch[] {
  const horizon = Math.max(1, Math.min(168, horizonHours)) * 60 * 60 * 1000;
  return matches.filter(match => {
    const start = Date.parse(match.startDatetime);
    return !match.isLive && start >= now && start <= now + horizon;
  }).sort((a, b) => a.startDatetime.localeCompare(b.startDatetime));
}
