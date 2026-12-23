import {
  assertGrpcStatus, concatBytes, encodeFieldString, encodeFieldVarint, grpcFrame, parseGrpcFrames,
  type GrpcFrame,
} from "./protobuf";
import {
  parseMatchDetailResponse, parseMatchesResponse, filterPrematch, isAllowedTour,
  type BetclicMatch, type BetclicMarket,
} from "./normalization";

const API_BASE = "https://offering.begmedia.com/web/offering.access.api";
const SERVICE = "offering.access.api.MatchService";
const PAGE_SIZE = 20;
const PAGE_STEP = 10;
const MAX_PAGES = 50;
const MARKET_CODES = ["ca_ten_rslt", "ca_ten_sts", "ca_ten_gms"] as const;

export interface BetclicEnv {
  EGRESS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  BETCLIC_LOCALE?: string;
  BETCLIC_APP_VERSION?: string;
}

export interface BetclicDetailResult {
  marketCode: string;
  markets: BetclicMarket[];
  error?: string;
  diagnostics?: { frameFlags: number[]; frameLengths: number[]; grpcEncoding: string | null; httpContentEncoding: string | null; firstFrameHex: string | null };
}

interface BetclicGrpcResponse {
  frames: GrpcFrame[];
  grpcEncoding: string | null;
  httpContentEncoding: string | null;
}

function requestHeaders(env: BetclicEnv): Headers {
  const headers = new Headers({
    "content-type": "application/grpc-web+proto",
    accept: "*/*",
    "x-grpc-web": "1",
    "x-bg-ref-platform": "DESKTOP",
    "x-bg-regulation": "PL",
    "x-bg-ref-brand": "BETCLIC",
    "x-bg-ref-regulator-zone": "PL",
    origin: "https://www.betclic.pl",
    referer: "https://www.betclic.pl/",
    "accept-language": "pl-PL",
    appversion: env.BETCLIC_APP_VERSION || "10.9.0-0",
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
    "cache-control": "no-cache",
    pragma: "no-cache",
    dnt: "1",
    "sec-ch-ua": '"Chromium";v="158", "Not.A/Brand";v="24", "Brave";v="158"' ,
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Linux"' ,
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "cross-site",
    "sec-gpc": "1",
    priority: "u=1, i",
  });
  return headers;
}

export async function readGrpcResponse(response: Response): Promise<GrpcFrame[]> {
  const reader = response.body?.getReader();
  if (!reader) return parseGrpcFrames(new Uint8Array(await response.arrayBuffer()));

  let pending: Uint8Array = new Uint8Array(0);
  const frames: GrpcFrame[] = [];
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      if (result.value?.length) pending = concatBytes(pending, result.value);

      while (pending.length >= 5) {
        const length = new DataView(pending.buffer, pending.byteOffset + 1, 4).getUint32(0, false);
        if (pending.length < 5 + length) break;
        const frame: GrpcFrame = {
          flags: pending[0],
          data: pending.slice(5, 5 + length),
        };
        frames.push(frame);
        pending = pending.slice(5 + length);
        if ((frame.flags & 0x80) !== 0) break;
      }

      // These MatchService methods keep a notification stream open after the
      // initial state frame. We only need the initial snapshot, so cancel the
      // stream as soon as at least one complete data frame has arrived.
      if (frames.some(frame => (frame.flags & 0x80) === 0)) break;
      if (frames.some(frame => (frame.flags & 0x80) !== 0)) break;
    }
  } finally {
    try { await reader.cancel(); } catch { /* stream may already be closed */ }
  }

  if (!frames.length) throw new Error("Betclic gRPC-Web stream closed before its first frame");
  return frames;
}

