// Kalendarz i kursy piłkarskie z Superbetu dla 12 lig modelu. Bez publicznego adresu, bez dostępu do bazy tenisa.
// Co 15 minut: lista meczów (co 6 h), potem najpilniejsze mecze w kolejce.
import { parseDetailedEvent, parseEventList, wholeHourIso, type Row } from "../superbet/normalization";
import { nextCheck, parseMatch, pickLeagues, readPrices, type League } from "./lib";
import { saveMatches, saveReads, saveState, SQL, type Read, type Schedule } from "./store";

type Env = { DB: D1Database };

const API = "https://production-superbet-offer-pl.freetls.fastly.net";
const HORIZON_MS = 7 * 86400e3;
const DISCOVER_EVERY_MS = 6 * 3600e3;
const PER_RUN = 12;
const PAUSE_MS = 400;
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

class HttpError extends Error { constructor(readonly status: number, path: string) { super(`superbet_http_${status} ${path.split("?")[0]}`); } }

async function get(path: string): Promise<Row> {
  await new Promise((r) => setTimeout(r, PAUSE_MS));
  const r = await fetch(API + path, {
    headers: { accept: "application/json", "user-agent": USER_AGENT, origin: "https://superbet.pl", referer: "https://superbet.pl/" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) { await r.body?.cancel(); throw new HttpError(r.status, path); }
  return r.json();
}

async function discover(env: Env, now: number) {
  const { leagues, ambiguous, seen } = pickLeagues(await get("/v2/pl-PL/sport/5/tournaments"));
  if (!leagues.length) { await saveState(env.DB, "catalog", { leagues, ambiguous, seen }, now); throw new Error("no_leagues_recognised"); }
  const byId = new Map<string, League>(leagues.map((l) => [l.tournamentId, l]));
  const q = new URLSearchParams({
    startDate: wholeHourIso(now, "floor"), endDate: wholeHourIso(now + HORIZON_MS, "ceil"), index: "active-prematch", sports: "5",
    tournaments: [...byId.keys()].sort((a, b) => Number(a) - Number(b)).join(","),
  });
  const events = parseEventList(await get("/v3/pl-PL/events?" + q));
  const matches = events.map((e) => parseMatch(e, byId, now, HORIZON_MS)).filter((m) => m !== null);
  if (matches.length) await saveMatches(env.DB, matches, now);
  await saveState(env.DB, "catalog", { leagues, ambiguous, seen, events: events.length, matches: matches.length }, now);
  return matches.length;
}

export async function run(env: Env, now = Date.now()) {
  const last = await env.DB.prepare("SELECT at FROM state WHERE k = 'catalog'").first<{ at: number }>();
  const errors: string[] = []; let discovered: number | null = null;
  if (!last || now - last.at >= DISCOVER_EVERY_MS - 60e3) {
    try { discovered = await discover(env, now); } catch (e) { errors.push(String((e as Error).message)); }
  }
  const { results } = await env.DB.prepare(SQL.due).bind(now, PER_RUN).all<{ id: string; home: string; away: string; start_ms: number }>();
  const reads: Read[] = []; const schedule: Schedule[] = []; const ambiguous: string[] = []; let sample: string[] = [];
  for (const m of results) {
    try {
      const event = parseDetailedEvent(await get(`/v3/pl-PL/events?events=${m.id}&includeOnly=fixture,markets`), m.id);
      const r = readPrices(event, m);
      reads.push({ id: m.id, prices: r.prices }); schedule.push({ id: m.id, ok: 1, next: nextCheck(m.start_ms, now) });
      ambiguous.push(...r.ambiguous.map((p) => `${m.id}:${p}`));
      if (r.names.length > sample.length) sample = r.names;
    } catch (e) {
      errors.push(`${m.id}: ${String((e as Error).message)}`); schedule.push({ id: m.id, ok: 0, next: now + 29 * 60e3 });
      if (e instanceof HttpError && [403, 429].includes(e.status)) break; // nie naciskamy, gdy źródło odmawia
    }
  }
  if (schedule.length) await saveReads(env.DB, reads, schedule, now);
  const summary = { discovered, due: results.length, read: reads.length, prices: reads.reduce((n, r) => n + r.prices.length, 0), without_prices: reads.filter((r) => !r.prices.length).length, ambiguous, errors: errors.slice(0, 5) };
  await saveState(env.DB, "last_run", summary, now);
  if (sample.length) await saveState(env.DB, "market_names", [...new Set(sample)].slice(0, 400), now);
  console.log(JSON.stringify({ event: "football_odds_run", ...summary }));
  return summary;
}

export default {
  async scheduled(_c: ScheduledController, env: Env) { await run(env); },
  async fetch(): Promise<Response> { return new Response("not found", { status: 404 }); },
};
