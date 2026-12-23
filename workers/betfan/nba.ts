import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets } from "./football";
type Row = Record<string, any>;
const pause = (ms = 3000) => new Promise((r) => setTimeout(r, ms));
export function betfanNba(get: (path: string, stage: string) => Promise<any>, tools: { events: (p: any) => Row[]; names: (e: Row) => string[]; start: (e: Row) => Date | null; live: (e: Row) => boolean }): NbaAdapter {
  return { provider: "betfan", role: "predyktor_betfan_ingest",
    async discover() {
      const tree = await get("/api/v1/market/categories", "nba_categories"); const top: Row[] = tree?.data?.categories ?? [];
      const seen = top.map((c) => [c.sportId, c.level, c.categoryId, c.categoryName].join(" ")); const found: Row[] = [];
      const walk = (c: Row, path: string) => { if (/\bNBA\b/i.test(String(c.categoryName))) { found.push(c); seen.push("NBA: " + path + " / " + c.categoryId + " " + c.categoryName); } for (const k of c.children ?? []) walk(k, path + "/" + c.categoryName); };
      top.forEach((c) => walk(c, "")); const matches: RawMatch[] = [];
      const kids: Row[] = top.find((c) => Number(c.sportId) === 2 && Number(c.level) === 1)?.children ?? [];
      for (const k of kids) seen.unshift("KOSZ " + k.categoryId + " " + k.categoryName + " [" + (k.children ?? []).map((x: Row) => x.categoryId + " " + x.categoryName).join(", ") + "]");
      const usa = kids.find((k) => /usa|stany|ameryka/i.test(String(k.categoryName))); if (usa && !found.length) found.push(usa);
      for (const c of found.slice(0, 2)) { await pause(); for (const e of tools.events(await get(`/api/v1/market/categories/${c.categoryId}/events`, "nba_events"))) { const n = tools.names(e); seen.unshift(n.join(" - ") + " | " + [e.categoryName, e.tournamentName, e.leagueName, e.competitionName].join("/")); if (n.length === 2 && !tools.live(e)) matches.push({ id: String(e.eventId), country: "", tournament: "NBA " + String(e.categoryName ?? c.categoryName), start: tools.start(e), home: n[0], away: n[1] }); } }
      return { matches, seen };
    },
    markets: (list) => oneByOne(list as any, async (m) => { await pause(); return rawMarkets((await get("/api/v1/market/events/" + m.id, "nba_detail"))?.data?.event); }) };
}
