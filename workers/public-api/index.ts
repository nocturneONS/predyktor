import { filterApprovedMarkets, marketCatalogueOptionsFromEnv, type MarketCatalogueOptions } from "../shared/market-catalogue";

interface Env {
  TOTAL_GAMES_MIN_ODDS?: string;
  TOTAL_GAMES_MAX_ODDS?: string;
  PUBLIC_SNAPSHOTS?: R2Bucket;
}

interface OddsEvent {
  event_id: string;
  event_start: string;
  event_name: string;
  tournament_name: string;
  competition_label: string;
  tour?: string;
  category_id?: number;
  category_name?: string;
  home_player: string;
  away_player: string;
  odds: Record<string, {
    odds: number;
    previous_odds: number | null;
    updated_at: string;
    history: Array<{ odds: number; updated_at: string }>;
  }>;
}

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "Content-Type, If-None-Match",
  "access-control-max-age": "86400",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=30, stale-while-revalidate=60",
    },
  });
}

async function servePublicSnapshot(request: Request, env: Env, path: string): Promise<Response> {
  const bucket = env.PUBLIC_SNAPSHOTS;
  if (!bucket) return json({ error: "snapshot_storage_not_configured" }, 503);

  try {
    const manifestObject = await bucket.get("current/manifest.json");
    if (!manifestObject) return json({ error: "snapshot_not_published" }, 503);
    const manifestText = await manifestObject.text();
    const manifest = JSON.parse(manifestText) as {
      schema_version?: number;
      files?: { catalogue?: string; odds?: string };
    };

    let object: R2ObjectBody | null = null;
    let cacheControl = "public, max-age=5, stale-while-revalidate=15";
    if (path === "/snapshot/manifest") {
      object = await bucket.get("current/manifest.json");
    } else {
      const key = path === "/snapshot/odds/catalogue" ? manifest.files?.catalogue
        : path === "/snapshot/odds" ? manifest.files?.odds : undefined;
      if (!key || !key.startsWith("snapshots/") || key.includes("..")) {
        return json({ error: "snapshot_manifest_invalid" }, 502);
      }
      object = await bucket.get(key);
      cacheControl = "public, max-age=10, stale-while-revalidate=60";
    }
    if (!object) return json({ error: "snapshot_object_missing" }, 503);

    const etag = object.httpEtag;
    const requestedEtags = (request.headers.get("if-none-match") ?? "").split(",").map(value => value.trim());
    if (etag && (requestedEtags.includes(etag) || requestedEtags.includes("*"))) {
      return new Response(null, { status: 304, headers: { ...CORS_HEADERS, etag, "cache-control": cacheControl } });
    }
    return new Response(object.body, {
      headers: {
        ...CORS_HEADERS,
        "content-type": "application/json; charset=utf-8",
        "cache-control": cacheControl,
        ...(etag ? { etag } : {}),
      },
    });
  } catch (error) {
    console.error("PREDYKTOR snapshot read failed", error);
    return json({ error: "snapshot_read_failed" }, 503);
  }
}

function inferAllowedTour(event: Pick<OddsEvent, "tournament_name" | "competition_label">): { tour: string; category_id: number } | null {
  const normalize = (value: unknown) => String(value ?? "").normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
  const tournament = normalize(event.tournament_name);
  const label = normalize(event.competition_label);
  if (/(exhibition|exhib|legends|showmatch|friendly|ultimate tennis showdown)/.test(tournament + " " + label)) return null;
  let tour: string | null = null;
  if (tournament.includes("challenger") || tournament.startsWith("m atp chall")) tour = "CHALLENGER";
  else if (tournament.includes("wta 125") || tournament.startsWith("k wta")) tour = "WTA_125";
  else if (/^wta( |$)/.test(tournament)) tour = "WTA";
  else if (/^atp( |$)/.test(tournament)) tour = "ATP";
  else if (label.includes("challenger")) tour = "CHALLENGER";
  else if (["wta 125", "wta 125 x", "wta 125x", "wta125", "wta 125 k"].includes(label)) tour = "WTA_125";
  else if (label === "wta") tour = "WTA";
  else if (label === "atp") tour = "ATP";
  if (!tour) {
    const combined = tournament + " " + label;
    if (/\bwta finals?\b/.test(combined)) tour = "WTA";
    else if (/\batp finals?\b/.test(combined)) tour = "ATP";
    else if (/\b(australian open|roland garros|french open|wimbledon|us open)\b/.test(combined)) {
      tour = label.includes("wta") ? "WTA" : "ATP";
    }
  }
  if (!tour) return null;
  const category_id = tour === "CHALLENGER" ? 210 : tour === "WTA_125" ? 1238 : tour === "WTA" ? 399 : 396;
  return { tour, category_id };
}