export async function decompressGrpcFrames(frames: GrpcFrame[], encoding: string | null): Promise<GrpcFrame[]> {
  const normalized = encoding?.toLowerCase() ?? null;
  const output: GrpcFrame[] = [];
  for (const frame of frames) {
    if ((frame.flags & 0x01) === 0 || (frame.flags & 0x80) !== 0) {
      output.push(frame);
      continue;
    }
    if (normalized !== "gzip" && normalized !== "deflate") {
      throw new Error("Compressed gRPC-Web frame without supported grpc-encoding: " + String(encoding));
    }
    const input = new ArrayBuffer(frame.data.length);
    new Uint8Array(input).set(frame.data);
    const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream(normalized));
    const data = new Uint8Array(await new Response(stream).arrayBuffer());
    output.push({ flags: frame.flags & ~0x01, data });
  }
  return output;
}

async function postGrpc(env: BetclicEnv, method: string, payload: Uint8Array): Promise<BetclicGrpcResponse> {
  const framed = grpcFrame(payload);
  const requestBody = new ArrayBuffer(framed.length);
  new Uint8Array(requestBody).set(framed);
  const response = await env.EGRESS.fetch(API_BASE + "/" + SERVICE + "/" + method, {
    method: "POST",
    headers: requestHeaders(env),
    body: requestBody,
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) {
    const errorBody = await response.text();
    const diagnosticHeaders = Object.fromEntries(["server", "via", "x-cache", "x-amz-cf-pop", "x-amz-cf-id", "x-correlation-id"].map(name => [name, response.headers.get(name)]).filter((entry) => entry[1] !== null));
    throw new Error("Betclic " + method + " returned HTTP " + response.status + "; headers=" + JSON.stringify(diagnosticHeaders) + "; body=" + errorBody.slice(0, 1200));
  }
  const grpcEncoding = response.headers.get("grpc-encoding");
  const frames = await decompressGrpcFrames(await readGrpcResponse(response), grpcEncoding);
  assertGrpcStatus(frames);
  return { frames, grpcEncoding, httpContentEncoding: response.headers.get("content-encoding") };
}

async function getMatchesPage(env: BetclicEnv, offset: number): Promise<{ matches: BetclicMatch[]; total: number | null; rawCount: number }> {
  const locale = env.BETCLIC_LOCALE || "pl";
  const payload = new Uint8Array([
    ...encodeFieldString(1, "tennis"),
    ...encodeFieldString(2, "ten_rsm"),
    ...encodeFieldString(3, locale),
    ...(offset > 0 ? [...encodeFieldVarint(4, offset)] : []),
    ...encodeFieldVarint(5, PAGE_SIZE),
  ]);
  const response = await postGrpc(env, "GetMatchesBySportWithNotifications", payload);
  return parseMatchesResponse(response.frames);
}

export async function collectPagedMatches<T extends { id: string }>(
  fetchPage: (offset: number) => Promise<{ matches: T[]; total: number | null; rawCount?: number }>,
  pageSize = PAGE_SIZE,
  maxPages = MAX_PAGES,
  startOffset = 0,
  allowPartial = false,
  pageStep = Math.max(1, Math.floor(pageSize / 2)),
): Promise<{ matches: T[]; pages: number; sourceTotal: number | null; rawMatchCount: number; lastPageRawCount: number; hasMore: boolean; nextOffset: number }> {
  if (!Number.isInteger(startOffset) || startOffset < 0 || startOffset % pageStep !== 0) {
    throw new Error("Betclic page offset must be a non-negative multiple of page step");
  }
  const collected = new Map<string, T>();
  let sourceTotal: number | null = null;
  let pages = 0;
  let lastPageRawCount = 0;
  for (let page = 0; page < maxPages; page++) {
    const result = await fetchPage(startOffset + page * pageStep);
    pages++;
    if (result.total !== null) sourceTotal = result.total;
    // Use the number of source match records in the protobuf response, not the
    // number of successfully normalized matches. A malformed record must not
    // make a full provider page look partial.
    lastPageRawCount = result.rawCount ?? result.matches.length;
    for (const match of result.matches) collected.set(match.id, match);
    const pageOffset = startOffset + (page - 0) * pageStep;
    if (lastPageRawCount < pageSize ||
        (sourceTotal !== null && pageOffset + lastPageRawCount >= sourceTotal)) break;
  }
  const lastPageOffset = startOffset + (pages - 1) * pageStep;
  const hasMore = pages === maxPages && lastPageRawCount === pageSize
    && (sourceTotal === null || lastPageOffset + lastPageRawCount < sourceTotal);
  if (hasMore && !allowPartial) {
    throw new Error(`Betclic discovery pagination cap reached (${pages} pages, ${startOffset + collected.size}/${sourceTotal} matches); refusing a partial catalogue`);
  }
  return {
    matches: [...collected.values()],
    pages,
    sourceTotal,
    rawMatchCount: collected.size,
    lastPageRawCount,
    hasMore,
    nextOffset: startOffset + pages * pageStep,
  };
}

export async function discoverMatches(
  env: BetclicEnv,
  horizonHours = 168,
  includePast = false,
  pageOffset = 0,
): Promise<{ matches: BetclicMatch[]; pages: number; sourceTotal: number | null; rawMatchCount: number; lastPageRawCount: number; parsedMatchCount: number; allowedTourCount: number; prematchCount: number; hasMore: boolean; nextOffset: number }> {
  if (!Number.isInteger(horizonHours) || horizonHours < 1 || horizonHours > 168) {
    throw new Error("horizon_hours must be an integer from 1 to 168");
  }
  const collected = await collectPagedMatches((offset) => getMatchesPage(env, offset), PAGE_SIZE, MAX_PAGES, pageOffset, true, PAGE_STEP);
  const allMatches = collected.matches.sort((a, b) => a.startDatetime.localeCompare(b.startDatetime));
  const allowedTourMatches = allMatches.filter(isAllowedTour);
  const prematchMatches = includePast ? allowedTourMatches : filterPrematch(allowedTourMatches, Date.now(), horizonHours);
  return {
    ...collected,
    parsedMatchCount: allMatches.length,
    allowedTourCount: allowedTourMatches.length,
    prematchCount: prematchMatches.length,
    matches: prematchMatches,
  };
}

export async function fetchMatchMarkets(
  env: BetclicEnv,
  matchId: string,
  includeDefault = true,
): Promise<BetclicDetailResult[]> {
  if (!/^\d{6,20}$/.test(matchId)) throw new Error("Invalid Betclic match ID");
  const locale = env.BETCLIC_LOCALE || "pl";
  const codes: Array<string | null> = [...(includeDefault ? [null] : []), ...MARKET_CODES];
  const results: BetclicDetailResult[] = [];
  for (const code of codes) {
    const parts = [encodeFieldVarint(1, BigInt(matchId)), encodeFieldString(2, locale)];
    if (code) parts.push(encodeFieldString(3, code));
    const payload = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) { payload.set(part, offset); offset += part.length; }
    let grpcResponse: BetclicGrpcResponse | undefined;
    try {
      grpcResponse = await postGrpc(env, "GetMatchWithNotification", payload);
      results.push({
        marketCode: code ?? "default",
        markets: parseMatchDetailResponse(grpcResponse.frames, code ?? "default"),
        diagnostics: {
          frameFlags: grpcResponse.frames.map(frame => frame.flags),
          frameLengths: grpcResponse.frames.map(frame => frame.data.length),
          grpcEncoding: grpcResponse.grpcEncoding,
          httpContentEncoding: grpcResponse.httpContentEncoding,
          firstFrameHex: grpcResponse.frames[0] ? Array.from(grpcResponse.frames[0].data.slice(0, 32)).map(byte => byte.toString(16).padStart(2, "0")).join("") : null,
        },
      });
    } catch (error) {
      results.push({
        marketCode: code ?? "default",
        markets: [],
        error: error instanceof Error ? error.message : String(error),
        diagnostics: grpcResponse ? {
          frameFlags: grpcResponse.frames.map(frame => frame.flags),
          frameLengths: grpcResponse.frames.map(frame => frame.data.length),
          grpcEncoding: grpcResponse.grpcEncoding,
          httpContentEncoding: grpcResponse.httpContentEncoding,
          firstFrameHex: grpcResponse.frames[0] ? Array.from(grpcResponse.frames[0].data.slice(0, 32)).map(byte => byte.toString(16).padStart(2, "0")).join("") : null,
        } : undefined,
      });
    }
  }
  return results;
}

