// Formuła 1: podgląd oferty (tylko odczyt).
import { clip, type F1Probe } from "../shared/f1-routes";
import { rawMarkets } from "./football";
type Row = Record<string, any>;
export const lvbetF1 = (get: (path: string, stage: string) => Promise<any>): F1Probe => async (q) => {
  const sport = /^\d{1,6}$/.test(q.get("sport") ?? "") ? q.get("sport")! : "25", p = await get("/client-api/v5/sports-groups/?lang=pl", "f1_groups"), rows: Row[] = Array.isArray(p) ? p : p?.sports_groups ?? [];
  const own = new Set([sport]); for (let i = 0; i < 4; i++) for (const g of rows) if (own.has(String(g.parent_id))) own.add(String(g.sports_group_id));
  const raw = await get("/client-api/v5/matches/?" + new URLSearchParams({ is_live: "false", date_to: new Date(Date.now() + 360 * 86400e3).toISOString(), sports_groups_ids: sport, lang: "pl" }), "f1_list"), list: Row[] = Array.isArray(raw) ? raw : raw?.matches ?? raw?.primary_column_markets ?? [];
  const markets: Row[] = []; for (const m of list.slice(Number(q.get("n")) || 0).slice(0, 2)) markets.push({ id: m.match_id, list: rawMarkets(await get("/client-api/v5/markets/search/?" + new URLSearchParams({ matches_ids: String(m.match_id), lang: "pl" }), "f1_markets"), String(m.match_id)).slice(0, 40).map((x) => clip(x, 900)) });
  return { groups: rows.filter((g) => own.has(String(g.sports_group_id))).map((g) => g.sports_group_id + "=" + g.name), keys: Array.isArray(raw) ? "array" : Object.keys(raw ?? {}), events: list.slice(0, 25).map((m) => clip(m, 500)), markets };
};
