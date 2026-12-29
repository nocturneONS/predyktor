// Betclic: Formuła 1 ma kod „formula_1”; wydarzenie ma samą nazwę, bez dwóch stron.
import { clip, type F1Adapter } from "../shared/f1-routes";
import type { RawF1Event } from "../shared/f1";
import { oneByOne } from "../shared/football-routes";
import { rawMarkets } from "./football";
import type { BetclicMarket, BetclicOutright } from "./normalization";
export function betclicF1(page: (offset: number) => Promise<{ events: BetclicOutright[]; rawCount: number }>, pageSize: number, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>): F1Adapter {
  return {
    provider: "betclic", role: "predyktor_betclic_ingest",
    async discover() {
      const all = new Map<string, BetclicOutright>();
      for (let i = 0; i < 4; i++) { const p = await page(i * pageSize), before = all.size; for (const e of p.events) all.set(e.id, e); if (all.size === before || p.rawCount < pageSize) break; }
      const events = [...all.values()].map((e): RawF1Event => ({ id: e.id, text: e.competitionName + " / " + e.name, name: e.name || e.competitionName, start: e.startDatetime }));
      return { events, seen: events.map((e) => e.text) };
    },
    markets: (list) => oneByOne(list, async (e) => rawMarkets(await detail(e.id, null))),
    async probe(q) { const p = await page(0), e = p.events[Number(q.get("n")) || 0]; return { raw: p.rawCount, events: p.events, markets: e ? (await detail(e.id, null)).slice(0, 40).map((m) => clip(m, 900)) : [] }; },
  };
}