export const BETCLIC_MARKET_CODES = [...MARKET_CODES];

// Piłka nożna: ta sama usługa, inny sport i kod głównego rynku.
export const FOOTBALL_PAGE = PAGE_SIZE;
export async function footballPage(env: BetclicEnv, offset: number) {
  const payload = new Uint8Array([...encodeFieldString(1, "football"), ...encodeFieldString(2, "ftb_mr3"), ...encodeFieldString(3, env.BETCLIC_LOCALE || "pl"),
    ...(offset > 0 ? [...encodeFieldVarint(4, offset)] : []), ...encodeFieldVarint(5, PAGE_SIZE)]);
  return parseMatchesResponse((await postGrpc(env, "GetMatchesBySportWithNotifications", payload)).frames);
}
export async function leaguePage(env: BetclicEnv, offset: number, league: "nba" | "nhl") {
  const payload = new Uint8Array([...encodeFieldString(1, league === "nba" ? "basketball" : "ice_hockey"), ...encodeFieldString(2, league === "nba" ? "bkb_mwi" : "ihk_mr3"), ...encodeFieldString(3, env.BETCLIC_LOCALE || "pl"),
    ...(offset > 0 ? [...encodeFieldVarint(4, offset)] : []), ...encodeFieldVarint(5, PAGE_SIZE)]);
  return parseMatchesResponse((await postGrpc(env, "GetMatchesBySportWithNotifications", payload)).frames);
}
/** Diagnoza: kody dyscyplin i rynków z publicznej strony (odnośniki "/nazwa-skod"). */
export async function siteCodes(env: BetclicEnv): Promise<Record<string, unknown>> {
  const load = async (path: string) => { const r = await env.EGRESS.fetch("https://www.betclic.pl" + path, { headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html", "Accept-Language": "pl" }, signal: AbortSignal.timeout(25_000) }); return { status: r.status, html: await r.text() }; };
  const links = (h: string) => [...new Set([...h.matchAll(/\/[a-z0-9-]+-s[a-z0-9_]{3,40}(?=["\/?])/g)].map((m) => m[0]))];
  const home = await load("/"), all = links(home.html), games = all.filter((l) => /esport|e-sport|counter|cs2|cs-go/.test(l)); const out: Record<string, unknown> = { status: home.status, links: all.slice(0, 80) };
  for (const g of games.slice(0, 3)) { const p = await load(g); out[g] = { status: p.status, codes: [...new Set([...p.html.matchAll(/\b[a-z]{2,4}_[a-z0-9]{2,5}\b/g)].map((m) => m[0]))].slice(0, 60), links: links(p.html).filter((l) => !all.includes(l)).slice(0, 30) }; }
  return out;
}
/** E-sport: wszystkie gry w jednej dyscyplinie. */
export async function esportPage(env: BetclicEnv, offset: number, sport = "esport", market = "esp_mwi") {
  const payload = new Uint8Array([...encodeFieldString(1, sport), ...(market ? [...encodeFieldString(2, market)] : []), ...encodeFieldString(3, env.BETCLIC_LOCALE || "pl"),
    ...(offset > 0 ? [...encodeFieldVarint(4, offset)] : []), ...encodeFieldVarint(5, PAGE_SIZE)]);
  return parseMatchesResponse((await postGrpc(env, "GetMatchesBySportWithNotifications", payload)).frames);
}
export async function footballDetail(env: BetclicEnv, matchId: string, code: string | null, signed = false) {
  if (!/^\d{6,20}$/.test(matchId)) throw new Error("Invalid Betclic match ID");
  const payload = new Uint8Array([...encodeFieldVarint(1, BigInt(matchId)), ...encodeFieldString(2, env.BETCLIC_LOCALE || "pl"), ...(code ? [...encodeFieldString(3, code)] : [])]);
  return parseMatchDetailResponse((await postGrpc(env, "GetMatchWithNotification", payload)).frames, code ?? "default", signed);
}
