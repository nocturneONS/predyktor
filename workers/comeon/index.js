const API = "https://www.comeon.pl/sportsbook-api/api";
const WS_URL = "wss://www.comeon.pl/sportsbook-api/ws?franchiseCode=POLAND_COMEON&locale=pl";
const SPORT_ID = 6;
const GROUPS = [1, 3, 5, 17];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store, max-age=0",
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*"
  }});
}

function positiveInt(value, label, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) throw new Error(label + " must be a positive integer no greater than " + max);
  return n;
}

function groupIds(value) {
  if (!value) return GROUPS;
  const ids = [...new Set(String(value).split(",").map(x => positiveInt(x.trim(), "market_group_id", 1000)))];
  if (ids.length > 12) throw new Error("market_group_ids accepts at most 12 values");
  return ids;
}

async function rest(path, stage, fetchImpl = fetch) {
  const started = Date.now();
  const response = await fetchImpl(API + path, {
    headers: {
      accept: "application/json",
      "accept-language": "pl-PL,pl;q=0.9,en;q=0.8",
      "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36",
      origin: "https://www.comeon.pl",
      referer: "https://www.comeon.pl/pl/sportsbook/sport/6-tenis-ziemny"
    },
    signal: AbortSignal.timeout(12000)
  });
  const raw = await response.text();
  console.log(JSON.stringify({event:"comeon_rest",stage,status:response.status,elapsed_ms:Date.now()-started,cf_ray:response.headers.get("cf-ray")}));
  if (!response.ok) throw new Error("ComeOn REST HTTP " + response.status + " stage=" + stage + " retry_after=" + (response.headers.get("retry-after") || "n/a") + " body=" + raw.slice(0,160));
  try { return JSON.parse(raw); } catch { throw new Error("ComeOn REST invalid JSON stage=" + stage); }
}

export function mergeInitialState(messages) {
  const result = {events:[],markets:[],selections:[],selectionPacks:[],marketTypes:[]};
  const maps = Object.fromEntries(Object.keys(result).map(k => [k,new Map()]));
  for (const msg of messages) {
    for (const item of (Array.isArray(msg.payload) ? msg.payload : [])) {
      if (item.type !== "INITIAL_STATE" || !item.payload) continue;
      for (const key of Object.keys(maps)) {
        for (const row of (Array.isArray(item.payload[key]) ? item.payload[key] : [])) {
          const id = row.id ?? (String(row.eventId || "") + ":" + String(row.marketId || "") + ":" + String(row.name || ""));
          maps[key].set(String(id),row);
        }
      }
    }
  }
  for (const key of Object.keys(maps)) result[key] = [...maps[key].values()];
  return result;
}

export function normalizeState(state, requestedId) {
  const events = Array.isArray(state.events) ? state.events : [];
  const allMarkets = Array.isArray(state.markets) ? state.markets : [];
  const allSelections = Array.isArray(state.selections) ? state.selections : [];
  const event = events.find(x => String(x.id) === String(requestedId)) || events[0] || null;
  if (!event) return {event:null,markets:[],counts:{events:events.length,markets:allMarkets.length,selections:allSelections.length}};
  const markets = allMarkets.filter(x => String(x.eventId) === String(event.id));
  const marketIds = new Set(markets.map(x => String(x.id)));
  const selections = allSelections.filter(x => marketIds.has(String(x.marketId)));
  const normalized = markets.map(m => {
    const t = m.marketType || {};
    return {
      id:m.id, market_type_id:t.id ?? null, name:m.name || t.name || "",
      market_type_name:t.name || m.name || "",
      market_group_ids:Array.isArray(t.marketGroupIds) ? t.marketGroupIds : [],
      suspended:Boolean(m.isSuspended),
      selections:selections.filter(s => String(s.marketId) === String(m.id)).map(s => ({
        id:s.id, name:s.name || s.betslipLine || "",
        odds:Number.isFinite(Number(s.trueOdds)) ? Number(s.trueOdds) : null,
        status:s.status ?? null, points:s.points ?? null,
        outcome_type:s.outcomeType ?? null, template_id:s.templateId ?? null,
        participant_id:s.primaryParticipantId ?? null
      }))
    };
  });
  return {
    event:{
      id:event.id, name:event.eventName || event.name || "",
      league_id:event.leagueId ?? null, league_name:event.leagueName ?? null,
      sport_id:event.sportId ?? 6, starts_at:event.startingOn ?? null,
      live:Boolean(event.isLive), suspended:Boolean(event.isSuspended),
      status:event.status ?? null,
      participants:[event.primaryParticipants,event.secondaryParticipants].flat().filter(Boolean),
      last_updated_at:event.lastUpdatedOn ?? null
    },
    markets:normalized,
    counts:{events:events.length,markets:normalized.length,selections:normalized.reduce((n,m)=>n+m.selections.length,0)}
  };
}

