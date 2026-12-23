// Superbet: koszykówka to sport 4, liga "NBA" z katalogu.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isNba, NBA_HORIZON_MS } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { catalogue, rawMarkets } from "./football";
import { parseDetailedEvent, parseEventList, sortTournamentIds, wholeHourIso, type Row } from "./normalization";

export function superbetNba(get: (path: string, stage: string) => Promise<any>): NbaAdapter {
  return {
    provider: "superbet", role: "predyktor_superbet_ingest",
    async discover() {
      const all = catalogue(await get("/v2/pl-PL/sport/4/tournaments", "nba_catalog")); const ours = all.filter((t) => /^\d+$/.test(t.id) && isNba(t.name)); const now = Date.now();
      const seen = all.filter((t) => /nba/i.test(t.name)).map((t) => t.country + ": " + t.name); if (!ours.length) return { matches: [], seen };
      const q = new URLSearchParams({ startDate: wholeHourIso(now, "floor"), endDate: wholeHourIso(now + NBA_HORIZON_MS, "ceil"), index: "active-prematch", sports: "4", tournaments: sortTournamentIds(ours.map((t) => t.id)).join(",") });
      return { seen, matches: parseEventList(await get("/v3/pl-PL/events?" + q, "nba_list")).flatMap((e: Row): RawMatch[] => {
        const f = e.fixture; const n = String(f?.event_name ?? "").split("·").map((s) => s.trim()).filter(Boolean);
        return String(f?.sport_id) === "4" && n.length === 2 && ours.some((t) => t.id === String(f.tournament_id)) ? [{ id: String(e.event_id), country: "USA", tournament: "NBA", start: f.utc_date, home: n[0]!, away: n[1]! }] : [];
      }) };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(parseDetailedEvent(await get(`/v3/pl-PL/events?events=${m.id}&includeOnly=fixture,markets`, "nba_detail"), m.id))),
  };
}
