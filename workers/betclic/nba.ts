// Betclic: lista koszykówki posortowana po godzinie; domyślny widok meczu ma zwycięzcę, handicap i sumę punktów.
import type { RawMarket, RawMatch } from "../shared/football";
import { oneByOne } from "../shared/football-routes";
import { isLeague, HORIZON, type League } from "../shared/nba";
import type { NbaAdapter } from "../shared/nba-routes";
import { rawMarkets as plain, type FrenchBetclic } from "./football";
import type { BetclicMarket, BetclicMatch } from "./normalization";

const MAX_PAGES = 15;
export function betclicNba(page: (offset: number) => Promise<{ matches: BetclicMatch[]; rawCount: number }>, pageSize: number, detail: (id: string, code: string | null) => Promise<BetclicMarket[]>, league: League, fr?: FrenchBetclic): NbaAdapter {
  const rawMarkets = (rows: BetclicMarket[]) => (fr ? fr.markets(plain(rows)) : plain(rows));
  return {
    ...(fr?.base ?? { provider: "betclic", role: "predyktor_betclic_ingest" as const }),
    async discover() {
      const matches = new Map<string, RawMatch>(); const seen = new Set<string>(); const end = Date.now() + HORIZON[league];
      for (let i = 0; i < MAX_PAGES; i++) {
        const p = await page(i * pageSize); const before = matches.size;
        for (const m of p.matches) { const name = String(m.competitionName ?? ""); if (/nba|nhl/i.test(name) || seen.size < 8) seen.add(name); matches.set(m.id, { id: m.id, country: "USA", tournament: isLeague(name, league) ? league.toUpperCase() : "inna", start: m.startDatetime, home: m.home, away: m.away }); }
        if (matches.size === before || p.rawCount < pageSize || p.matches.every((m) => Date.parse(m.startDatetime) > end)) break;
      }
      return { matches: [...matches.values()].filter((m) => m.tournament !== "inna"), seen: [...seen] };
    },
    // "Zwycięzca i liczba punktów" jest w kategorii punktów; jej brak nie zabiera głównych kursów.
    markets: (list) => oneByOne(list, async (m) => {
      const base = rawMarkets(await detail(m.id, null)); if (league !== "nba") return base;
      const names = new Set(base.map((x) => x.name)), more = await detail(m.id, "ca_bkb_pts").then(rawMarkets, () => []);
      return [...base, ...more.filter((x) => !names.has(x.name))];
    }),
    category: async (m, code) => rawMarkets(await detail(m.id, code)),
    async players(m) {
      const out: RawMarket[] = [];
      for (const code of ["ca_bkb_scrs", "ca_bkb_pprp"]) out.push(...rawMarkets(await detail(m.id, code)));
      return out;
    },
  };
}