function frameText(data) {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  return null;
}

async function probe(eventId, marketGroupIds, fetchImpl = fetch) {
  if (typeof WebSocket !== "function") throw new Error("WebSocket client API unavailable in Worker runtime");
  const wsResponse = await fetchImpl(WS_URL.replace("wss://", "https://"), {
    headers: {
      Upgrade: "websocket",
      Origin: "https://www.comeon.pl",
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
      "Accept-Language": "pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7",
      "Sec-GPC": "1",
      "Cache-Control": "no-cache",
      "Pragma": "no-cache"
    },
    signal: AbortSignal.timeout(12000)
  });
  const ws = wsResponse.webSocket;
  if (!ws) {
    let body = "";
    try { body = await wsResponse.text(); } catch (e) { body = "body_read_error=" + String(e); }
    const headers = {};
    for (const key of ["content-type","content-length","server","cf-ray","cf-cache-status","location","upgrade","connection","sec-websocket-accept"]) {
      const value = wsResponse.headers.get(key);
      if (value) headers[key] = value;
    }
    const detail = {status:wsResponse.status,headers,body_preview:body.slice(0,1200)};
    throw new Error("ComeOn WebSocket handshake rejected; " + JSON.stringify(detail));
  }
  ws.accept();
  ws.binaryType = "arraybuffer";
  const streamId = 1;
  const frames = [];
  let subscribed = false;
  let settled = false;
  let timer;
  return new Promise((resolve,reject) => {
    const finish = (err,value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(1000,"probe complete"); } catch {}
      if (err) reject(err); else resolve(value);
    };
    timer = setTimeout(() => finish(new Error("ComeOn WebSocket timeout; subscribed=" + subscribed + "; frames=" + frames.length)),12000);
    ws.addEventListener("open",() => console.log(JSON.stringify({event:"comeon_ws_open"})));
    ws.addEventListener("message",async ev => {
      try {
        const text = frameText(ev.data) || (ev.data instanceof Blob ? await ev.data.text() : null);
        if (!text) return;
        const msg = JSON.parse(text);
        if (msg.type === "SETUP" && !subscribed) {
          ws.send(JSON.stringify({type:"SUBSCRIBE",streamId,route:"events",version:1,payload:{filters:{
            eventIds:[eventId],marketGroupIds,includeEntities:["MARKET","SELECTION"]
          }}}));
          subscribed = true;
          console.log(JSON.stringify({event:"comeon_ws_subscribed",event_id:eventId,market_group_ids:marketGroupIds}));
          return;
        }
        if (msg.type === "DATA" && Number(msg.streamId) === streamId) {
          frames.push(msg);
          const state = mergeInitialState(frames);
          if (state.events.length || state.markets.length || state.selections.length) {
            const data = normalizeState(state,eventId);
            if (data.event) finish(null,{transport:"websocket",stream_id:streamId,requested_market_group_ids:marketGroupIds,...data});
          }
        }
        if (msg.type === "ERROR") finish(new Error("ComeOn WebSocket error: " + JSON.stringify(msg).slice(0,240)));
      } catch (e) { finish(e instanceof Error ? e : new Error(String(e))); }
    });
    ws.addEventListener("error",() => finish(new Error("ComeOn WebSocket connection error")));
    ws.addEventListener("close",ev => {
      if (!settled) finish(new Error("ComeOn WebSocket closed before initial state; code=" + ev.code + "; reason=" + (ev.reason || "")));
    });
  });
}

