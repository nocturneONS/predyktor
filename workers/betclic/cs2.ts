// Betclic: e-sport to jedna dyscyplina; grę rozpoznajemy po nazwie rozgrywek.
import type { RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { CS2_HORIZON, isCs2 } from "../shared/cs2";
import { tryEach, type Cs2Adapter } from "../shared/cs2-routes";
import { rawMarkets } from "./football";
import type { BetclicMarket, BetclicMatch } from "./normalization";

type Page = { matches: BetclicMatch[]; rawCount: number };
const MAX_PAGES = 15;
export function betclicCs2(page: (offset: number, sport?: string, market?: string) => Promise<Page>, pageSize: number, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>, codes: () => Promise<unknown>): Cs2Adapter {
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
    probe: () => tryEach([["strona", codes] as [string, () => Promise<unknown>], ...([["esport", "esp_mwi"], ["counter_strike_2", ""], ["counterstrike", ""], ["counter_strike_go", ""], ["csgo", ""], ["cs2", ""], ["league_of_legends", ""]] as const)
      .map(([sport, market]): [string, () => Promise<unknown>] => [sport + "/" + market, async () => { const p = await page(0, sport, market); return `${p.rawCount}: ` + [...new Set(p.matches.map((m) => m.competitionName))].slice(0, 12).join(" | "); }])]),
    markets: (list) => oneByOne(list, async (m) => rawMarkets(await detail(m.id, null))),
  };
}
