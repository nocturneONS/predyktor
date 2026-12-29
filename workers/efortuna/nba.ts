// eFortuna: NBA to turniej "NBA" w sporcie 0i (koszykówka); e-sport ma inne nazwy i odpada.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isLeague, type League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets, sides } from "./football";

type Row = Record<string, any>;
const SPORT: Record<League, string> = { nba: "0i", nhl: "0w", nfl: "0g", euroleague: "0i" };
const PATH = "/offer/structure/api/v1_0/";
export function efortunaNba(get: (path: string, stage: string) => Promise<any>, markets: (fixtureId: string) => Promise<Row[]>, league: League): NbaAdapter {
  return {
    provider: "efortuna", role: "predyktor_efortuna_ingest",
    async discover() {
      const all: Row[] = (await get(PATH + `sport/ufo:sprt:${SPORT[league]}/tournaments?categories=true&timeFilter=all`, "nba_catalogue")).tournaments ?? []; const matches: RawMatch[] = [];
      
      for (const t of all.filter((x) => isLeague(x.name, league))) for (const f of (await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "nba_matches")).fixtures ?? []) {
        const p = f.participants?.length === 2 ? sides(f) : null;
        if (p && f.kind === "PREMATCH" && f.status === "ACTIVE") matches.push({ id: String(f.id), country: "USA", tournament: String(t.name), start: f.startDatetime, home: p[0], away: p[1] });
      }
      return { matches, seen: all.map((t) => String(t.name)).filter((n) => /nba|nhl|nfl|euroli|eurole/i.test(n)) };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await markets(m.id))),
  };
}