async function egressCheck(fetchImpl, transport = "http") {
  const started = Date.now();
  const url = API + "/v2/leagues?" + new URLSearchParams({
    "filter.sportId": String(SPORT_ID), franchiseCode: "POLAND_COMEON", locale: "pl", page: "1", pageSize: "1"
  });
  const headers = {
    accept: "application/json",
    "accept-language": "pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7",
    origin: "https://www.comeon.pl",
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
  };
  if (transport === "websocket") {
    headers.Upgrade = "websocket";
    headers["Cache-Control"] = "no-cache";
    headers.Pragma = "no-cache";
  }
  try {
    const response = await fetchImpl(transport === "websocket" ? WS_URL.replace("wss://", "https://") : url, {
      headers: transport === "websocket" ? {...headers, Origin: "https://www.comeon.pl"} : headers,
      signal: AbortSignal.timeout(12000)
    });
    const result = {
      transport, status: response.status, elapsed_ms: Date.now() - started,
      cf_ray: response.headers.get("cf-ray"),
      websocket_upgrade: Boolean(response.webSocket),
      content_type: response.headers.get("content-type")
    };
    const responseHeaders = {};
    for (const key of ["content-type","content-length","server","cf-ray","cf-cache-status","location","upgrade","connection","sec-websocket-accept"]) {
      const value = response.headers.get(key);
      if (value) responseHeaders[key] = value;
    }
    result.headers = responseHeaders;
    if (transport === "http" || !response.webSocket) {
      let body = "";
      try { body = await response.text(); } catch (e) { body = "body_read_error=" + String(e); }
      result.ok = response.ok;
      result.body_preview = body.slice(0, 1200);
    }
    return result;
  } catch (error) {
    return {transport, elapsed_ms: Date.now() - started, error: error instanceof Error ? error.message : String(error)};
  }
}

function warsawToday() {
  const p = new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Warsaw",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const get = k => p.find(x => x.type === k)?.value || "";
  return get("year") + "-" + get("month") + "-" + get("day");
}

function plusDays(date,days) {
  const [y,m,d] = date.split("-").map(Number);
  return new Date(Date.UTC(y,m-1,d+days)).toISOString().slice(0,10);
}

