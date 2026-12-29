// Etap 13 — sonda rynków predykcyjnych (tylko staging, tylko tenis, tylko odczyt).
// Od 21.12.2026 (decyzja właściciela): tylko rynki na NAJBLIŻSZE MECZE w aktywnych turniejach,
// bez rynków długoterminowych (zwycięzca turnieju, ranking, kontrakty sponsorskie).
// Co 15 minut: odkrywanie rynków meczowych (co 60 min), pobranie WSZYSTKICH nowych transakcji
// każdego rynku od ostatniej zapamiętanej (kursor do końca, więc przy rzadszym odpytywaniu nic
// nie przepada — rośnie tylko opóźnienie do ~15 min), zapis surowy (bez adresów) do prywatnego R2.
// Limit zapytań na przebieg (Workers Free: 50 podzapytań) pilnowany budżetem; rynki, na które
// nie starczy budżetu, są odpytywane w następnym przebiegu od swojego ostatniego punktu.
// Dopasowanie zawodników do aliasów w naszej bazie — w kolejnym kroku (obserwacja styczniowa).
import { addStats, dedupe, inUpcomingWindow, isKalshiTennisMatchSeries, isPolymarketMatchMarket, kalshiTrade, seriesRank, polymarketTrade, pollOrder, tennisTagIds, type HourStats, type PmTrade } from "./lib";

type Env = { PROBE: R2Bucket; ENVIRONMENT?: string };

const GAMMA = "https://gamma-api.polymarket.com";
const DATA = "https://data-api.polymarket.com";
const KALSHI = "https://external-api.kalshi.com/trade-api/v2";
const DISCOVER_EVERY_MS = 60 * 60e3;
const FETCH_BUDGET = 40;          // zapytania HTTP na przebieg (reszta limitu na R2)
const AHEAD_HOURS = 48;           // „najbliższe spotkania”
const FIRST_LOOKBACK_MS = 24 * 3600e3; // pierwsze odpytanie nowego rynku: ostatnia doba
const MAX_PAGES_PER_MARKET = 10;
const PAUSE_MS = 250;             // odstęp między zapytaniami do tego samego API (limit 429)

type Market = { id: string; provider: "polymarket" | "kalshi"; question: string; event: string; start_ms: number | null; outcomes: string[] };
type State = {
  version: 2;
  discovered_at: number;
  markets: Market[];
  last_ts: Record<string, number>;      // ostatnia pobrana transakcja rynku (ms)
  last_polled: Record<string, number>;  // kiedy rynek był ostatnio odpytany do końca
  seen: string[];
  stats: Record<string, HourStats>;
  errors: Array<{ at: string; where: string; msg: string }>;
  runs: number;
  last_run?: { at: string; requests: number; polled: number; deferred: number; fresh: number };
};

