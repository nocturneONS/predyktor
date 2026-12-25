import { oneByOne, type FootballAdapter } from "../shared/football-routes";
import type { NbaAdapter } from "../shared/nba-routes";
import type { League } from "../shared/nba";
import type { TennisAdapter } from "../shared/tennis-routes";
import { base, polite } from "./http";
import { winamaxTennisMarkets } from "./tennis-map";
import { readState, toMatches, toRawMarkets } from "./winamax-page";

const get = polite("winamax_fr"), page = async (path: string) => readState(await get("https://www.winamax.fr/paris-sportifs" + path));
async function discover(sport: number) {
  const s = await page("/sports/" + sport), matches = toMatches(s, sport);
  return { matches, seen: [...new Set(matches.map((m) => m.country + ": " + m.tournament))] };
}
export const winamaxFootball: FootballAdapter = { ...base("winamax_fr"), discover: () => discover(1), markets: (list) => oneByOne(list, async (m) => toRawMarkets(await page("/match/" + m.id), m.id, "football")) };
export const winamaxUs = (league: League): NbaAdapter => ({ ...base("winamax_fr"), discover: () => discover(league === "nba" ? 2 : 4), markets: (list) => oneByOne(list, async (m) => toRawMarkets(await page("/match/" + m.id), m.id, league)) });
export const winamaxTennis: TennisAdapter = { ...base("winamax_fr"), discover: () => discover(5), markets: (list) => oneByOne(list, async (m) => winamaxTennisMarkets(await page("/match/" + m.id), m.id)) };
