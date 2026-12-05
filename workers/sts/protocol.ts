export const STS_INDEX_SOCKET_URL = "https://www.sts.pl/sbk/api/sbk";

export type StsFrameSummary = {
  index: number;
  bytes: number;
  json: boolean;
  ndjson_lines: number;
  top_level_keys: string[];
  nested_keys: Record<string, string[]>;
  sport_tree: Array<{ path: string; keys: string[] }>;
  sport_catalog: Array<{ sport_id: string; categories: Array<{ category_id: string; tournament_ids: string[]; event_ids: string[]; sample_events: string[] }> }>;
  event_details: Array<{ sport_id: string; category_id: string; tournament_id: string; event_id: string; home: string | null; away: string | null; start_time: string | null }>;
  market_ids: string[];
  sample: string;
};

export function buildIndexSubscription(): string {
  return JSON.stringify({ t: 1, u: [{ s: "i_pl", n: 0 }] });
}

/** Build the observed event-detail channels (event IDs already include the leading f). */
export function buildEventDetailSubscription(eventIds: string[]): string {
  if (eventIds.length < 1 || eventIds.length > 5) {
    throw new Error("event_ids must contain between 1 and 5 event IDs");
  }
  if (eventIds.some((id) => !/^f\\d{5,}$/.test(id))) {
    throw new Error("event_ids must be STS event IDs such as f3864378");
  }
  return JSON.stringify({ t: 1, u: eventIds.map((id) => ({ s: "f_" + id + "_pl", n: 0 })) });
}

/**
 * Mirrors the non-runtime-managed headers observed in Chrome's successful
 * STS WebSocket handshake. Sec-WebSocket-* headers are intentionally omitted:
 * the Workers runtime owns the WebSocket handshake fields and negotiation.
 */
export function buildStsHandshakeHeaders(userAgent: string): Record<string, string> {
  return {
    Upgrade: "websocket",
    Origin: "https://www.sts.pl",
    Pragma: "no-cache",
    "Sec-GPC": "1",
    "User-Agent": userAgent,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function collectSportTree(root: Record<string, unknown>): Array<{ path: string; keys: string[] }> {
  const result: Array<{ path: string; keys: string[] }> = [];
  const visit = (value: unknown, path: string, depth: number) => {
    if (depth > 5 || result.length >= 100) return;
    const object = record(value);
    if (!object) return;
    const keys = Object.keys(object);
    result.push({ path, keys: keys.slice(0, 100) });
    for (const key of keys) {
      if (["S", "C", "T"].includes(key) || path.endsWith(".S") || path.endsWith(".C")) {
        visit(object[key], path ? path + "." + key : key, depth + 1);
      }
    }
  };
  visit(root.B, "B", 0);
  return result;
}

export function summarizeFrame(text: string, index: number): StsFrameSummary {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const parsedLines: Record<string, unknown>[] = [];
  let allJson = lines.length > 0;
  for (const line of lines) {
    try {
      const parsed = record(JSON.parse(line));
      if (parsed) parsedLines.push(parsed);
      else allJson = false;
    } catch {
      allJson = false;
    }
  }

  const topLevelKeys = [...new Set(parsedLines.flatMap((item) => Object.keys(item)))];
  const nestedKeys: Record<string, string[]> = {};
  const sportTree: Array<{ path: string; keys: string[] }> = [];
  const sportCatalog: StsFrameSummary["sport_catalog"] = [];
  const eventDetails: StsFrameSummary["event_details"] = [];
  const marketIds = new Set<string>();
  for (const item of parsedLines) {
    for (const key of ["B", "P", "Y", "t", "u"]) {
      const value = record(item[key]);
      if (value) nestedKeys[key] = [...new Set([...(nestedKeys[key] ?? []), ...Object.keys(value)])].slice(0, 100);
    }
    sportTree.push(...collectSportTree(item));
    const prices = record(item.P);
    if (prices) for (const marketId of Object.keys(prices)) marketIds.add(marketId);
    const board = record(item.B);
    const sports = record(board?.S);
    if (sports) {
      for (const [sportId, sportValue] of Object.entries(sports)) {
        const sport = record(sportValue);
        const categories = record(sport?.C);
        if (!categories) continue;
        const categoryRows: StsFrameSummary["sport_catalog"][number]["categories"] = [];
        for (const [categoryId, categoryValue] of Object.entries(categories)) {
          const category = record(categoryValue);
          const tournaments = record(category?.T);
          if (!tournaments) continue;
          const tournamentIds: string[] = [];
          const eventIds: string[] = [];
          const sampleEvents: string[] = [];
          for (const [tournamentId, tournamentValue] of Object.entries(tournaments)) {
            tournamentIds.push(tournamentId);
            const tournament = record(tournamentValue);
            const fixtures = record(tournament?.FX);
            if (!fixtures) continue;
            for (const [eventId, eventValue] of Object.entries(fixtures)) {
              eventIds.push(eventId);
              const event = record(eventValue);
              const home = record(event?.H)?.n;
              const away = record(event?.A)?.n;
              const startTime = record(event?.pr)?.t ?? event?.t;
              eventDetails.push({ sport_id: sportId, category_id: categoryId, tournament_id: tournamentId, event_id: eventId, home: typeof home === "string" ? home : null, away: typeof away === "string" ? away : null, start_time: typeof startTime === "string" ? startTime : null });
              if (typeof home === "string" || typeof away === "string") {
                sampleEvents.push(String(home ?? "?") + " — " + String(away ?? "?"));
              }
              if (eventIds.length >= 30) break;
            }
            if (eventIds.length >= 30) break;
          }
          categoryRows.push({ category_id: categoryId, tournament_ids: tournamentIds.slice(0, 30), event_ids: eventIds.slice(0, 30), sample_events: sampleEvents.slice(0, 10) });
        }
        sportCatalog.push({ sport_id: sportId, categories: categoryRows.slice(0, 50) });
      }
    }
  }

  return {
    index,
    bytes: new TextEncoder().encode(text).byteLength,
    json: allJson,
    ndjson_lines: lines.length,
    top_level_keys: topLevelKeys.slice(0, 30),
    nested_keys: nestedKeys,
    sport_tree: sportTree.slice(0, 100),
    sport_catalog: sportCatalog.slice(0, 100),
    event_details: eventDetails.slice(0, 100),
    market_ids: [...marketIds].slice(0, 100),
    sample: text.slice(0, 1200),
  };
}
