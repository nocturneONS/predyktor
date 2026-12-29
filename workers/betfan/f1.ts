// BETFAN: dyscyplinę poznajemy po nazwie w drzewie kategorii (29.12.2026 Formuły 1 jeszcze nie było). Te same przerwy co w piłce.
import type { F1Adapter } from "../shared/f1-routes";
import type { RawF1Event } from "../shared/f1";
import { oneByOne } from "../shared/football-routes";
import { rawMarkets } from "./football";
type Row = Record<string, any>;
const pause = (ms = 3000) => new Promise((r) => setTimeout(r, ms));
export const f1Nodes = (tree: Row): Row[] => { const out: Row[] = [], walk = (rows: Row[]) => { for (const c of rows ?? []) if (!/^(formu[lł]a 1|f1)\b/i.test(String(c.categoryName).trim())) walk(c.children); else out.push(...(Number(c.level) === 1 ? c.children ?? [] : [c])); }; walk(tree?.data?.categories ?? []); return out; };
export function betfanF1(get: (path: string, stage: string) => Promise<any>, tools: { events: (p: any) => Row[]; start: (e: Row) => Date | null; live: (e: Row) => boolean }): F1Adapter {
  return {
    provider: "betfan", role: "predyktor_betfan_ingest",
    async discover() {
      const tree = await get("/api/v1/market/categories", "f1_categories"), nodes = f1Nodes(tree), events: RawF1Event[] = [];
      for (const c of nodes.slice(0, 5)) { await pause(); for (const e of tools.events(await get(`/api/v1/market/categories/${c.categoryId}/events`, "f1_events"))) if (!tools.live(e)) events.push({ id: String(e.eventId), text: [c.categoryName, e.categoryName, e.eventName].filter(Boolean).join(" / "), name: String(e.eventName ?? ""), start: tools.start(e) }); }
      return { events, seen: nodes.length ? nodes.map((c) => String(c.categoryName)) : (tree?.data?.categories ?? []).map((c: Row) => `${c.sportId}=${c.categoryName}`) };
    },
    markets: (list) => oneByOne(list, async (m) => { await pause(); const event = (await get("/api/v1/market/events/" + m.id, "f1_detail"))?.data?.event; if (!event) throw new Error("event_missing"); return rawMarkets(event); }),
  };
}
