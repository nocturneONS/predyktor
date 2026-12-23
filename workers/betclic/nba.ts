// Betclic: lista koszykówki posortowana po godzinie; domyślny widok meczu ma zwycięzcę, handicap i sumę punktów.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isNba, NBA_HORIZON_MS } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets } from "./football";
import type { BetclicMarket, BetclicMatch } from "./normalization";

const MAX_PAGES = 15;
export function betclicNba(page: (offset: number) => Promise<{ matches: BetclicMatch[]; rawCount: number }>, pageSize: number, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>): NbaAdapter {
  return {
    provider: "betclic", role: "predyktor_betclic_ingest",
    async discover() {
      const matches = new Map<string, RawMatch>(); const seen = new Set<string>(); const end = Date.now() + NBA_HORIZON_MS;
      for (let i = 0; i < MAX_PAGES; i++) {
        const p = await page(i * pageSize); const before = matches.size;
        for (const m of p.matches) { const league = String(m.competitionName ?? ""); if (/nba/i.test(league)) seen.add(league); matches.set(m.id, { id: m.id, country: "USA", tournament: isNba(league) ? "NBA" : "inna", start: m.startDatetime, home: m.home, away: m.away }); }
        if (matches.size === before || p.rawCount < pageSize || p.matches.every((m) => Date.parse(m.startDatetime) > end)) break;
      }
      return { matches: [...matches.values()].filter((m) => m.tournament === "NBA"), seen: [...seen] };
    },
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await detail(m.id, null))),
  };
}
