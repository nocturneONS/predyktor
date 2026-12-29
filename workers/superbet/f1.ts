// Formuła 1: podgląd oferty (tylko odczyt).
import { clip, type F1Probe } from "../shared/f1-routes";
import { catalogue, rawMarkets } from "./football";
import { parseDetailedEvent, parseEventList, sortTournamentIds, wholeHourIso, type Row } from "./normalization";
export const superbetF1 = (get: (path: string, stage: string) => Promise<any>): F1Probe => async (q) => {
  const ids = (q.get("ids") ?? "").split(",").filter((x) => /^\d{1,3}$/.test(x)).slice(0, 20), found: Row = {};
  for (const id of ids) { try { found[id] = catalogue(await get(`/v2/pl-PL/sport/${id}/tournaments`, "f1_catalog")).slice(0, 4).map((t) => t.country + ": " + t.name); } catch (e) { found[id] = clip(e instanceof Error ? e.message : String(e), 80); } await new Promise((r) => setTimeout(r, 300)); }
  const sport = q.get("sport") ?? ""; if (!/^\d{1,3}$/.test(sport)) return { found };
  const all = catalogue(await get(`/v2/pl-PL/sport/${sport}/tournaments`, "f1_catalog")).filter((t) => /^\d+$/.test(t.id)); if (!all.length) return { found, tournaments: [] };
  const p = new URLSearchParams({ startDate: wholeHourIso(Date.now(), "floor"), endDate: wholeHourIso(Date.now() + 360 * 86400e3, "ceil"), index: "active-prematch", sports: sport, tournaments: sortTournamentIds(all.map((t) => t.id)).join(",") });
  const list = parseEventList(await get("/v3/pl-PL/events?" + p, "f1_list")) as Row[], markets: Row[] = [];
  for (const e of list.slice(Number(q.get("n")) || 0).slice(0, 2)) markets.push({ id: e.event_id, list: rawMarkets(parseDetailedEvent(await get(`/v3/pl-PL/events?events=${e.event_id}&includeOnly=fixture,markets`, "f1_detail"), String(e.event_id))).slice(0, 40).map((m) => clip(m, 900)) });
  return { found, tournaments: all.map((t) => t.country + ": " + t.name), events: list.slice(0, 25).map((e) => clip(e.fixture ?? e, 500)), markets };
};
