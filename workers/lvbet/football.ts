// LVBet: słownik grup (kraj -> liga), jedna lista meczów i rynki meczu.
import { HORIZON_MS, leagueCode, type RawMarket, type RawMatch } from "../shared/football";
import { oneByOne, type FootballAdapter } from "../shared/football-routes";
import { parseMarkets, parseMatches, type Row } from "./normalization";

type Group = { country: string; name: string };
export function groupIndex(payload: unknown): Map<string, Group> {
  const rows: Row[] = Array.isArray(payload) ? payload : (payload as Row)?.sports_groups ?? [];
  const byId = new Map(rows.map((g) => [String(g.sports_group_id), g]));
  const out = new Map<string, Group>();
  for (const g of rows) {
    const parent = byId.get(String(g.parent_id));
    // Tylko: Piłka nożna (1) -> kraj -> liga. Kraj bywa powtórzony w nazwie: "Turcja. Super Lig".
    if (parent && String(parent.parent_id) === "1") out.set(String(g.sports_group_id), { country: String(parent.name), name: String(g.name).replace(new RegExp("^" + parent.name + "\\.\\s*", "i"), "") });
  }
  return out;
}
export function toRaw(m: Row, groups: Map<string, Group>): RawMatch | null {
  const ids = (m.sports_groups_ids ?? []).map(String); const g = groups.get(ids[ids.length - 1]);
  const name = (v: unknown) => { const x = Array.isArray(v) && v.length === 1 ? v[0] : null; return typeof x === "string" ? x : String((x as Row)?.name ?? ""); };
  if (!g || ids[0] !== "1" || m.state?.is_pre !== true || m.state?.is_live === true || m.teams_reversed === true) return null;
  return { id: String(m.match_id), country: g.country, tournament: g.name, start: m.date, home: name(m.home), away: name(m.away) };
}
export const rawMarkets = (payload: unknown, id: string): RawMarket[] => parseMarkets(payload, id).map((m) => ({
  name: m.name, line: m.specifiers.line || null, outcomes: m.outcomes.map((o) => ({ labels: [o.name, o.raw.label], odds: String(o.status ?? "").toLowerCase() === "open" ? o.odds : null })) }));

export function lvbetFootball(get: (path: string, stage: string) => Promise<any>): FootballAdapter {
  return {
    provider: "lvbet", role: "predyktor_lvbet_ingest",
    async discover() {
      const groups = groupIndex(await get("/client-api/v5/sports-groups/?lang=pl", "football_groups"));
      const list = parseMatches(await get("/client-api/v5/matches/?" + new URLSearchParams({ is_live: "false", date_to: new Date(Date.now() + HORIZON_MS).toISOString(), sports_groups_ids: "1", lang: "pl" }), "football_list"));
      return { matches: list.map((m) => toRaw(m, groups)).filter((m) => m !== null), seen: [...groups.values()].filter((g) => leagueCode(g.country, "1. liga")).map((g) => g.country + ": " + g.name) };
    },
    markets: (matches) => oneByOne(matches, async (m) => rawMarkets(await get("/client-api/v5/markets/search/?" + new URLSearchParams({ matches_ids: m.id, lang: "pl" }), "football_markets"), m.id)),
  };
}
