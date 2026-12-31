import {
  decodeProtobuf, decodeFixed64Double, tryDecodeString,
  type ProtoFields, type ProtoValue, type GrpcFrame,
} from "./protobuf";

export type Row = Record<string, unknown>;

export interface BetclicMatch {
  id: string;
  name: string;
  startDatetime: string;
  /** Legacy compatibility field; Betclic field 6 is not match LIVE status. */
  isLive: boolean;
  liveStream: boolean | null;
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
  // Betclic protobuf field 6 describes live-stream availability, not whether play has started.
  const liveStreamValue = integer(fields, 6);
  const liveStream = liveStreamValue === null ? null : liveStreamValue !== 0;
  const isLive = false;

  return {
    id,
    name: home + " - " + away,
    startDatetime,
    isLive,
    liveStream,
    competitionId,
    competitionName,
    home,
    away,
    participants: [home, away],
    raw: { id, raw_name: rawName, competition_id: competitionId, competition_name: competitionName, live_stream: liveStream },
  };
}

export function parseMatchesResponse(frames: GrpcFrame[]): { matches: BetclicMatch[]; total: number | null; rawCount: number } {
  const matches = new Map<string, BetclicMatch>();
  let total: number | null = null;
  let rawCount = 0;
  for (const frame of frames) {
    if ((frame.flags & 0x80) !== 0) continue;
    const root = decodeAt(frame.data, "response.root");
    const count = integer(root, 5);
    if (count !== null) total = count;
    for (const wrapperData of nested(root, 1)) {
      const wrapper = decodeAt(wrapperData, "response.wrapper.field1");
      for (const matchData of nested(wrapper, 3)) {
        rawCount++;
        const match = parseMatchMessage(matchData);
        if (match) matches.set(match.id, match);
      }
    }
  }
  return { matches: [...matches.values()], total, rawCount };
}

export type BetclicOutright = { id: string; name: string; startDatetime: string; competitionName: string };
/** Ta sama odpowiedź co lista meczów, ale bez wymagania dwóch stron. */
export function parseOutrightsResponse(frames: GrpcFrame[]): { events: BetclicOutright[]; rawCount: number } {
  const events: BetclicOutright[] = []; let rawCount = 0;
  for (const frame of frames) {
    if ((frame.flags & 0x80) !== 0) continue;
    for (const w of nested(decodeAt(frame.data, "response.root"), 1)) for (const m of nested(decodeAt(w, "response.wrapper.field1"), 3)) {
      rawCount++; const f = decodeProtobuf(m), id = idString(f, 1), start = parseDate(text(f, [3])), c = nested(f, 8)[0], competition = c ? text(decodeProtobuf(c), [2, 3]) : null;
      if (id && start) events.push({ id, name: (text(f, [2]) ?? "").trim(), startDatetime: start, competitionName: competition ?? "" });
    }
  }
  return { events, rawCount };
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

function extractSelections(marketData: Uint8Array, depth = 0, context = "market", signed = false): BetclicSelection[] {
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
    for (const subMarket of nested(fields, 13)) result.push(...extractSelections(subMarket, depth + 1, context + ".submarket", signed));
  }
  // Identyfikator z nazwy gubi znak ("+2,5" i "-2,5"). signed zachowuje obie strony handicapu (NBA).
  return [...new Map(result.map(selection => [signed ? selection.id + "|" + selection.name : selection.id, selection])).values()];
}

