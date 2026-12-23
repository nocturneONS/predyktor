import { connectProviderDatabase } from "../shared/provider-db-role";
import { Client } from "pg";
import { attempt, clip, interesting, walk } from "../shared/football-probe";
import {
  classifyStsEvent, normalizeStsFixture, parseStsIndexFrame, parseStsMarkets,
  type Row, type StsFixture, type StsMarket,
} from "./normalization";
import { syncFixtures } from "./sync";
import { mergeMarketCatalogueSummaries } from "../shared/market-catalogue";
import { marketCatalogueOptionsFromEnv } from "../shared/market-catalogue";

interface Env {
  HYPERDRIVE: { connectionString: string };
  DEPLOYMENT_ENV?: string;
  PROVIDER_DB_ROLE?: string;
  EGRESS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  PROVIDER_MODE?: string;
  WRITE_ENABLED?: string;
  SYNC_TOKEN?: string;
  TOTAL_GAMES_MIN_ODDS?: string;
  TOTAL_GAMES_MAX_ODDS?: string;
}
// Production writes are controlled by the explicit Worker flags and central orchestrator flag.
const SERVICE = "predyktor-sts-ingest";
const SOCKET_URL = "https://www.sts.pl/sbk/api/sbk";
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const MAX_EVENTS = 5;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function obj(v: unknown): Row { return v && typeof v === "object" && !Array.isArray(v) ? v as Row : {}; }
function auth(request: Request, env: Env): boolean {
  const expected = env.SYNC_TOKEN ?? "";
  const supplied = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!expected || supplied.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return diff === 0;
}
async function socketCapture(env: Env, subscription: unknown, idleMs = 1800): Promise<{ frames: Row[]; status: number }> {
  const response = await env.EGRESS.fetch(SOCKET_URL, {
    headers: { Upgrade: "websocket", Origin: "https://www.sts.pl", Pragma: "no-cache", "Sec-GPC": "1", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  const socket = response.webSocket;
  if (!socket) throw new Error("STS WebSocket upgrade failed: HTTP " + response.status);
  socket.accept();
  const frames: Row[] = [];
  let done!: () => void;
  const completed = new Promise<void>(resolve => { done = resolve; });
  let timer: ReturnType<typeof setTimeout>;
  const finish = () => { clearTimeout(timer); done(); };
  timer = setTimeout(finish, 10000);
  socket.addEventListener("message", event => {
    void (async () => {
      let raw = "";
      if (typeof event.data === "string") raw = event.data;
      else if (event.data instanceof ArrayBuffer) raw = new TextDecoder().decode(event.data);
      else if (event.data instanceof Blob) raw = await event.data.text();
      for (const line of raw.split("\n").map(x => x.trim()).filter(Boolean)) {
        try { const parsed = JSON.parse(line); if (parsed && typeof parsed === "object") frames.push(parsed); } catch { /* ignore non-JSON keepalive */ }
      }
      clearTimeout(timer);
      timer = setTimeout(finish, idleMs);
    })();
  });
  socket.addEventListener("close", finish);
  socket.addEventListener("error", finish);
  try {
    socket.send(JSON.stringify(subscription));
    await completed;
  } finally {
    try { if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close(1000, "capture complete"); } catch { /* already closed */ }
  }
  return { frames, status: response.status };
}
function mergeDetailFrames(frames: Row[]): Row {
  const merged: Row = { m: {}, P: {} };
  for (const frame of frames) {
    Object.assign(merged.m, obj(frame.m));
    Object.assign(merged.P, obj(frame.P));
  }
  return merged;
}
async function discover(env: Env, horizonHours = 168): Promise<StsFixture[]> {
  const capture = await socketCapture(env, { t: 1, u: [{ s: "i_pl", n: 0 }] }, 1200);
  const now = Date.now();
  const horizonMs = Math.min(168, Number.isFinite(horizonHours) ? Math.max(1, horizonHours) : 168) * 3600000;
  const fixtures = new Map<string, StsFixture>();
  for (const frame of capture.frames) {
    for (const row of parseStsIndexFrame(frame)) {
      const fixture = normalizeStsFixture({ ...row, now, horizonMs, allowMissingParticipants: true });
      if (fixture) fixtures.set(fixture.id, fixture);
    }
  }
  return [...fixtures.values()].sort((a, b) => a.startDatetime.localeCompare(b.startDatetime));
}
async function fetchDetails(env: Env, eventIds: string[]): Promise<Array<{ fixture: StsFixture; markets: StsMarket[] }>> {
  if (!eventIds.length || eventIds.length > MAX_EVENTS) throw new Error("event_ids must contain 1 to 5 IDs");
  if (eventIds.some(id => !/^f\d{5,}$/.test(id))) throw new Error("Invalid STS event ID");
  const hints = new Map((await discover(env)).map(fixture => [fixture.id, fixture]));
  const subscription = { t: 1, u: eventIds.map(id => ({ s: "f_" + id + "_pl", n: 0 })) };
  const capture = await socketCapture(env, subscription, 1300);
  const result: Array<{ fixture: StsFixture; markets: StsMarket[] }> = [];

  for (const id of eventIds) {
    let sourceRow: ReturnType<typeof parseStsIndexFrame>[number] | undefined;
    const marketMap = new Map<string, StsMarket>();
    for (const frame of capture.frames) {
      const row = parseStsIndexFrame(frame).find(x => x.eventId === id);
      if (row) sourceRow = row;
      for (const market of parseStsMarkets(frame, id)) {
        const previous = marketMap.get(market.id);
        if (!previous) marketMap.set(market.id, market);
        else {
          const outcomes = new Map([...previous.outcomes, ...market.outcomes].map(outcome => [outcome.id, outcome]));
          marketMap.set(market.id, { ...market, outcomes: [...outcomes.values()] });
        }
      }
    }
    const hint = hints.get(id);
    if (!sourceRow && !hint) continue;
    // The discovery index is sufficient to persist a valid fixture when the detail stream has no market frame.
    const fixtureRef = sourceRow
      ? normalizeStsFixture({ ...sourceRow, now: Date.now(), horizonMs: 168 * 3600000, allowMissingParticipants: true })
      : hint;
    if (!fixtureRef || (sourceRow && classifyStsEvent(sourceRow.sportId, sourceRow.categoryId) !== "match")) continue;
    const home = hint?.home || fixtureRef.home;
    const away = hint?.away || fixtureRef.away;
    if (!home || !away) continue;
    const markets = [...marketMap.values()].map(m => {
      if ((m.marketTypeId === "259" || m.marketTypeId === "293") && m.outcomes.length === 2 && m.outcomes.every(o => /^\d+$/.test(o.name))) {
        const ordered = [...m.outcomes].sort((a, b) => Number(a.id) - Number(b.id));
        return { ...m, outcomes: ordered.map((outcome, index) => ({ ...outcome, name: index === 0 ? home : away })) };
      }
      return m;
    });
    if (!home || !away || /[/,]|\b(doubles|debel)\b/i.test(home + " " + away)) continue;
    const fixture: StsFixture = {
      ...(hint ?? fixtureRef), ...fixtureRef, home, away, participants: [home, away], name: home + " - " + away,
      raw: hint?.raw ?? fixtureRef.raw,
    };
    result.push({ fixture, markets });
  }
  return result;
}

async function probeFootball(env: Env) {
  const index = await attempt(() => socketCapture(env, { t: 1, u: [{ s: "i_pl", n: 0 }] }, 1200));
  if ("error" in index) return index;
  const label = (v: any) => String(v?.n ?? v?.name ?? v?.t ?? "");
  const sports: Record<string, string> = {}; const leagues: unknown[] = []; let pick: any = null;
  for (const frame of index.frames) for (const [sid, sport] of Object.entries(obj(obj(obj(frame).B).S))) {
    sports[sid] = label(sport) + " keys=" + Object.keys(obj(sport)).join(",") + " categories=" + Object.keys(obj(obj(sport).C)).length;
    for (const [cid, cat] of Object.entries(obj(obj(sport).C))) for (const [tid, tour] of Object.entries(obj(obj(cat).T))) {
      const fx = Object.entries(obj(obj(tour).FX)); const name = label(cat) + " / " + label(tour);
      if (sid !== "3" && interesting(name) && leagues.length < 120) leagues.push([sid, cid, tid, name, fx.length]);
      if (!pick && /anglia/i.test(name) && /premier league/i.test(label(tour)) && fx.length) pick = [sid, cid, tid, fx[0][0], fx[0][1], Object.keys(obj(tour))];
    }
  }
  if (!pick) return { sports, leagues, frame_keys: index.frames.map((f) => Object.keys(f).join(",")).slice(0, 5) };
  const detail = await attempt(() => socketCapture(env, { t: 1, u: [{ s: "f_" + pick[3] + "_pl", n: 0 }] }, 1300));
  if ("error" in detail) return { sports, leagues, pick: clip(pick), detail };
  const markets: unknown[] = [];
  for (const frame of detail.frames) {
    const defs = obj(obj(obj(obj(frame).B).S)[pick[0]]).m ?? {};
    for (const price of Object.values(obj(frame.P)) as any[]) for (const [mid, m] of Object.entries(obj(price.m)) as any[]) {
      if (markets.length >= 90) break;
      markets.push([mid, label(obj(defs)[mid]) || label(m), clip(Object.entries(obj(m.l)).slice(0, 4).map(([l, x]: any) => [l, x.n ?? null, x.F ?? null, Object.entries(obj(x.o)).slice(0, 3).map(([o, y]: any) => [o, y.n ?? null, y.O ?? null])]), 420)]);
    }
  }
  return { sports, leagues, pick: clip(pick, 1200), detail_frames: detail.frames.map((f) => clip(f, 500)).slice(0, 3), markets };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/football/probe" && request.method === "GET") return json(await probeFootball(env));
    if (url.pathname === "/health") {
      return json({ service: SERVICE, provider: "sts", status: "ok", enabled: env.WRITE_ENABLED === "true" && env.PROVIDER_MODE === "write", write_enabled: env.WRITE_ENABLED === "true" && env.PROVIDER_MODE === "write", gateway_vpc_configured: Boolean(env.EGRESS), database_configured: Boolean(env.HYPERDRIVE?.connectionString), sync_token_configured: Boolean(env.SYNC_TOKEN), categories: { "2": "ATP", "5": "WTA", "70": "CHALLENGER", "868": "WTA_125" } });
    }
    if (url.pathname === "/discover" && request.method === "GET") {
      try {
        const events = await discover(env, Number(url.searchParams.get("horizon_hours") ?? "168"));
        return json({ provider: "sts", discovered: events.length, events: events.map(f => ({ event_id: f.id, start: f.startDatetime, name: f.name, home: f.home, away: f.away, category_id: f.categoryId, category_name: f.categoryName, tournament_id: f.tournamentId, tournament_name: f.tournamentName })) });
      } catch (error) { return json({ error: error instanceof Error ? error.message : String(error) }, 502); }
    }
    if ((url.pathname === "/preview" && (request.method === "GET" || request.method === "POST")) || (url.pathname === "/sync" && request.method === "POST")) {
      if (request.method === "POST" && !auth(request, env)) return json({ error: "unauthorized" }, 401);
      let body: Row = {};
      if (request.method === "POST") {
        try { body = obj(await request.json()); } catch { return json({ error: "invalid_json" }, 400); }
      }
      const ids = request.method === "GET"
        ? (url.searchParams.get("event_ids") ?? "").split(",").map(x => x.trim()).filter(Boolean)
        : (Array.isArray(body.event_ids) ? body.event_ids.map(String) : []);
      if (url.pathname === "/sync" && (env.PROVIDER_MODE !== "write" || env.WRITE_ENABLED !== "true")) return json({ error: "writes_disabled", provider: "sts" }, 403);
      try {
        const discovered = ids.length ? ids : (await discover(env)).slice(0, MAX_EVENTS).map(f => f.id);
        const selectedIds = discovered.slice(0, MAX_EVENTS);
        const details = await fetchDetails(env, selectedIds);
        const detailFetchErrors = Math.max(0, selectedIds.length - details.length);
        const preview = details.map(x => ({ event_id: x.fixture.id, event_name: x.fixture.name, category: x.fixture.categoryName, tournament: x.fixture.tournamentName, markets: x.markets.map(m => ({ id: m.marketTypeId, name: m.name, outcomes: m.outcomes.map(o => ({ name: o.name, odds: o.odds })) })) }));
        if (url.pathname === "/preview") return json({ provider: "sts", preview_only: true, events: preview, writes_performed: false });
        if (!details.length) return json({ provider: "sts", skipped: "no_valid_match_details", events_saved: 0, markets_saved: 0, outcomes_saved: 0 });
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
        await connectProviderDatabase(client, env, "predyktor_sts_ingest");
        try {
          let results: Awaited<ReturnType<typeof syncFixtures>>;
          try {
            results = await syncFixtures(client, details, [20261205, 73], marketCatalogueOptionsFromEnv(env));
          } catch (error) {
            if (error instanceof Error && error.message === "sync_lock_busy") return json({ provider: "sts", skipped: "sync_lock_busy" }, 409);
            throw error;
          }
          return json({ provider: "sts", events_saved: results.length, markets_saved: results.reduce((n, r) => n + Number(r.markets_saved || 0), 0), outcomes_saved: results.reduce((n, r) => n + Number(r.outcomes_saved || 0), 0), odds_changed: results.reduce((n, r) => n + Number(r.odds_changed || 0), 0), api_errors: detailFetchErrors,
market_diagnostics: mergeMarketCatalogueSummaries(results.map((row) => row.market_diagnostics)), results });
        } finally { await client.end(); }
      } catch (error) { return json({ error: error instanceof Error ? error.message : String(error), provider: "sts" }, 502); }
    }
    return json({ error: "not_found", service: SERVICE }, 404);
  },
  async scheduled(): Promise<void> { /* Central odds orchestrator is the only scheduler. */ },
};
