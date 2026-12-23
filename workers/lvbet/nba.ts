// LVBet: koszykówka to grupa 3; liga jest ostatnią grupą meczu.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { NBA_HORIZON_MS, type League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets } from "./football";
import { parseMatches, type Row } from "./normalization";

const SPORT: Record<League, string> = { nba: "3", nhl: "4" };
const name = (v: unknown) => { const x = Array.isArray(v) && v.length === 1 ? v[0] : null; return typeof x === "string" ? x : String((x as Row)?.name ?? ""); };
export function lvbetNba(get: (path: string, stage: string) => Promise<any>, league: League): NbaAdapter {
  return {
    provider: "lvbet", role: "predyktor_lvbet_ingest",
    async discover() {
      const p = await get("/client-api/v5/sports-groups/?lang=pl", "nba_groups"); const rows: Row[] = Array.isArray(p) ? p : p?.sports_groups ?? [];
      const names = new Map(rows.map((g) => [String(g.sports_group_id), String(g.name)]));
      const list = parseMatches(await get("/client-api/v5/matches/?" + new URLSearchParams({ is_live: "false", date_to: new Date(Date.now() + NBA_HORIZON_MS).toISOString(), sports_groups_ids: SPORT[league], lang: "pl" }), "nba_list"));
      return { seen: league === "nhl" ? rows.filter((g) => /hokej|nhl/i.test(String(g.name))).map((g) => [g.sports_group_id, g.parent_id, g.name].join(" ")) : [...names.values()].filter((n) => /^n[bh][al]/i.test(n)), matches: list.flatMap((m): RawMatch[] => {
        const ids = (m.sports_groups_ids ?? []).map(String);
        if (ids[0] !== SPORT[league] || m.state?.is_pre !== true || m.state?.is_live === true || m.teams_reversed === true) return [];
        return [{ id: String(m.match_id), country: "USA", tournament: names.get(ids[ids.length - 1]) ?? "", start: m.date, home: name(m.home), away: name(m.away) }];
      }) };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await get("/client-api/v5/markets/search/?" + new URLSearchParams({ matches_ids: m.id, lang: "pl" }), "nba_markets"), m.id)),
  };
}