function marketIdentity(name: string, outcomes: BetclicSelection[]): { id: string; kind: string; specifiers: Row } {
  const key = slug(name);
  if (key === "zwyciezca-meczu") return { id: "match_winner", kind: "winner", specifiers: {} };
  if (key === "aczna-liczba-gemow" || key === "laczna-liczba-gemow") return { id: "total_games", kind: "total", specifiers: {} };
  if (key.includes("suma-gemow")) {
    return { id: "player_total_games", kind: "player_total", specifiers: { player: name.replace(/\s+suma gemów$/i, "").trim() } };
  }
  if (key.includes("parzysta-nieparzysta")) return { id: "total_games_odd_even", kind: "odd_even", specifiers: {} };
  if (key === "handicap-w-gemach") return { id: "games_handicap", kind: "handicap", specifiers: {} };
  if (key === "handicap-setowy") return { id: "sets_handicap", kind: "handicap", specifiers: {} };
  if (key === "wynik-w-setach") return { id: "exact_set_score", kind: "correct_score", specifiers: {} };
  if (key === "zwyciezca-seta") return { id: "set_winner", kind: "winner", specifiers: {} };
  if (key === "liczba-setow") {
    const hasLine = outcomes.some(outcome => /^(powyżej|poniżej)\s+\d+(?:[,.]\d+)?$/i.test(outcome.name));
    return { id: hasLine ? "total_sets" : "total_sets_exact", kind: hasLine ? "total" : "result", specifiers: {} };
  }
  if (key.startsWith("dok-adny-wynik") || key.startsWith("dokladny-wynik")) return { id: "set_correct_score", kind: "other", specifiers: {} };
  if (key.includes("wygra") && key.includes("zwyciezca-meczu")) return { id: "set_match_winner_combo", kind: "combination", specifiers: {} };
  if (key.endsWith("wygra-seta")) {
    return { id: "player_to_win_set", kind: "player_prop", specifiers: { player: name.replace(/\s+wygra seta$/i, "").trim() } };
  }
  return { id: "other:" + key, kind: "other", specifiers: {} };
}

function splitLineMarket(market: BetclicMarket): BetclicMarket[] {
  const totalTypes = new Set(["total_games", "player_total_games", "total_sets"]);
  const handicapTypes = new Set(["games_handicap", "sets_handicap"]);
  const groups = new Map<string, BetclicSelection[]>();

  if (totalTypes.has(market.marketTypeId)) {
    for (const outcome of market.outcomes) {
      const match = /^(Powyżej|Poniżej)\s+(\d+(?:[,.]\d+)?)$/i.exec(outcome.name);
      if (!match) continue;
      const line = String(Number(match[2].replace(",", ".")));
      const bucket = groups.get(line) ?? [];
      bucket.push(outcome);
      groups.set(line, bucket);
    }
  } else if (handicapTypes.has(market.marketTypeId)) {
    for (const outcome of market.outcomes) {
      const match = /^(.+?)\s*\(([+-]?\d+(?:[,.]\d+)?)\)$/.exec(outcome.name);
      if (!match) continue;
      const line = String(Math.abs(Number(match[2].replace(",", "."))));
      const bucket = groups.get(line) ?? [];
      bucket.push(outcome);
      groups.set(line, bucket);
    }
  }

  if (!groups.size) return [market];
  return [...groups.entries()].map(([line, outcomes]) => ({
    ...market,
    id: market.id + ":line=" + line,
    specifiers: { ...market.specifiers, line },
    outcomes,
    raw: { ...market.raw, line },
  }));
}

export interface BetclicMarketQueryResult { marketCode: string; markets: BetclicMarket[]; error?: string; }

export function normalizeBetclicMarkets(results: BetclicMarketQueryResult[]): BetclicMarket[] {
  const merged = new Map<string, BetclicMarket>();
  for (const result of results) {
    if (result.error) throw new Error("Betclic market category " + result.marketCode + " failed: " + result.error);
    for (const source of result.markets) {
      for (const market of splitLineMarket(source)) {
        const line = typeof market.specifiers.line === "string" ? market.specifiers.line : null;
        const outcomeSignature = market.outcomes.map(outcome => outcome.id).sort().join(",");
        const stableId = "betclic:" + market.marketTypeId + ":" + slug(market.name) + ":" + (line ? "line=" + line : outcomeSignature || "default");
        const requestedCodes = Array.isArray(market.specifiers.requested_market_codes)
          ? market.specifiers.requested_market_codes.map(String)
          : [result.marketCode];
        const normalized: BetclicMarket = {
          ...market,
          id: stableId,
          specifiers: { ...market.specifiers, requested_market_codes: [...new Set([...requestedCodes, result.marketCode])] },
          raw: { ...market.raw, source_market_id: source.id, source_market_code: result.marketCode },
        };
        const previous = merged.get(stableId);
        if (!previous) {
          merged.set(stableId, normalized);
          continue;
        }
        const outcomes = new Map(previous.outcomes.map(outcome => [outcome.id, outcome]));
        for (const outcome of normalized.outcomes) {
          const existing = outcomes.get(outcome.id);
          if (!existing || (existing.odds === null && outcome.odds !== null)) outcomes.set(outcome.id, outcome);
        }
        merged.set(stableId, {
          ...previous,
          specifiers: {
            ...previous.specifiers,
            requested_market_codes: [...new Set([
              ...(Array.isArray(previous.specifiers.requested_market_codes) ? previous.specifiers.requested_market_codes.map(String) : []),
              result.marketCode,
            ])],
          },
          outcomes: [...outcomes.values()],
          raw: { ...previous.raw, merged_source_market_codes: [...new Set([
            ...(Array.isArray(previous.raw.merged_source_market_codes) ? previous.raw.merged_source_market_codes.map(String) : []),
            result.marketCode,
          ])] },
        });
      }
    }
  }
  return [...merged.values()];
}

