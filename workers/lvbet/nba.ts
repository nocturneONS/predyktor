import type { RawMatch } from "../shared/football";
import { HORIZON_MS } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets } from "./football";
import { parseMatches, type Row } from "./normalization";
const name = (v: unknown) => { const x = Array.isArray(v) ? v[0] : v; return typeof x === "string" ? x : String((x as Row)?.name ?? ""); };
export function lvbetNba(get: (path: string, stage: string) => Promise<any>): NbaAdapter {
  return { provider: "lvbet", role: "predyktor_lvbet_ingest",
    async discover() {
      const p = await get("/client-api/v5/sports-groups/?lang=pl", "nba_groups"); const rows: Row[] = Array.isArray(p) ? p : p?.sports_groups ?? [];
      const seen = rows.filter((g) => /nba|koszyk/i.test(String(g.name))).map((g) => [g.sports_group_id, g.parent_id, g.name].join(" "));
      const root = rows.find((g) => /^koszyk/i.test(String(g.name)) && (g.parent_id == null || !rows.some((r) => String(r.sports_group_id) === String(g.parent_id))));
      if (!root) return { matches: [], seen };
      const names = new Map(rows.map((g) => [String(g.sports_group_id), String(g.name)]));
      const list = parseMatches(await get("/client-api/v5/matches/?" + new URLSearchParams({ is_live: "false", date_to: new Date(Date.now() + HORIZON_MS).toISOString(), sports_groups_ids: String(root.sports_group_id), lang: "pl" }), "nba_list"));
      return { matches: list.map((m): RawMatch => { const ids = (m.sports_groups_ids ?? []).map(String); return { id: String(m.match_id), country: names.get(ids[ids.length - 2]) ?? "", tournament: names.get(ids[ids.length - 1]) ?? "", start: m.date, home: name(m.home), away: name(m.away) }; }), seen: ["root " + JSON.stringify(root), ...seen, ...list.filter((m) => /lakers|knicks|celtics/i.test(JSON.stringify(m))).slice(0, 2).map((m) => JSON.stringify(m).slice(0, 900))] };
    },
    markets: (list) => oneByOne(list as any, async (m) => rawMarkets(await get("/client-api/v5/markets/search/?" + new URLSearchParams({ matches_ids: m.id, lang: "pl" }), "nba_markets"), m.id)) };
}
