// Formuła 1: podgląd oferty (tylko odczyt).
import { clip, type F1Probe } from "../shared/f1-routes";
import { rawMarkets } from "./football";
type Row = Record<string, any>;
const pause = (ms = 3000) => new Promise((r) => setTimeout(r, ms));
export const betfanF1 = (get: (path: string, stage: string) => Promise<any>, events: (p: any) => Row[]): F1Probe => async (q) => {
  const tree: Row[] = (await get("/api/v1/market/categories", "f1_categories"))?.data?.categories ?? [], want = new RegExp(q.get("sport") === "nfl" ? "amery" : "formu|motor|f1", "i"), sports = tree.map((c) => `${c.sportId}=${c.categoryName}`);
  const nodes = tree.filter((c) => want.test(String(c.categoryName))), kids = nodes.flatMap((c) => (c.children?.length ? c.children : [c]) as Row[]), out: Row[] = [], markets: Row[] = [];
  for (const c of kids.slice(0, 3)) { await pause(); for (const e of events(await get(`/api/v1/market/categories/${c.categoryId}/events`, "f1_events"))) if (out.length < 25) out.push({ category: c.categoryName, id: e.eventId, event: clip({ ...e, games: e.games?.length }, 500) }); }
  for (const e of out.slice(Number(q.get("n")) || 0).slice(0, 1)) { await pause(); const x = (await get("/api/v1/market/events/" + e.id, "f1_detail"))?.data?.event; markets.push({ id: e.id, list: rawMarkets(x ?? {}).slice(0, 40).map((m) => clip(m, 900)) }); }
  return { sports, categories: nodes.map((c) => clip({ ...c, children: (c.children ?? []).map((x: Row) => x.categoryId + "=" + x.categoryName) }, 600)), events: out, markets };
};