const empty = (): State => ({ version: 2, discovered_at: 0, markets: [], last_ts: {}, last_polled: {}, seen: [], stats: {}, errors: [], runs: 0 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Budget {
  used = 0;
  constructor(readonly max: number) {}
  left() { return this.max - this.used; }
  async get(url: string): Promise<any> {
    if (this.used >= this.max) throw new Error("budget_exhausted");
    this.used += 1;
    if (this.used > 1) await sleep(PAUSE_MS);
    let r = await fetch(url, { headers: { accept: "application/json", "user-agent": "owltips-pm-probe/2 (staging, read-only)" } });
    if (r.status === 429 && this.used < this.max) { // jedna ponowna próba po przerwie
      this.used += 1; await sleep(2000);
      r = await fetch(url, { headers: { accept: "application/json", "user-agent": "owltips-pm-probe/2 (staging, read-only)" } });
    }
    if (!r.ok) throw new Error(`${r.status} ${url.split("?")[0]}`);
    return r.json();
  }
}

const arr = (r: any): any[] => (Array.isArray(r) ? r : r?.data ?? r?.events ?? r?.markets ?? r?.series ?? r?.trades ?? []);
const parseList = (v: unknown): string[] => { try { const x = typeof v === "string" ? JSON.parse(v) : v; return Array.isArray(x) ? x.map(String) : []; } catch { return []; } };

async function discoverPolymarket(b: Budget, now: number): Promise<{ markets: Market[]; raw: unknown }> {
  const tags = tennisTagIds(arr(await b.get(`${GAMMA}/sports`)));
  const markets = new Map<string, Market>(); const rawEvents: unknown[] = [];
  for (const tag of tags.slice(0, 4)) {
    let cursor = ""; let pages = 0;
    do {
      const r = await b.get(`${GAMMA}/events/keyset?tag_id=${encodeURIComponent(tag)}&closed=false&limit=100${cursor ? `&after_cursor=${encodeURIComponent(cursor)}` : ""}`);
      for (const ev of arr(r)) {
        for (const m of ev.markets ?? []) {
          if (!m.conditionId || m.closed || !isPolymarketMatchMarket(m)) continue;
          const start = Date.parse(String(m.gameStartTime ?? ""));
          if (!inUpcomingWindow(Number.isFinite(start) ? start : null, now, AHEAD_HOURS)) continue;
          markets.set(m.conditionId, { id: m.conditionId, provider: "polymarket", question: String(m.question ?? ""), event: String(ev.title ?? ""), start_ms: start, outcomes: parseList(m.outcomes) });
          rawEvents.push({ id: ev.id, title: ev.title, market: m.conditionId, question: m.question, gameStartTime: m.gameStartTime, outcomes: parseList(m.outcomes), tag });
        }
      }
      cursor = r?.next_cursor ?? ""; pages += 1;
    } while (cursor && pages < 2);
  }
  return { markets: [...markets.values()], raw: { tags, events: rawEvents } };
}

async function discoverKalshi(b: Budget, now: number): Promise<{ markets: Market[]; raw: unknown }> {
  const series = arr(await b.get(`${KALSHI}/series?category=Sports`)).filter(isKalshiTennisMatchSeries).sort((a: any, b: any) => seriesRank(String(a.ticker)) - seriesRank(String(b.ticker)));
  const markets: Market[] = []; const rawEvents: unknown[] = [];
  for (const s of series.slice(0, 10)) {
    const r = await b.get(`${KALSHI}/events?series_ticker=${encodeURIComponent(s.ticker)}&status=open&with_nested_markets=true&limit=200`);
    for (const ev of arr(r)) {
      for (const m of ev.markets ?? []) {
        if (!m.ticker) continue;
        // Godzina meczu nie jest podana wprost: rynek meczowy wygasa krótko po meczu.
        const exp = Date.parse(String(m.expected_expiration_time ?? m.close_time ?? ""));
        if (!inUpcomingWindow(Number.isFinite(exp) ? exp : null, now, AHEAD_HOURS + 24)) continue;
        markets.push({ id: m.ticker, provider: "kalshi", question: String(m.title ?? ev.title ?? ""), event: String(ev.title ?? ""), start_ms: exp, outcomes: [String(m.yes_sub_title ?? "")] });
        rawEvents.push({ event_ticker: ev.event_ticker, title: ev.title, series: s.ticker, ticker: m.ticker, yes_sub_title: m.yes_sub_title, expected_expiration_time: m.expected_expiration_time });
      }
    }
  }
  return { markets, raw: { series: series.map((s: any) => s.ticker), events: rawEvents } };
}

/** Wszystkie transakcje rynku od ostatniego punktu (do końca kursora). null = nie zdążono do końca. */
async function pollMarket(b: Budget, m: Market, since: number, now: number): Promise<PmTrade[] | null> {
  const out: PmTrade[] = []; let cursor = ""; let pages = 0;
  do {
    if (b.left() <= 0) return null;
    if (m.provider === "kalshi") {
      const r = await b.get(`${KALSHI}/markets/trades?ticker=${encodeURIComponent(m.id)}&min_ts=${Math.floor(since / 1000) - 5}&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      for (const row of arr(r)) { const t = kalshiTrade(row, now); if (t) out.push(t); }
      cursor = r?.cursor ?? "";
    } else {
      const r = await b.get(`${DATA}/v2/trades?condition=${encodeURIComponent(m.id)}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      let older = false;
      for (const row of arr(r)) {
        const t = polymarketTrade(row, now);
        if (!t || t.market_id !== m.id) continue;
        if ((t.event_ts_ms ?? 0) <= since) { older = true; continue; }
        out.push(t);
      }
      cursor = older ? "" : (r?.pagination?.next_cursor ?? "");
    }
    pages += 1;
    if (pages >= MAX_PAGES_PER_MARKET && cursor) return null; // bardzo aktywny rynek: dokończy następny przebieg
  } while (cursor);
  return out;
}

const key = (d: Date) => d.toISOString().slice(0, 13); // YYYY-MM-DDTHH

async function run(env: Env): Promise<void> {
  const now = Date.now(); const d = new Date(now);
  const obj = await env.PROBE.get("state/probe.json");
  const prev = obj ? await obj.json<any>() : null;
  // Migracja ze stanu v1: zachowujemy statystyki i błędy, rynki odkrywamy na nowo.
  const st: State = prev?.version === 2 ? { ...empty(), ...prev } : { ...empty(), stats: prev?.stats ?? {}, errors: prev?.errors ?? [], runs: prev?.runs ?? 0, seen: prev?.seen ?? [] };
  st.runs += 1;
  const err = (where: string, e: unknown) => { st.errors.push({ at: d.toISOString(), where, msg: String((e as Error)?.message ?? e).slice(0, 200) }); st.errors = st.errors.slice(-50); };
  const b = new Budget(FETCH_BUDGET);
  const stamp = d.toISOString().replace(/[:.]/g, "-");

  if (now - st.discovered_at > DISCOVER_EVERY_MS) {
    const found: Market[] = [];
    let ok = 0;
    try { const p = await discoverPolymarket(b, now); found.push(...p.markets); ok++; await env.PROBE.put(`raw/polymarket-markets/${stamp.slice(0, 10)}/${stamp}.json`, JSON.stringify(p.raw)); } catch (e) { err("discover-polymarket", e); }
    try { const k = await discoverKalshi(b, now); found.push(...k.markets); ok++; await env.PROBE.put(`raw/kalshi-markets/${stamp.slice(0, 10)}/${stamp}.json`, JSON.stringify(k.raw)); } catch (e) { err("discover-kalshi", e); }
    if (ok) {
      // rynki z poprzedniego odkrywania, które jeszcze trwają, zostają (żeby dokończyć ich transakcje)
      const keep = st.markets.filter((m) => inUpcomingWindow(m.start_ms, now, AHEAD_HOURS + 24) && !found.some((f) => f.id === m.id));
      st.markets = [...found, ...keep];
      st.discovered_at = now;
    }
  }

  // rynki poza oknem: zapominamy ich punkty
  const ids = new Set(st.markets.map((m) => m.id));
  for (const k of Object.keys(st.last_ts)) if (!ids.has(k)) delete st.last_ts[k];
  for (const k of Object.keys(st.last_polled)) if (!ids.has(k)) delete st.last_polled[k];

  let trades: PmTrade[] = []; let polled = 0; let deferred = 0;
  for (const m of pollOrder(st.markets, st.last_polled)) {
    if (b.left() <= 0) { deferred++; continue; }
    const since = st.last_ts[m.id] ?? now - FIRST_LOOKBACK_MS;
    try {
      const got = await pollMarket(b, m, since, now);
      if (got === null) { deferred++; continue; } // nie przesuwamy punktu: następny przebieg pobierze od `since`
      trades = trades.concat(got);
      st.last_ts[m.id] = Math.max(since, ...got.map((t) => t.event_ts_ms ?? 0));
      st.last_polled[m.id] = now; polled++;
    } catch (e) { err(`poll-${m.provider}`, e); deferred++; if (String((e as Error)?.message).startsWith("429")) break; }
  }

  const { fresh, seen } = dedupe(trades, st.seen, 20000);
  st.seen = seen;
  for (const p of ["polymarket", "kalshi"] as const) {
    const rows = fresh.filter((t) => t.provider === p);
    if (rows.length) await env.PROBE.put(`raw/${p}-trades/${stamp.slice(0, 10)}/${stamp}.jsonl`, rows.map((r) => JSON.stringify(r)).join("\n"));
    const hk = `${p}|${key(d)}`;
    st.stats[hk] = addStats(st.stats[hk], rows);
  }
  const cutoff = key(new Date(now - 30 * 86400e3)); // statystyki z ostatnich 30 dni (obserwacja styczniowa)
  for (const k of Object.keys(st.stats)) if (k.split("|")[1] < cutoff) delete st.stats[k];
  st.last_run = { at: d.toISOString(), requests: b.used, polled, deferred, fresh: fresh.length };
  await env.PROBE.put("state/probe.json", JSON.stringify(st));
  console.log(JSON.stringify({ event: "pm_probe_run", markets: st.markets.length, ...st.last_run }));
}

export default {
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) { ctx.waitUntil(run(env)); },
  async fetch(): Promise<Response> { return new Response("not found", { status: 404 }); },
};
