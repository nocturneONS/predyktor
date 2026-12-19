// Etap 13 — sonda 1B rynków predykcyjnych (tylko staging, tylko tenis, tylko odczyt).
// Co 2 minuty: odkrywanie rynków tenisowych (co 30 min), pobranie nowych transakcji
// przez publiczne REST Polymarket i Kalshi, zapis surowy (bez adresów) do prywatnego R2,
// statystyki godzinowe w R2. Brak publicznego endpointu z danymi.
import { addStats, dedupe, isKalshiTennis, kalshiTrade, pickRound, polymarketTrade, tennisTagIds, type HourStats, type PmTrade } from "./lib";

type Env = { PROBE: R2Bucket; ENVIRONMENT?: string };

const GAMMA = "https://gamma-api.polymarket.com";
const DATA = "https://data-api.polymarket.com";
const KALSHI = "https://external-api.kalshi.com/trade-api/v2";
const DISCOVER_EVERY_MS = 30 * 60e3;
const PM_MARKETS_PER_RUN = 40;

type PmMarket = { id: string; question: string; event: string; start_ms: number | null; tokens: string[]; outcomes: string[]; type: string | null };
type State = {
  discovered_at: number;
  pm_markets: PmMarket[];
  pm_offset: number;
  pm_last_ts: Record<string, number>;
  kalshi_tickers: string[];
  kalshi_events: number;
  kalshi_last_ts: number;
  seen: string[];
  stats: Record<string, HourStats>;
  errors: Array<{ at: string; where: string; msg: string }>;
  runs: number;
};

const empty = (): State => ({ discovered_at: 0, pm_markets: [], pm_offset: 0, pm_last_ts: {}, kalshi_tickers: [], kalshi_events: 0, kalshi_last_ts: 0, seen: [], stats: {}, errors: [], runs: 0 });

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: { accept: "application/json", "user-agent": "owltips-pm-probe/1 (staging, read-only)" } });
  if (!r.ok) throw new Error(`${r.status} ${url.split("?")[0]}`);
  return r.json();
}
const arr = (r: any): any[] => (Array.isArray(r) ? r : r?.data ?? r?.events ?? r?.markets ?? r?.series ?? r?.trades ?? []);
const parseList = (v: unknown): string[] => { try { const x = typeof v === "string" ? JSON.parse(v) : v; return Array.isArray(x) ? x.map(String) : []; } catch { return []; } };

async function discoverPolymarket(): Promise<{ markets: PmMarket[]; raw: unknown }> {
  const sports = arr(await getJson(`${GAMMA}/sports`));
  const tags = tennisTagIds(sports);
  const markets = new Map<string, PmMarket>();
  const rawEvents: unknown[] = [];
  for (const tag of tags.slice(0, 6)) {
    let cursor = ""; let pages = 0;
    do {
      const r = await getJson(`${GAMMA}/events/keyset?tag_id=${encodeURIComponent(tag)}&closed=false&limit=100${cursor ? `&after_cursor=${encodeURIComponent(cursor)}` : ""}`);
      for (const ev of arr(r)) {
        rawEvents.push({ id: ev.id, slug: ev.slug, title: ev.title, startDate: ev.startDate, gameId: ev.gameId, volume: ev.volume, liquidity: ev.liquidity, tag });
        for (const m of ev.markets ?? []) {
          if (!m.conditionId || m.closed) continue;
          const start = Date.parse(m.gameStartTime ?? ev.startTime ?? ev.startDate ?? "");
          markets.set(m.conditionId, { id: m.conditionId, question: String(m.question ?? ""), event: String(ev.title ?? ""), start_ms: Number.isFinite(start) ? start : null, tokens: parseList(m.clobTokenIds), outcomes: parseList(m.outcomes), type: m.sportsMarketType ?? null });
        }
      }
      cursor = r?.next_cursor ?? "";
      pages += 1;
    } while (cursor && pages < 3);
  }
  return { markets: [...markets.values()], raw: { tags, sports_tennis: sports.filter((s: any) => /atp|wta|tennis|itf|challenger/i.test(String(s.sport ?? ""))), events: rawEvents } };
}

async function discoverKalshi(): Promise<{ tickers: string[]; events: number; raw: unknown }> {
  const series = arr(await getJson(`${KALSHI}/series?category=Sports`)).filter(isKalshiTennis);
  const tickers = new Set<string>(); let events = 0; const rawEvents: unknown[] = [];
  for (const s of series.slice(0, 12)) {
    const r = await getJson(`${KALSHI}/events?series_ticker=${encodeURIComponent(s.ticker)}&status=open&with_nested_markets=true&limit=200`);
    for (const ev of arr(r)) {
      events += 1;
      rawEvents.push({ event_ticker: ev.event_ticker, title: ev.title, sub_title: ev.sub_title, series: s.ticker, markets: (ev.markets ?? []).map((m: any) => ({ ticker: m.ticker, title: m.title, yes_sub_title: m.yes_sub_title, close_time: m.close_time, expected_expiration_time: m.expected_expiration_time, yes_bid_dollars: m.yes_bid_dollars, yes_ask_dollars: m.yes_ask_dollars, volume_fp: m.volume_fp ?? m.volume, open_interest_fp: m.open_interest_fp ?? m.open_interest, liquidity_dollars: m.liquidity_dollars })) });
      for (const m of ev.markets ?? []) if (m.ticker) tickers.add(m.ticker);
    }
  }
  return { tickers: [...tickers], events, raw: { series: series.map((s: any) => ({ ticker: s.ticker, title: s.title, tags: s.tags })), events: rawEvents } };
}

