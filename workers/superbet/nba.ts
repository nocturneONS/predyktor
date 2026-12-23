// Superbet: koszykówka to sport 4, liga "NBA" z katalogu.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isLeague, NBA_HORIZON_MS, type League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { catalogue, rawMarkets } from "./football";
import { parseDetailedEvent, parseEventList, sortTournamentIds, wholeHourIso, type Row } from "./normalization";

const SPORT: Record<League, string> = { nba: "4", nhl: "3" };
export function superbetNba(get: (path: string, stage: string) => Promise<any>, league: League): NbaAdapter {
  return {
    provider: "superbet", role: "predyktor_superbet_ingest",
    async discover() {
      const all = catalogue(await get(`/v2/pl-PL/sport/${SPORT[league]}/tournaments`, "nba_catalog")); const ours = all.filter((t) => /^\d+$/.test(t.id) && isLeague(t.name, league)); const now = Date.now();
      const seen = all.filter((t) => /nba|nhl/i.test(t.name)).map((t) => t.country + ": " + t.name); if (!ours.length) { for (const n of ["1", "3", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"]) { try { const c = catalogue(await get(`/v2/pl-PL/sport/${n}/tournaments`, "probe")); seen.push(n + ": " + c.slice(0, 2).map((t) => t.name).join(", ") + (c.some((t) => t.name === "NHL") ? " <<< NHL" : "")); } catch { /* brak */ } } return { matches: [], seen }; }
      const q = new URLSearchParams({ startDate: wholeHourIso(now, "floor"), endDate: wholeHourIso(now + NBA_HORIZON_MS, "ceil"), index: "active-prematch", sports: SPORT[league], tournaments: sortTournamentIds(ours.map((t) => t.id)).join(",") });
      const list = parseEventList(await get("/v3/pl-PL/events?" + q, "nba_list")); if (league === "nhl") seen.push(q.toString(), JSON.stringify(ours), ...list.slice(0, 6).map((e: Row) => JSON.stringify(e.fixture).slice(0, 400)));
      return { seen, matches: list.flatMap((e: Row): RawMatch[] => {
        const f = e.fixture; const n = String(f?.event_name ?? "").split("·").map((s) => s.trim()).filter(Boolean);
        return String(f?.sport_id) === SPORT[league] && n.length === 2 && ours.some((t) => t.id === String(f.tournament_id)) ? [{ id: String(e.event_id), country: "USA", tournament: league.toUpperCase(), start: f.utc_date, home: n[0]!, away: n[1]! }] : [];
      }) };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(parseDetailedEvent(await get(`/v3/pl-PL/events?events=${m.id}&includeOnly=fixture,markets`, "nba_detail"), m.id))),
  };
}