function normalizePlayerName(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

export function normalizeSuperbetWinnerOutcomeName(value: unknown): string {
  return normalizePlayerName(value).replace(/\s+wygra\s*$/, "").trim();
}

export function sameCanonicalPlayer(observedName: unknown, canonicalName: unknown): boolean {
  const observed = normalizePlayerName(observedName).split(" ").filter(Boolean);
  const canonical = normalizePlayerName(canonicalName).split(" ").filter(Boolean);
  const full = observed.filter((token) => token.length > 1);
  const initials = observed.filter((token) => token.length === 1);
  // Provider feeds may abbreviate a canonical multi-part name (e.g. "Victor
  // Pagotto" for "Remondy Pagotto Victor Hugo"). Require at least two pieces
  // of evidence, and require every supplied token/initial to match uniquely.
  if (!canonical.length || !full.length || full.length + initials.length < 2) return false;
  const unmatched = [...canonical];
  for (const token of full) {
    const index = unmatched.indexOf(token);
    if (index < 0) return false;
    unmatched.splice(index, 1);
  }
  for (const initial of initials) {
    const index = unmatched.findIndex((token) => token.startsWith(initial));
    if (index < 0) return false;
    unmatched.splice(index, 1);
  }
  return true;
}

export function orientOddsToCanonicalPlayers(
  row: Pick<OddsEvent, "home_player" | "away_player" | "odds">,
  canonical: { home_player: string; away_player: string },
): OddsEvent["odds"] | null {
  const direct = sameCanonicalPlayer(row.home_player, canonical.home_player)
    && sameCanonicalPlayer(row.away_player, canonical.away_player);
  if (direct) return row.odds;
  const reversed = sameCanonicalPlayer(row.home_player, canonical.away_player)
    && sameCanonicalPlayer(row.away_player, canonical.home_player);
  if (!reversed) return null;
  return { "1": row.odds["2"], "2": row.odds["1"] };
}

function normalizeProviderRows(rows: OddsEvent[]): OddsEvent[] {
  return rows.flatMap((row) => {
    if (!row.home_player || !row.away_player) return [];
    const classification = inferAllowedTour(row);
    return classification ? [{ ...row, ...classification, category_name: classification.tour }] : [];
  });
}

export function buildOddsCatalogue(rows: Array<Record<string, any>>, options: MarketCatalogueOptions = {}): Array<Record<string, any>> {
  const events = new Map<string, any>();
  for (const row of rows as Array<Record<string, any>>) {
    const eventId = String(row.event_id);
    let event = events.get(eventId);
    if (!event) {
      const classification = inferAllowedTour({
        tournament_name: String(row.tournament_name ?? ''),
        competition_label: String(row.competition_label ?? ''),
      });
      if (!classification) continue;
      event = {
        event_id: eventId,
        event_start: row.event_start,
        event_name: String(row.home_player ?? '') + ' - ' + String(row.away_player ?? ''),
        home_player: String(row.home_player ?? ''),
        away_player: String(row.away_player ?? ''),
        participants: [String(row.home_player ?? ''), String(row.away_player ?? '')],
        tournament_name: String(row.tournament_name ?? ''),
        competition_label: String(row.competition_label ?? ''),
        status: String(row.event_status ?? 'scheduled'),
        metadata: row.event_metadata && typeof row.event_metadata === 'object' ? row.event_metadata : {},
        ...classification,
        category_name: classification.tour,
        bookmakers: {},
      };
      events.set(eventId, event);
    }
    // The catalogue is database-first: a base event row may intentionally
    // have no provider mapping yet. Keep the event, but do not invent a bookmaker.
    if (row.provider == null || String(row.provider).trim() === "") continue;
    const provider = String(row.provider);
    const specifiers = row.specifiers && typeof row.specifiers === "object" ? row.specifiers as Record<string, unknown> : {};
    const sourceKind = String(row.source_market_kind ?? "").toLowerCase();
    const marketDescriptor = `${sourceKind} ${String(row.market_name ?? "")} ${String(row.market_type_name ?? "")}`.toLocaleLowerCase("pl-PL");
    // Historical rows can retain an approval marker from an older classifier; do not
    // leak player-specific totals into the public match-total market.
    const playerSpecific = sourceKind.includes("player_total")
      || sourceKind.includes("player total")
      || marketDescriptor.includes("zakłady specjalne na zawodników")
      || ["gracz 1", "gracz 2", "player 1", "player 2", "zawodnik 1", "zawodnik 2"].some(part => marketDescriptor.includes(part))
      || specifiers.player != null;
    if (String(row.market_kind ?? "") === "total_games" && playerSpecific) continue;
    const bookmaker = event.bookmakers[provider] ?? (event.bookmakers[provider] = { markets: [] });
    if (row.provider_market_id == null) continue;
    let market = bookmaker.markets.find((item: any) => item.id === String(row.provider_market_id));
    if (!market) {
      market = {
        id: String(row.provider_market_id),
        market_type_id: row.market_type_id == null ? null : String(row.market_type_id),
        name: String(row.market_name ?? row.market_type_name ?? 'Market'),
        label: row.market_type_name == null ? null : String(row.market_type_name),
        kind: row.approved_market_kind == null ? (row.market_kind == null ? null : String(row.market_kind)) : String(row.approved_market_kind),
        source_market_kind: row.source_market_kind == null ? null : String(row.source_market_kind),
        specifiers: row.specifiers && typeof row.specifiers === 'object' ? row.specifiers : {},
        outcomes: [],
      };
      bookmaker.markets.push(market);
    }
    if (row.provider_outcome_id != null) {
      market.outcomes.push({
        id: String(row.provider_outcome_id),
        name: String(row.outcome_name ?? ''),
        odds: row.odds == null ? null : Number(row.odds),
        first_update_odds: row.first_update_odds == null ? null : Number(row.first_update_odds),
        previous_odds: row.previous_odds == null ? null : Number(row.previous_odds),
        status: row.display_status == null ? null : String(row.display_status),
        updated_at: row.updated_at ?? null,
        quote_name: row.outcome_long_name == null ? null : String(row.outcome_long_name),
        history: Array.isArray(row.history) ? row.history : [],
      });
    }
  }
  const output = [...events.values()].map((event) => {
    for (const [, bookmaker] of Object.entries(event.bookmakers) as Array<[string, any]>) {
      bookmaker.markets = filterApprovedMarkets(bookmaker.markets, options);
    }
    return event;
  }).sort((a, b) => new Date(a.event_start).getTime() - new Date(b.event_start).getTime());

  return output;
}

/**
 * Build the compact winner-odds payload consumed by the dashboard's match rows.
 * The public API Worker is an R2-only reader; this payload must be built from
 * the same canonical Neon rows as the market catalogue, never fetched back
 * from the retired /odds endpoint.
 */
function stableLine(value: unknown): string {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return "";
  const spec = value as Record<string, unknown>;
  const keys = ["line", "total", "points", "handicap", "special_bet_value", "line_value"];
  return JSON.stringify(Object.fromEntries(keys.filter(key => spec[key] != null).map(key => [key, String(spec[key]).replace(",", ".").trim()])));
}
function stableSelection(value: unknown): string {
  return String(value ?? "").normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\\s+/g, " ");
}
export function buildDroppingOddsSnapshot(catalogueEvents: Array<Record<string, any>>, now = new Date()): { count: number; events: any[] } {
  const events: any[] = [];
  for (const event of catalogueEvents) {
    const start = Date.parse(String(event.event_start ?? ""));
    if (!Number.isFinite(start) || start <= now.getTime() || String(event.status ?? "scheduled").toLowerCase() !== "scheduled") continue;
    const groups = new Map<string, { market: any; selection: string; providers: any[] }>();
    for (const [provider, bookmaker] of Object.entries(event.bookmakers ?? {}) as Array<[string, any]>) {
      for (const market of Array.isArray(bookmaker?.markets) ? bookmaker.markets : []) {
        const descriptor = [market.label, market.name, market.source_market_kind, market.kind]
          .filter(Boolean).join(" ").normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase();
        const kind = /(?:1st|first|1\\. set|pierwszy set).*?(?:handicap).*?(?:games|gemow|gemowy)/.test(descriptor)
          ? "first_set_game_handicap"
          : /(?:1st|first|1\\. set|pierwszy set).*?(?:total games|liczba gemow|suma gemow)/.test(descriptor)
            ? "first_set_total_games"
            : /(?:1st|first|1\\. set|pierwszy set).*?(?:winner|zwyciezca)/.test(descriptor)
              ? "first_set_winner"
              : /(?:game handicap|handicap games|handicap gemowy|handicap w gemach)/.test(descriptor)
                ? "game_handicap"
                : /(?:set handicap|handicap sets|handicap setowy)/.test(descriptor) || String(market.kind).toLowerCase() === "handicap"
                  ? "set_handicap"
                  : String(market.approved_market_kind ?? market.kind ?? market.source_market_kind ?? "").trim().toLowerCase();
        if (!kind) continue;
        const rawLine = stableLine(market.specifiers ?? {});
        const line = kind.includes("handicap") ? rawLine.replace(/([" :])-([0-9])/g, "$1$2") : rawLine;
        for (const outcome of Array.isArray(market.outcomes) ? market.outcomes : []) {
          const opening = Number(outcome.first_update_odds), current = Number(outcome.odds);
          if (!Number.isFinite(opening) || !Number.isFinite(current) || opening <= 1 || current <= 1 || current >= opening) continue;
          const drop = (opening-current)/opening*100;
          if (drop < 5) continue;
          let selection = stableSelection(outcome.quote_name ?? outcome.name);
          const rawSelection = String(outcome.quote_name ?? outcome.name ?? "");
          const handicap = rawSelection.match(/\\(([+-])\\s*(\\d+(?:[.,]\\d+)?)\\)\\s*$/);
          const playerSelection = rawSelection.replace(/\\s*\\([+-]\\s*\\d+(?:[.,]\\d+)?\\)\\s*$/, "");
          const handicapSuffix = handicap ? ":" + handicap[1] + handicap[2].replace(",", ".") : "";
          if (/^(over|o|powyzej|ponad)\\b/i.test(rawSelection)) selection = "over";
          else if (/^(under|u|ponizej|poniżej)\\b/i.test(rawSelection)) selection = "under";
          else if (sameCanonicalPlayer(playerSelection, event.home_player)) selection = "player_a" + handicapSuffix;
          else if (sameCanonicalPlayer(playerSelection, event.away_player)) selection = "player_b" + handicapSuffix;
          else selection = selection.replace(/\\s*[:–-]\\s*/g, ":");
          if (!selection) continue;
          const key = [kind,line,selection].join("|");
          const group = groups.get(key) ?? { market:{kind,name:market.label||market.name||kind,specifiers:market.specifiers??{}},selection,providers:[] };
          if (group.providers.some(item=>item.provider===provider)) continue;
          group.providers.push({provider,opening_odds:opening,current_odds:current,drop_pct:Number(drop.toFixed(2)),updated_at:outcome.updated_at??null});
          groups.set(key,group);
        }
      }
    }
    const qualifying=[...groups.values()].filter(g=>g.providers.length>=3).map(g=>({...g,providers:g.providers.sort((a,b)=>b.drop_pct-a.drop_pct)})).sort((a,b)=>b.providers[0].drop_pct-a.providers[0].drop_pct);
    if (!qualifying.length) continue;
    events.push({event_id:String(event.event_id),event_start:event.event_start,event_name:event.event_name,home_player:event.home_player,away_player:event.away_player,tournament_name:event.tournament_name,tour:event.tour,category_name:event.category_name,drops:qualifying.map(g=>({market:g.market,selection:g.selection,bookmaker_count:g.providers.length,best_drop:g.providers[0],bookmakers:g.providers}))});
  }
  return {count:events.length,events};
}

export function buildLiveOddsSnapshot(catalogueEvents: Array<Record<string, any>>): { count: number; events: any[] } {
  const events: any[] = [];
  for (const event of catalogueEvents) {
    const bookmakers: Record<string, { odds: Record<string, any> }> = {};
    for (const [provider, bookmaker] of Object.entries(event.bookmakers ?? {}) as Array<[string, any]>) {
      const markets = (Array.isArray(bookmaker.markets) ? bookmaker.markets : [])
        .filter((market: any) => String(market.kind ?? "") === "match_winner")
        .filter((market: any) => !/(?:przegra|1\s*[:/-]\\s*2|lose.{0,12}2\s*[:/-]\\s*1)/i.test(String(market.name ?? "")))
        .sort((a: any, b: any) => {
          const aPreferred = /krecz/i.test(String(a.name ?? "")) ? 0 : 1;
          const bPreferred = /krecz/i.test(String(b.name ?? "")) ? 0 : 1;
          return aPreferred - bPreferred;
        });
      for (const market of markets) {
        const sides: Record<string, any> = {};
        for (const outcome of Array.isArray(market.outcomes) ? market.outcomes : []) {
          const odds = Number(outcome.odds);
          if (!Number.isFinite(odds) || odds <= 1) continue;
          const observedName = normalizeSuperbetWinnerOutcomeName(outcome.quote_name ?? outcome.name);
          const isHome = sameCanonicalPlayer(observedName, event.home_player);
          const isAway = sameCanonicalPlayer(observedName, event.away_player);
          if (isHome === isAway) continue;
          const key = isHome ? "1" : "2";
          if (sides[key]) continue;
          sides[key] = {
            odds,
            first_update_odds: outcome.first_update_odds == null ? null : Number(outcome.first_update_odds),
            previous_odds: outcome.previous_odds == null ? null : Number(outcome.previous_odds),
            updated_at: outcome.updated_at ?? null,
            history: Array.isArray(outcome.history) ? outcome.history : [],
          };
        }
        if (Object.keys(sides).length) {
          bookmakers[provider] = { odds: sides };
          if (sides["1"] && sides["2"]) break;
        }
      }
    }
    if (Object.keys(bookmakers).length) {
      events.push({
        event_id: String(event.event_id),
        event_start: event.event_start,
        home_player: event.home_player,
        away_player: event.away_player,
        bookmakers,
      });
    }
  }
  return { count: events.length, events };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        service: "predyktor-public-api",
        status: "ok",
        data_source: "r2_json_snapshots",
        snapshots_enabled: Boolean(env.PUBLIC_SNAPSHOTS),
        database_access: false,
      });
    }

    if (request.method === "GET" && [
      "/snapshot/manifest",
      "/snapshot/odds",
      "/snapshot/odds/catalogue",
    ].includes(url.pathname)) {
      return servePublicSnapshot(request, env, url.pathname);
    }

    if (request.method === "GET" && url.pathname === "/snapshot/dropping-odds") {
      const bucket=env.PUBLIC_SNAPSHOTS;
      if(!bucket)return json({error:"snapshot_storage_not_configured"},503);
      try {
        const mo=await bucket.get("current/manifest.json");
        if(!mo)return json({error:"snapshot_not_published"},503);
        const manifest=JSON.parse(await mo.text()) as {files?:{catalogue?:string};published_at?:string};
        const key=manifest.files?.catalogue;
        if(!key||!key.startsWith("snapshots/")||key.includes(".."))return json({error:"snapshot_manifest_invalid"},502);
        const object=await bucket.get(key);
        if(!object)return json({error:"snapshot_object_missing"},503);
        const catalogue=JSON.parse(await object.text()) as {events?:Array<Record<string,any>>};
        const result=buildDroppingOddsSnapshot(Array.isArray(catalogue.events)?catalogue.events:[]);
        return json({generated_at:manifest.published_at??null,count:result.count,events:result.events});
      } catch(error) {
        console.error("PREDYKTOR dropping odds snapshot failed",error);
        return json({error:"dropping_odds_snapshot_failed"},503);
      }
    }

    if (request.method === "GET" && ["/odds", "/odds/catalogue"].includes(url.pathname)) {
      const replacement = url.pathname === "/odds" ? "/snapshot/odds" : "/snapshot/odds/catalogue";
      return json({
        error: "endpoint_retired",
        message: "Public API serves prepared JSON snapshots only.",
        replacement,
      }, 410);
    }

    return json({ error: "not_found" }, 404);
  },
};
