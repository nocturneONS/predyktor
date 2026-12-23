// eFortuna: NBA to turniej "NBA" w sporcie 0i (koszykówka); e-sport ma inne nazwy i odpada.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isLeague, type League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets, sides } from "./football";

type Row = Record<string, any>;
const SPORT: Record<League, string> = { nba: "0i", nhl: "0h" };
const PATH = "/offer/structure/api/v1_0/";
export function efortunaNba(get: (path: string, stage: string) => Promise<any>, markets: (fixtureId: string) => Promise<Row[]>, league: League): NbaAdapter {
  return {
    provider: "efortuna", role: "predyktor_efortuna_ingest",
    async discover() {
      const probe: string[] = []; if (league === "nhl") for (const c of "0tuvwyz") { try { const x = (await get(PATH + `sport/ufo:sprt:0${c}/tournaments?categories=true&timeFilter=all`, "probe")).tournaments ?? []; if (x.length) probe.push(c + ": " + x.slice(0, 3).map((t: Row) => t.name).join(", ") + (x.some((t: Row) => t.name === "NHL") ? " <<< NHL" : "")); } catch { /* brak sportu */ } }
      const all: Row[] = (await get(PATH + `sport/ufo:sprt:${league === "nba" ? "0i" : /^(\w): .*<<< NHL$/m.exec(probe.join("\n"))?.[1] ? "0" + /^(\w): .*<<< NHL$/m.exec(probe.join("\n"))![1] : "0h"}/tournaments?categories=true&timeFilter=all`, "nba_catalogue")).tournaments ?? []; const matches: RawMatch[] = [];
      
      for (const t of all.filter((x) => isLeague(x.name, league))) for (const f of (await get(`${PATH}tournament/${t.id}/matches?timeFilter=all`, "nba_matches")).fixtures ?? []) {
        const p = f.participants?.length === 2 ? sides(f) : null;
        if (p && f.kind === "PREMATCH" && f.status === "ACTIVE") matches.push({ id: String(f.id), country: "USA", tournament: String(t.name), start: f.startDatetime, home: p[0], away: p[1] });
      }
      return { matches, seen: probe.length ? probe : all.map((t) => String(t.name)).filter((n) => /nba|nhl/i.test(n)) };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await markets(m.id))),
  };
}
