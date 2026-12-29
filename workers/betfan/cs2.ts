// BETFAN: CS2 w drzewie kategorii (e-sport -> gra -> turniej). Te same przerwy co w piłce.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isCs2 } from "../shared/cs2";
import type { Cs2Adapter } from "../shared/cs2-routes";
import { rawMarkets } from "./football";

type Row = Record<string, any>;
const pause = (ms = 3000) => new Promise((r) => setTimeout(r, ms));
const label = (e: Row) => String(e.categoryName ?? e.tournamentName ?? e.leagueName ?? e.competitionName ?? "");
/** Najwyższe gałęzie z nazwą gry. Mecze dyscypliny (level 1) serwis podaje tylko osobno dla jej podkategorii. */
export function csNodes(tree: Row): Array<{ id: number; name: string }> {
  const out: Array<{ id: number; name: string }> = []; const walk = (rows: Row[]) => { for (const c of rows ?? []) if (!isCs2(c.categoryName)) walk(c.children); else for (const x of Number(c.level) === 1 ? c.children ?? [] : [c]) out.push({ id: Number(x.categoryId), name: x === c ? String(c.categoryName) : c.categoryName + ": " + x.categoryName }); };
  walk(tree?.data?.categories ?? []); return out;
}
export function betfanCs2(get: (path: string, stage: string) => Promise<any>, tools: { events: (p: any) => Row[]; names: (e: Row) => string[]; start: (e: Row) => Date | null; live: (e: Row) => boolean }): Cs2Adapter {
  return {
    provider: "betfan", role: "predyktor_betfan_ingest",
    async discover() {
      const tree = await get("/api/v1/market/categories", "cs2_categories"); const matches: RawMatch[] = [];
      const seen = (tree?.data?.categories ?? []).map((c: Row) => `${c.sportId}=${c.categoryName}` + (/sport/i.test(String(c.categoryName)) ? ": " + (c.children ?? []).map((x: Row) => x.categoryName).join(", ") : ""));
      for (const c of csNodes(tree).slice(0, 8)) {
        await pause(); seen.push("CS: " + c.name);
        for (const e of tools.events(await get(`/api/v1/market/categories/${c.id}/events`, "cs2_events"))) { const n = tools.names(e); if (n.length === 2 && !tools.live(e)) matches.push({ id: String(e.eventId), country: c.name, tournament: label(e) || c.name, start: tools.start(e), home: n[0]!, away: n[1]! }); }
      }
      return { matches, seen };
    },
    markets: (list) => oneByOne(list, async (m) => { await pause(); const event = (await get("/api/v1/market/events/" + m.id, "cs2_detail"))?.data?.event; if (!event) throw new Error("event_missing"); return rawMarkets(event); }),
  };
}
