import {
  assertGrpcStatus, encodeFieldString, encodeFieldVarint, grpcFrame, parseGrpcFrames,
  type GrpcFrame,
} from "./protobuf";
import {
  parseMatchDetailResponse, parseMatchesResponse, filterPrematch,
  type BetclicMatch, type BetclicMarket,
} from "./normalization";

const API_BASE = "https://offering.begmedia.com/web/offering.access.api";
const SERVICE = "offering.access.api.MatchService";
const PAGE_SIZE = 20;
const MAX_PAGES = 10;
const MARKET_CODES = ["ca_ten_rslt", "ca_ten_sts", "ca_ten_gms", "ca_ten_top"] as const;

export interface BetclicEnv {
  EGRESS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  BETCLIC_LOCALE?: string;
  BETCLIC_APP_VERSION?: string;
}

export interface BetclicDetailResult {
  marketCode: string;
  markets: BetclicMarket[];
  error?: string;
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
    appversion: env.BETCLIC_APP_VERSION || "10.8.1-0",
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

async function postGrpc(env: BetclicEnv, method: string, payload: Uint8Array): Promise<GrpcFrame[]> {
  const framed = grpcFrame(payload);
  const requestBody = new ArrayBuffer(framed.length);
  new Uint8Array(requestBody).set(framed);
  const response = await env.EGRESS.fetch(API_BASE + "/" + SERVICE + "/" + method, {
    method: "POST",
    headers: requestHeaders(env),
    body: requestBody,
    signal: AbortSignal.timeout(15_000),
  });
  const raw = new Uint8Array(await response.arrayBuffer());
  if (!response.ok) {
    const diagnosticHeaders = Object.fromEntries(["server", "via", "x-cache", "x-amz-cf-pop", "x-amz-cf-id", "x-correlation-id"].map(name => [name, response.headers.get(name)]).filter((entry) => entry[1] !== null));
    throw new Error("Betclic " + method + " returned HTTP " + response.status + "; headers=" + JSON.stringify(diagnosticHeaders) + "; body=" + new TextDecoder().decode(raw.slice(0, 1200)));
  }
  if (!raw.length) throw new Error("Betclic " + method + " returned an empty gRPC-Web body");
  const frames = parseGrpcFrames(raw);
  assertGrpcStatus(frames);
  return frames;
}

async function getMatchesPage(env: BetclicEnv, offset: number): Promise<{ matches: BetclicMatch[]; total: number | null }> {
  const locale = env.BETCLIC_LOCALE || "pl";
  const payload = new Uint8Array([
    ...encodeFieldString(1, "tennis"),
    ...encodeFieldString(3, locale),
    ...(offset > 0 ? [...encodeFieldVarint(4, offset)] : []),
    ...encodeFieldVarint(5, PAGE_SIZE),
  ]);
  const frames = await postGrpc(env, "GetMatchesBySportWithNotifications", payload);
  return parseMatchesResponse(frames);
}

export async function discoverMatches(
  env: BetclicEnv,
  horizonHours = 48,
): Promise<{ matches: BetclicMatch[]; pages: number; sourceTotal: number | null; rawMatchCount: number }> {
  const collected = new Map<string, BetclicMatch>();
  let sourceTotal: number | null = null;
  let pages = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await getMatchesPage(env, page * PAGE_SIZE);
    pages++;
    if (result.total !== null) sourceTotal = result.total;
    for (const match of result.matches) collected.set(match.id, match);
    if (!result.matches.length || result.matches.length < PAGE_SIZE ||
        (sourceTotal !== null && collected.size >= sourceTotal)) break;
  }
  return { matches: filterPrematch([...collected.values()], Date.now(), horizonHours), pages, sourceTotal, rawMatchCount: collected.size };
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
    try {
      const frames = await postGrpc(env, "GetMatchWithNotification", payload);
      results.push({
        marketCode: code ?? "default",
        markets: parseMatchDetailResponse(frames, code ?? "default"),
      });
    } catch (error) {
      results.push({
        marketCode: code ?? "default",
        markets: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

export const BETCLIC_MARKET_CODES = [...MARKET_CODES];
