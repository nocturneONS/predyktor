// Betclic: dyscyplina "cs2"; rozgrywki mają nazwy "CS2 ...".
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { CS2_HORIZON, isCs2 } from "../shared/cs2";
import type { Cs2Adapter } from "../shared/cs2-routes";
import { rawMarkets } from "./football";
import type { BetclicMarket, BetclicMatch } from "./normalization";

type Page = { matches: BetclicMatch[]; rawCount: number };
const MAX_PAGES = 15;
export function betclicCs2(page: (offset: number) => Promise<Page>, pageSize: number, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>): Cs2Adapter {
  return {
    provider: "betclic", role: "predyktor_betclic_ingest",
    async discover() {
      const matches = new Map<string, RawMatch>(); const seen = new Set<string>(); const end = Date.now() + CS2_HORIZON;
      for (let i = 0; i < MAX_PAGES; i++) {
        const p = await page(i * pageSize); const before = matches.size;
        for (const m of p.matches) { const name = String(m.competitionName ?? ""); seen.add(name); matches.set(m.id, { id: m.id, country: "", tournament: name, start: m.startDatetime, home: m.home, away: m.away }); }
        if (matches.size === before || p.rawCount < pageSize || p.matches.every((m) => Date.parse(m.startDatetime) > end)) break;
      }
      return { matches: [...matches.values()].filter((m) => isCs2(m.tournament)), seen: [...seen] };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await detail(m.id, null))),
  };
}
