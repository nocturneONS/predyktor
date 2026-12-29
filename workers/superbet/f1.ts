// Superbet: numeru dyscypliny dla Formuły 1 nie znamy, bo 29.12.2026 nie było jej w ofercie. Podgląd /f1/probe?ids=… pokaże go, gdy wystawią pierwsze wyścigi.
import { clip, type F1Adapter } from "../shared/f1-routes";
import type { RawF1Event } from "../shared/f1";
import { F1_HORIZON } from "../shared/f1";
import { oneByOne } from "../shared/football-routes";
import { catalogue, rawMarkets } from "./football";
import { parseDetailedEvent, parseEventList, sortTournamentIds, wholeHourIso, type Row } from "./normalization";
export const SUPERBET_F1: string | null = null;
export function superbetF1(get: (path: string, stage: string) => Promise<any>, sport = SUPERBET_F1): F1Adapter {
  return {
    provider: "superbet", role: "predyktor_superbet_ingest",
    async discover() {
      if (!sport) return { events: [], seen: ["Formuły 1 nie ma w ofercie (29.12.2026)"] };
      const all = catalogue(await get(`/v2/pl-PL/sport/${sport}/tournaments`, "f1_catalog")).filter((t) => /^\d+$/.test(t.id)), tours = new Map(all.map((t) => [t.id, t.country + " / " + t.name])); if (!all.length) return { events: [], seen: [] };
      const q = new URLSearchParams({ startDate: wholeHourIso(Date.now(), "floor"), endDate: wholeHourIso(Date.now() + F1_HORIZON, "ceil"), index: "active-prematch", sports: sport, tournaments: sortTournamentIds(all.map((t) => t.id)).join(",") });
      return { seen: [...tours.values()], events: parseEventList(await get("/v3/pl-PL/events?" + q, "f1_list")).map((e: Row): RawF1Event => ({ id: String(e.event_id), text: (tours.get(String(e.fixture?.tournament_id)) ?? "") + " / " + (e.fixture?.event_name ?? ""), name: String(e.fixture?.event_name ?? ""), start: e.fixture?.utc_date })) };
    },
    markets: (list) => oneByOne(list, async (e) => rawMarkets(parseDetailedEvent(await get(`/v3/pl-PL/events?events=${e.id}&includeOnly=fixture,markets`, "f1_detail"), e.id))),
    async probe(q) {
      const found: Row = {}; for (const id of (q.get("ids") ?? "").split(",").filter((x) => /^\d{1,3}$/.test(x)).slice(0, 20)) { try { found[id] = catalogue(await get(`/v2/pl-PL/sport/${id}/tournaments`, "f1_catalog")).slice(0, 4).map((t) => t.country + ": " + t.name); } catch (e) { found[id] = clip(e instanceof Error ? e.message : String(e), 80); } await new Promise((r) => setTimeout(r, 300)); }
      return found;
    },
  };
}