async function pollPolymarket(st: State, now: number): Promise<PmTrade[]> {
  // v2: parametr `condition` (do 20 rynków w jednym zapytaniu), paginacja kursorem
  const { picked, next } = pickRound(st.pm_markets, st.pm_offset, PM_MARKETS_PER_RUN, now);
  st.pm_offset = next;
  const out: PmTrade[] = [];
  for (let i = 0; i < picked.length; i += 20) {
    const batch = picked.slice(i, i + 20);
    const ids = new Set(batch.map((m) => m.id));
    const minLast = Math.min(...batch.map((m) => st.pm_last_ts[m.id] ?? 0));
    let cursor = ""; let pages = 0; let older = false;
    do {
      const r = await getJson(`${DATA}/v2/trades?condition=${batch.map((m) => m.id).join(",")}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      const rows = arr(r);
      for (const row of rows) {
        const t = polymarketTrade(row, now);
        if (!t || !ids.has(t.market_id)) continue;
        if ((t.event_ts_ms ?? 0) <= minLast) older = true;
        if ((t.event_ts_ms ?? 0) < (st.pm_last_ts[t.market_id] ?? 0)) continue;
        out.push(t);
      }
      cursor = r?.pagination?.next_cursor ?? "";
      pages += 1;
    } while (cursor && !older && pages < 5);
    for (const t of out) if (ids.has(t.market_id)) st.pm_last_ts[t.market_id] = Math.max(st.pm_last_ts[t.market_id] ?? 0, t.event_ts_ms ?? 0);
  }
  return out;
}

async function pollKalshi(st: State, now: number): Promise<PmTrade[]> {
  if (!st.kalshi_tickers.length) return [];
  const want = new Set(st.kalshi_tickers);
  const minTs = Math.floor((st.kalshi_last_ts || now - 15 * 60e3) / 1000) - 5;
  const out: PmTrade[] = [];
  let cursor = ""; let pages = 0; let maxTs = st.kalshi_last_ts;
  do {
    const r = await getJson(`${KALSHI}/markets/trades?min_ts=${minTs}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    for (const row of arr(r)) {
      if (!want.has(String(row.ticker ?? ""))) continue;
      const t = kalshiTrade(row, now);
      if (!t) continue;
      maxTs = Math.max(maxTs, t.event_ts_ms ?? 0);
      out.push(t);
    }
    cursor = r?.cursor ?? ""; pages += 1;
  } while (cursor && pages < 8);
  st.kalshi_last_ts = Math.max(maxTs, now - 15 * 60e3);
  return out;
}

const key = (d: Date) => d.toISOString().slice(0, 13); // YYYY-MM-DDTHH

async function run(env: Env): Promise<void> {
  const now = Date.now(); const d = new Date(now);
  const obj = await env.PROBE.get("state/probe.json");
  const st: State = obj ? { ...empty(), ...(await obj.json<State>()) } : empty();
  st.runs += 1;
  const err = (where: string, e: unknown) => { st.errors.push({ at: d.toISOString(), where, msg: String((e as Error)?.message ?? e).slice(0, 200) }); st.errors = st.errors.slice(-50); };

  if (now - st.discovered_at > DISCOVER_EVERY_MS) {
    const stamp = d.toISOString().replace(/[:.]/g, "-");
    try { const p = await discoverPolymarket(); st.pm_markets = p.markets; await env.PROBE.put(`raw/polymarket-markets/${stamp.slice(0, 10)}/${stamp}.json`, JSON.stringify(p.raw)); } catch (e) { err("discover-polymarket", e); }
    try { const k = await discoverKalshi(); st.kalshi_tickers = k.tickers; st.kalshi_events = k.events; await env.PROBE.put(`raw/kalshi-markets/${stamp.slice(0, 10)}/${stamp}.json`, JSON.stringify(k.raw)); } catch (e) { err("discover-kalshi", e); }
    st.discovered_at = now;
  }

  let trades: PmTrade[] = [];
  try { trades = trades.concat(await pollPolymarket(st, now)); } catch (e) { err("poll-polymarket", e); }
  try { trades = trades.concat(await pollKalshi(st, now)); } catch (e) { err("poll-kalshi", e); }

  const { fresh, seen } = dedupe(trades, st.seen);
  st.seen = seen;
  if (fresh.length) {
    const stamp = d.toISOString().replace(/[:.]/g, "-");
    for (const p of ["polymarket", "kalshi"] as const) {
      const rows = fresh.filter((t) => t.provider === p);
      if (rows.length) await env.PROBE.put(`raw/${p}-trades/${stamp.slice(0, 10)}/${stamp}.jsonl`, rows.map((r) => JSON.stringify(r)).join("\n"));
      const hk = `${p}|${key(d)}`;
      st.stats[hk] = addStats(st.stats[hk], rows);
    }
  }
  // statystyki z ostatnich 7 dni
  const cutoff = key(new Date(now - 7 * 86400e3));
  for (const k of Object.keys(st.stats)) if (k.split("|")[1] < cutoff) delete st.stats[k];
  await env.PROBE.put("state/probe.json", JSON.stringify(st));
  console.log(JSON.stringify({ event: "pm_probe_run", pm_markets: st.pm_markets.length, kalshi_tickers: st.kalshi_tickers.length, fresh: fresh.length, errors: st.errors.length }));
}

export default {
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) { ctx.waitUntil(run(env)); },
  async fetch(): Promise<Response> { return new Response("not found", { status: 404 }); },
};
