import type { RawMatch } from "../shared/football";
import { HORIZON_MS } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets } from "./football";
import type { BetclicMarket, BetclicMatch } from "./normalization";
export function betclicNba(page: (offset: number) => Promise<{ matches: BetclicMatch[]; rawCount: number }>, size: number, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>): NbaAdapter {
  return { provider: "betclic", role: "predyktor_betclic_ingest",
    async discover() {
      const matches: RawMatch[] = []; const seen = new Set<string>(); const end = Date.now() + HORIZON_MS;
      for (let i = 0; i < 20; i++) { const p = await page(i * size); for (const m of p.matches) { seen.add(m.competitionId + " " + m.competitionName); matches.push({ id: m.id, country: "", tournament: String(m.competitionName ?? ""), start: m.startDatetime, home: m.home, away: m.away }); }
        if (p.rawCount < size || !p.matches.length || p.matches.every((m) => Date.parse(m.startDatetime) > end)) break; }
      return { matches, seen: [...seen] };
    },
    markets: (list) => oneByOne(list as any, async (m) => { const all = []; for (const code of [null, "ca_bkb_rslt", "ca_bkb_pts", "ca_bkb_hdc"]) { try { all.push({ name: "== " + code, outcomes: [] }, ...rawMarkets(await detail(m.id, code))); } catch (e) { all.push({ name: "!! " + code + " " + String(e).slice(0, 100), outcomes: [] }); } } return all; }) };
}