export function parseMatchDetailResponse(frames: GrpcFrame[], requestedMarketCode: string, signed = false): BetclicMarket[] {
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
              selections = extractSelections(marketData, 0, "response.market[" + name + "]", signed);
            } catch (error) {
              if (!firstDecodeError) firstDecodeError = error instanceof Error ? error.message : String(error);
              continue;
            }
            if (!selections.length) continue;
            const marketId = requestedMarketCode + ":" + String(index++) + ":" + slug(name);
            const identity = marketIdentity(name, selections);
            const suspended = integer(marketFields, 9) === 3;
            const outcomes = selections.map(selection => ({
              ...selection,
              odds: suspended ? null : selection.odds,
              status: suspended ? "suspended" : selection.status,
            }));
            markets.set(marketId, {
              id: marketId,
              marketTypeId: identity.id,
              name,
              label: name,
              kind: identity.kind,
              specifiers: { requested_market_code: requestedMarketCode, ...identity.specifiers },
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

export function filterPrematch(matches: BetclicMatch[], now = Date.now(), horizonHours = 168): BetclicMatch[] {
  const horizon = Math.min(168, Number.isFinite(horizonHours) ? Math.max(1, horizonHours) : 168) * 60 * 60 * 1000;
  return matches.filter(match => {
    const start = Date.parse(match.startDatetime);
    return Number.isFinite(start) && start > now && start <= now + horizon;
  }).sort((a, b) => a.startDatetime.localeCompare(b.startDatetime));
}


export function inferCompetitionCategory(value: string | null): "ATP" | "WTA" | "WTA_125" | "CHALLENGER" | "ITF" | "TENNIS" {
  const name = String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (name.includes("itf")) return "ITF";
  if (name.includes("challenger")) return "CHALLENGER";
  if (/\bwta[\s-]*125x?\b/.test(name)) return "WTA_125";
  if (name.startsWith("wta") || name.includes(" wta ")) return "WTA";
  if (name.startsWith("atp") || name.includes(" atp ")) return "ATP";
  return "TENNIS";
}

export function isAllowedTour(match: BetclicMatch): boolean {
  const name = String(match.competitionName ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  // Explicitly exclude formats outside the supported tournament circuit.
  if (/(^|\b)(exhibition|exhib|legends?|showmatch|friendly|futures?|utr)(\b|$)/.test(name)) return false;

  // Grand Slams and season-ending championships are full professional tour events.
  // Their names often do not contain ATP/WTA, so they must not depend on category inference.
  const majorEvents = [
    /\bunited cup\b/,
    /\baustralian open\b/,
    /\broland garros\b/,
    /\bfrench open\b/,
    /\bwimbledon\b/,
    /\bus open\b/,
    /\batp finals\b/,
    /\bwta finals\b/,
  ];
  if (majorEvents.some(pattern => pattern.test(name))) return true;

  return ["ATP", "WTA", "WTA_125", "CHALLENGER"].includes(inferCompetitionCategory(match.competitionName));
}
