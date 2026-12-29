// LVBet: Formuła 1 to grupa 25; wydarzenie ma jedną stronę („Grand Prix Bahrajnu”).
import type { F1Adapter } from "../shared/f1-routes";
import { F1_HORIZON, type RawF1Event } from "../shared/f1";
import { oneByOne } from "../shared/football-routes";
import { rawMarkets } from "./football";
type Row = Record<string, any>;
const SPORT = "25";
const name = (v: unknown) => { const x = Array.isArray(v) && v.length === 1 ? v[0] : null; return typeof x === "string" ? x : String((x as Row)?.name ?? ""); };
export function lvbetF1(get: (path: string, stage: string) => Promise<any>): F1Adapter {
  return {
    provider: "lvbet", role: "predyktor_lvbet_ingest",
    async discover() {
      const p = await get("/client-api/v5/sports-groups/?lang=pl", "f1_groups"), names = new Map(((Array.isArray(p) ? p : p?.sports_groups ?? []) as Row[]).map((g) => [String(g.sports_group_id), String(g.name)]));
      const raw = await get("/client-api/v5/matches/?" + new URLSearchParams({ is_live: "false", date_to: new Date(Date.now() + F1_HORIZON).toISOString(), sports_groups_ids: SPORT, lang: "pl" }), "f1_list"), list: Row[] = Array.isArray(raw) ? raw : raw?.matches ?? [];
      const events = list.flatMap((m): RawF1Event[] => { const ids = (m.sports_groups_ids ?? []).map(String), n = name(m.home); return ids[0] !== SPORT || m.away != null || m.state?.is_pre !== true || m.state?.is_live === true || !n ? [] : [{ id: String(m.match_id), text: (names.get(ids[ids.length - 1]) ?? "") + " / " + n, name: n, start: m.date }]; });
      return { events, seen: events.map((e) => e.text) };
    },
    markets: (list) => oneByOne(list, async (e) => rawMarkets(await get("/client-api/v5/markets/search/?" + new URLSearchParams({ matches_ids: e.id, lang: "pl" }), "f1_markets"), e.id)),
  };
}
