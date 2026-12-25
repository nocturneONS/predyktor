// Winamax.fr: na razie tylko podgląd (GET discover/preview/names). Worker nie ma bazy, więc nic nie zapisuje.
import { footballRoutes, oneByOne, type FootballAdapter } from "../shared/football-routes";
import { nbaRoutes, type NbaAdapter } from "../shared/nba-routes";
import type { League } from "../shared/nba";
import { readState, toMatches, toRawMarkets, type WinamaxState } from "./page";

interface Env { PROVIDER_MODE?: string }
const SITE = "https://www.winamax.fr/paris-sportifs", GAP_MS = 1500;
let last = 0;
/** Jedno zapytanie naraz, z przerwą. Odmowa (403, 429) kończy pracę: niczego nie obchodzimy. */
async function page(path: string): Promise<WinamaxState> {
  const wait = last + GAP_MS - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); last = Date.now();
  const r = await fetch(SITE + path, { headers: { "accept-language": "fr-FR", "user-agent": "owltips/1.0 (+https://owltips.app)" }, signal: AbortSignal.timeout(25_000) });
  if (!r.ok) throw new Error("winamax_fr HTTP " + r.status);
  return readState(await r.text());
}
const base = { provider: "winamax_fr", role: "predyktor_winamax_fr_ingest" } as const;
async function discover(sport: number) {
  const s = await page("/sports/" + sport), matches = toMatches(s, sport);
  return { matches, seen: [...new Set(matches.map((m) => m.country + ": " + m.tournament))] };
}
const football: FootballAdapter = { ...base, discover: () => discover(1), markets: (list) => oneByOne(list, async (m) => toRawMarkets(await page("/match/" + m.id), m.id, "football")) };
const us = (league: League): NbaAdapter => ({ ...base, discover: () => discover(league === "nba" ? 2 : 4), markets: (list) => oneByOne(list, async (m) => toRawMarkets(await page("/match/" + m.id), m.id, league)) });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "GET") return Response.json({ error: "method_not_allowed" }, { status: 405 });
    if (url.pathname === "/health") return Response.json({ ok: true, provider: base.provider, writes: false });
    return (await footballRoutes(request, url, env, football)) ?? (await nbaRoutes(request, url, env, us)) ?? Response.json({ error: "not_found" }, { status: 404 });
  },
};
