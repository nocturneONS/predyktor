import { HORIZON_MS, type RawMatch } from "../shared/football";
import { isNba } from "../shared/nba";
import { oneByOne } from "../shared/football-routes";
import type { NbaAdapter } from "../shared/nba-routes";
import { catalogue, rawMarkets } from "./football";
import { parseDetailedEvent, parseEventList, sortTournamentIds, wholeHourIso } from "./normalization";
export function superbetNba(get: (path: string, stage: string) => Promise<any>): NbaAdapter {
  return { provider: "superbet", role: "predyktor_superbet_ingest",
    async discover() {
      const seen: string[] = [];
      for (const sport of ["4", "3", "1", "6", "7", "8"]) {
        let all: ReturnType<typeof catalogue> = []; try { all = catalogue(await get(`/v2/pl-PL/sport/${sport}/tournaments`, "nba_catalog")); } catch (e) { seen.push(sport + " " + String(e)); continue; }
        const ours = all.filter((t) => /^\d+$/.test(t.id) && isNba(t.country, t.name)); seen.push(sport + ": " + all.length + " " + all.slice(0, 4).map((t) => t.country + "/" + t.name).join(", ") + " -> " + ours.map((t) => t.id + " " + t.country + "/" + t.name).join(", "));
        if (!ours.length) continue;
        const now = Date.now(); const q = new URLSearchParams({ startDate: wholeHourIso(now, "floor"), endDate: wholeHourIso(now + HORIZON_MS, "ceil"), index: "active-prematch", sports: sport, tournaments: sortTournamentIds(ours.map((t) => t.id)).join(",") });
        const list = parseEventList(await get("/v3/pl-PL/events?" + q, "nba_list")); const tours = new Map(ours.map((t) => [t.id, t]));
        return { seen, matches: list.map((e: any): RawMatch => { const f = e.fixture ?? {}; const n = String(f.event_name ?? "").split("·").map((s) => s.trim()); const t = tours.get(String(f.tournament_id)); return { id: String(e.event_id), country: t?.country ?? "", tournament: t?.name ?? "", start: f.utc_date, home: n[0] ?? "", away: n[1] ?? "" }; }) };
      }
      return { matches: [], seen };
    },
    markets: (list) => oneByOne(list as any, async (m) => rawMarkets(parseDetailedEvent(await get(`/v3/pl-PL/events?events=${m.id}&includeOnly=fixture,markets`, "nba_detail"), m.id))) };
}