async function catalogue(url, fetchImpl = fetch) {
  const pageSize = positiveInt(url.searchParams.get("page_size") || "1000","page_size",1000);
  const horizon = positiveInt(url.searchParams.get("horizon_days") || "7","horizon_days",31);
  const from = url.searchParams.get("from_date") || warsawToday();
  const to = url.searchParams.get("to_date") || plusDays(from,horizon);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) throw new Error("from_date and to_date must be YYYY-MM-DD with to_date >= from_date");
  const q = new URLSearchParams({"filter.sportId":"6","filter.startingAfter":from+"T00:00:00.000Z","filter.startingBefore":to+"T23:59:59.999Z",franchiseCode:"POLAND_COMEON",locale:"pl",page:"1",pageSize:String(pageSize)});
  const d = new URLSearchParams({franchiseCode:"POLAND_COMEON",locale:"pl",timeZone:"Europe/Warsaw",fromDate:from,toDate:to});
  const [leagues,days] = await Promise.all([rest("/v2/leagues?"+q,"leagues",fetchImpl),rest("/sports/6/days-with-events?"+d,"days_with_events",fetchImpl)]);
  const rows = Array.isArray(leagues) ? leagues : [];
  return {service:"predyktor-comeon-ingest",provider:"comeon",sport_id:6,window:{from_date:from,to_date:to},
    leagues_count:rows.length,leagues:rows.map(x=>({id:x.id ?? null,external_id:x.externalId ?? null,name:x.name ?? null,
      region:x.regionName ?? null,event_count:x.eventCount ?? null,live_event_count:x.liveEventCount ?? null,
      first_event_starts_on:x.firstEventStartsOn ?? null,last_updated_on:x.lastUpdatedOn ?? null})),
    days_with_events:days};
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null,{status:204,headers:{
      "access-control-allow-origin":"*","access-control-allow-methods":"GET,OPTIONS","access-control-allow-headers":"content-type"
    }});
    if (request.method !== "GET") return json({error:"method_not_allowed"},405);
    try {
      if (url.pathname === "/health") return json({service:"predyktor-comeon-ingest",provider:"comeon",status:"ok",
        mode:"read_only_probe",write_enabled:false,upstream:"www.comeon.pl",transport:"REST + WebSocket",sport_id:SPORT_ID});
      if (url.pathname === "/egress-diagnostic") {
        if (!env.EGRESS || typeof env.EGRESS.fetch !== "function") return json({error:"EGRESS VPC binding unavailable"},503);
        const [direct, gateway] = await Promise.all([
          egressCheck(fetch, "http"), egressCheck(env.EGRESS.fetch.bind(env.EGRESS), "http")
        ]);
        const gatewayWebSocket = {
          transport:"websocket",
          supported:false,
          status:"not_supported_by_vpc_binding",
          reason:"Workers VPC bindings expose fetch() for HTTP and connect() for plaintext TCP; outbound WebSocket is not a supported binding transport."
        };
        return json({service:"predyktor-comeon-ingest",provider:"comeon",mode:"read_only_egress_diagnostic",results:{direct,gateway,gateway_websocket:gatewayWebSocket}});
      }
      if (url.pathname === "/catalogue") {
        const useGateway = url.searchParams.get("egress") === "gateway";
        if (useGateway && (!env.EGRESS || typeof env.EGRESS.fetch !== "function")) return json({error:"EGRESS VPC binding unavailable"},503);
        return json(await catalogue(url, useGateway ? env.EGRESS.fetch.bind(env.EGRESS) : fetch));
      }
      if (url.pathname === "/probe" || url.pathname === "/probe-markets") {
        const id = positiveInt(url.searchParams.get("event_id") || "","event_id");
        const groups = groupIds(url.searchParams.get("market_group_ids"));
        const useGateway = url.searchParams.get("egress") === "gateway";
        if (useGateway && (!env.EGRESS || typeof env.EGRESS.fetch !== "function")) return json({error:"EGRESS VPC binding unavailable"},503);
        if (useGateway) return json({
          service:"predyktor-comeon-ingest",provider:"comeon",
          error:"ComeOn WebSocket probe cannot use the Workers VPC EGRESS binding",
          code:"VPC_OUTBOUND_WEBSOCKET_UNSUPPORTED",
          detail:"The EGRESS binding supports HTTP fetch and plaintext TCP connect, not outbound WebSocket. Use a separate WebSocket-capable egress runtime."
        },501);
        return json({service:"predyktor-comeon-ingest",provider:"comeon",...(await probe(id,groups,fetch))});
      }
      return json({service:"predyktor-comeon-ingest",error:"not_found",
        endpoints:["/health","/egress-diagnostic","/catalogue?egress=gateway","/probe?event_id=4607541&market_group_ids=1,3,5,17&egress=gateway"]},404);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error(JSON.stringify({event:"comeon_request_failed",path:url.pathname,error:message}));
      return json({service:"predyktor-comeon-ingest",provider:"comeon",error:message},
        /must be|accepts at most|must be YYYY/.test(message) ? 400 : 502);
    }
  }
};