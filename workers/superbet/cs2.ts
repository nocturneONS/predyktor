// Superbet: CS2 ma własny numer dyscypliny; turnieje z katalogu.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { CS2_HORIZON } from "../shared/cs2";
import { tryEach, type Cs2Adapter } from "../shared/cs2-routes";
import { catalogue, rawMarkets } from "./football";
import { parseDetailedEvent, parseEventList, sortTournamentIds, wholeHourIso, type Row } from "./normalization";

const SPORT = "55";
export function superbetCs2(get: (path: string, stage: string) => Promise<any>): Cs2Adapter {
  return {
    provider: "superbet", role: "predyktor_superbet_ingest",
    async discover() {
      const all = catalogue(await get(`/v2/pl-PL/sport/${SPORT}/tournaments`, "cs2_catalog")).filter((t) => /^\d+$/.test(t.id)); const seen = all.map((t) => t.country + ": " + t.name); if (!all.length) return { matches: [], seen };
      const now = Date.now(), tours = new Map(all.map((t) => [t.id, t.name]));
      const q = new URLSearchParams({ startDate: wholeHourIso(now, "floor"), endDate: wholeHourIso(now + CS2_HORIZON, "ceil"), index: "active-prematch", sports: SPORT, tournaments: sortTournamentIds(all.map((t) => t.id)).join(",") });
      return { seen, matches: parseEventList(await get("/v3/pl-PL/events?" + q, "cs2_list")).flatMap((e: Row): RawMatch[] => {
        const f = e.fixture; const n = String(f?.event_name ?? "").split("·").map((s) => s.trim()).filter(Boolean);
        return String(f?.sport_id) === SPORT && n.length === 2 ? [{ id: String(e.event_id), country: "CS2", tournament: tours.get(String(f.tournament_id)) ?? "", start: f.utc_date, home: n[0]!, away: n[1]! }] : [];
      }) };
    },
    probe: () => tryEach([["sports", async () => JSON.stringify(await get("/v2/pl-PL/sports", "cs2_probe")).slice(0, 3000)],
      ...[39, 54, 55, 61, 75, 80, 81, 82].map((id): [string, () => Promise<unknown>] => [String(id), async () => catalogue(await get(`/v2/pl-PL/sport/${id}/tournaments`, "cs2_probe")).slice(0, 6).map((t) => t.country + ": " + t.name)])]),
    markets: (list) => oneByOne(list, async (m) => rawMarkets(parseDetailedEvent(await get(`/v3/pl-PL/events?events=${m.id}&includeOnly=fixture,markets`, "cs2_detail"), m.id))),
  };
}
