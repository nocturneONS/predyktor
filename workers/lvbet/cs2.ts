// LVBet: CS2 to grupa w słowniku; mecz ma w sports_groups_ids całą ścieżkę grup.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { CS2_HORIZON, isCs2 } from "../shared/cs2";
import type { Cs2Adapter } from "../shared/cs2-routes";
import { rawMarkets } from "./football";
import { parseMatches, type Row } from "./normalization";

const name = (v: unknown) => { const x = Array.isArray(v) && v.length === 1 ? v[0] : null; return typeof x === "string" ? x : String((x as Row)?.name ?? ""); };
export function csGroups(rows: Row[]): { ids: string[]; names: Map<string, string> } {
  const names = new Map(rows.map((g) => [String(g.sports_group_id), String(g.name)])); const cs = rows.filter((g) => isCs2(g.name)); const own = new Set(cs.map((g) => String(g.sports_group_id)));
  return { ids: cs.filter((g) => !own.has(String(g.parent_id))).map((g) => String(g.sports_group_id)), names };
}
export function lvbetCs2(get: (path: string, stage: string) => Promise<any>): Cs2Adapter {
  return {
    provider: "lvbet", role: "predyktor_lvbet_ingest",
    async discover() {
      const p = await get("/client-api/v5/sports-groups/?lang=pl", "cs2_groups"); const rows: Row[] = Array.isArray(p) ? p : p?.sports_groups ?? []; const { ids, names } = csGroups(rows);
      const seen = [...rows.filter((g) => !names.has(String(g.parent_id))).map((g) => `${g.sports_group_id}=${g.name}`), ...ids.map((i) => "CS: " + i + "=" + names.get(i))]; const matches: RawMatch[] = [];
      for (const id of ids.slice(0, 6)) for (const m of parseMatches(await get("/client-api/v5/matches/?" + new URLSearchParams({ is_live: "false", date_to: new Date(Date.now() + CS2_HORIZON).toISOString(), sports_groups_ids: id, lang: "pl" }), "cs2_list"))) {
        const path = (m.sports_groups_ids ?? []).map(String); if (!path.includes(id) || m.state?.is_pre !== true || m.state?.is_live === true || m.teams_reversed === true) continue;
        matches.push({ id: String(m.match_id), country: names.get(id) ?? "", tournament: names.get(path[path.length - 1]!) ?? "", start: m.date, home: name(m.home), away: name(m.away) });
      }
      return { matches, seen };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await get("/client-api/v5/markets/search/?" + new URLSearchParams({ matches_ids: m.id, lang: "pl" }), "cs2_markets"), m.id)),
  };
}
